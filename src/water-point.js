/* Where to read the weather for a spot: out on the water, not on the beach.

   A saved spot is usually named for a town, and its pin sits on the sand.
   Even with cell_selection=sea the weather models answer from a coastal
   cell, where the land slows the wind. Checked 2026-12-29 at Orange
   Beach: the spot read 6-7 kt while 12 nm out read 10-14 kt and Windy
   showed 11 gusting 16. The app graded that day an A; it was a C+.

   So the forecast is read about 10 nm out over open water from the spot.
   The direction is found from the land map the app already carries
   (src/geo/land-wide.json, no network): walk out along 16 bearings,
   keep the ones that stay on water the longest, and take the middle of
   them. Off Orange Beach that is due south.

   A spot already well offshore (water 8 nm in every direction) is used
   as is. A spot with no water near it (inland) is also used as is. */

const NM_OUT = 10;
const STEPS = [2, 4, 6, 8, 10, 12, 15, 20, 25, 30, 40];   // nm along each bearing; long enough that open sea beats a bay

function prep(land) {
  // [ [bbox, rings[]], ... ] per polygon, bbox = [minLon, minLat, maxLon, maxLat]
  const polys = [];
  const geoms = land.type === 'GeometryCollection' ? land.geometries
    : land.type === 'FeatureCollection' ? land.features.map(f => f.geometry)
    : [land];
  for (const g of geoms) {
    const list = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const rings of list) {
      let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
      for (const [x, y] of rings[0]) { if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y; }
      polys.push([[a, b, c, d], rings]);
    }
  }
  return polys;
}

function inRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i], [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function onLand(polys, lat, lon) {
  for (const [[a, b, c, d], rings] of polys) {
    if (lon < a || lon > c || lat < b || lat > d) continue;
    if (inRing(lon, lat, rings[0]) && !rings.slice(1).some(h => inRing(lon, lat, h))) return true;
  }
  return false;
}

function move(lat, lon, bearingDeg, nm) {
  const r = (bearingDeg * Math.PI) / 180;
  return [lat + (nm / 60) * Math.cos(r), lon + (nm / (60 * Math.cos((lat * Math.PI) / 180))) * Math.sin(r)];
}

const cacheByLand = new WeakMap();

/** Pure: the water point for (lat, lon) given a land GeoJSON. */
export function waterPointFrom(land, lat, lon) {
  lat = Number(lat); lon = Number(lon);
  if (!land || !Number.isFinite(lat) || !Number.isFinite(lon)) return { lat, lon, moved: false };
  let polys = cacheByLand.get(land);
  if (!polys) { polys = prep(land); cacheByLand.set(land, polys); }

  const N = 16;
  const reach = [];   // nm of unbroken water along each bearing
  for (let k = 0; k < N; k++) {
    let ok = 0;
    for (const nm of STEPS) {
      const [y, x] = move(lat, lon, (k * 360) / N, nm);
      if (onLand(polys, y, x)) break;
      ok = nm;
    }
    reach.push(ok);
  }
  const best = Math.max(...reach);
  if (best === 0) return { lat, lon, moved: false };                    // inland
  if (!onLand(polys, lat, lon) && Math.min(...reach) >= 8) return { lat, lon, moved: false }; // already offshore

  // Longest circular run of bearings that reach `best`; take its middle.
  let runStart = -1, runLen = 0;
  for (let s = 0; s < N; s++) {
    if (reach[s] !== best || reach[(s + N - 1) % N] === best) continue;  // run starts here
    let len = 0;
    while (len < N && reach[(s + len) % N] === best) len++;
    if (len > runLen) { runLen = len; runStart = s; }
  }
  if (runStart < 0) { runStart = 0; runLen = N; }                     // every bearing equal
  const bearing = (((runStart + (runLen - 1) / 2) % N) * 360) / N;
  const [y, x] = move(lat, lon, bearing, Math.min(NM_OUT, best));
  return { lat: Math.round(y * 1000) / 1000, lon: Math.round(x * 1000) / 1000, moved: true, bearing };
}

let landPromise = null;
const memo = new Map();

/** App: resolves to { lat, lon } to fetch weather for. Never throws. */
export async function waterPoint(lat, lon) {
  const key = `${Number(lat).toFixed(3)},${Number(lon).toFixed(3)}`;
  if (memo.has(key)) return memo.get(key);
  try {
    landPromise = landPromise || import('./geo/land-wide.json').then(m => m.default || m);
    const p = waterPointFrom(await landPromise, lat, lon);
    memo.set(key, p);
    return p;
  } catch {
    return { lat: Number(lat), lon: Number(lon), moved: false };
  }
}

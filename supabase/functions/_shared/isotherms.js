/* Temperature-break lines: sea temperature as lines of equal temperature.
 *
 * Fishermen read a sea-temperature map for its BREAKS - where the water
 * changes temperature fast over a short distance, which is where bait and
 * the fish chasing it stack up. A colour map shows that as a change of
 * colour, which is easy to miss and impossible to read in degrees. Lines
 * of equal temperature, one per degree, show it directly: where the lines
 * bunch together the water is changing fast, and each line says what it
 * is. RideScore, a competitor, leads its advertising with exactly this
 * (2026-12-02); Rob asked for it.
 *
 * Plain JavaScript with no imports, so the same file runs in the
 * refresh-ocean-maps edge function (Deno) and in the Node test
 * (scripts/isotherms-test). The phone only draws what this produces.
 *
 *   isotherms({ lats, lons, values }, opts)
 *     lats    ascending latitudes, length R
 *     lons    ascending longitudes, length C
 *     values  Float64Array(R * C) of °F, row-major by latitude; NaN = land
 *             or no data
 *   -> { lines: [{ f, runs: [[strength, [[lat, lon], ...]], ...] }],
 *        labels: [[lat, lon, f], ...] }
 *
 * Each line is cut into runs by how fast the water is changing there:
 * 0 = gentle, 1 = a break, 2 = a strong break. The thresholds are the
 * ones find-hotspots uses for its temp_break spots, so a line drawn bold
 * and a suggested spot agree about what counts as a break.
 */

// °F per nautical mile. Same numbers as SST_GRAD_MIN in find-hotspots;
// STRONG sits between its MIN (0.40) and GOOD (1.50).
export const BREAK_F_PER_NM = 0.40;
export const STRONG_F_PER_NM = 1.00;

export function isotherms(grid, opts = {}) {
  const { lats, lons, values } = grid;
  const R = lats.length, C = lons.length;
  const step = opts.stepF ?? 1;
  const minPoints = opts.minPoints ?? 8;      // drops specks a few cells long
  const tolerance = opts.tolerance ?? 0.008;  // degrees, for simplifying
  const at = (i, j) => values[i * C + j];

  // ---- how fast the water changes at each grid point (°F per nm)
  const grad = new Float64Array(R * C).fill(NaN);
  for (let i = 0; i < R; i++) {
    const nmLat = Math.abs((lats[Math.min(i + 1, R - 1)] - lats[Math.max(i - 1, 0)]) * 60) || 1;
    const nmLon = Math.abs((lons[Math.min(1, C - 1)] - lons[0]) * 60 * Math.cos((lats[i] * Math.PI) / 180)) || 1;
    for (let j = 0; j < C; j++) {
      const v = at(i, j);
      if (!Number.isFinite(v)) continue;
      const n = at(Math.min(i + 1, R - 1), j), s = at(Math.max(i - 1, 0), j);
      const e = at(i, Math.min(j + 1, C - 1)), w = at(i, Math.max(j - 1, 0));
      if (![n, s, e, w].every(Number.isFinite)) continue;   // the coast: no honest gradient
      const gy = (n - s) / nmLat;
      const gx = (e - w) / (nmLon * (Math.min(j + 1, C - 1) - Math.max(j - 1, 0)));
      grad[i * C + j] = Math.hypot(gx, gy);
    }
  }

  let lo = Infinity, hi = -Infinity;
  for (const v of values) if (Number.isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!Number.isFinite(lo)) return { lines: [], labels: [] };

  const lines = [], labels = [];
  for (let level = Math.ceil(lo / step) * step; level <= hi; level += step) {
    // ---- marching squares: one or two segments per cell, endpoints keyed
    // by the grid edge they cross, so segments can be joined end to end.
    const point = new Map();        // edge key -> [lat, lon, gradient]
    const links = new Map();        // edge key -> [edge keys it joins]
    const link = (a, b) => {
      if (!links.has(a)) links.set(a, []);
      if (!links.has(b)) links.set(b, []);
      links.get(a).push(b); links.get(b).push(a);
    };
    // Edge keys: 'h' edges run along a row (i, j)-(i, j+1); 'v' edges
    // along a column (i, j)-(i+1, j).
    const cross = (key, i1, j1, i2, j2) => {
      if (point.has(key)) return key;
      const a = at(i1, j1), b = at(i2, j2);
      const t = (level - a) / (b - a);
      const g1 = grad[i1 * C + j1], g2 = grad[i2 * C + j2];
      point.set(key, [
        lats[i1] + (lats[i2] - lats[i1]) * t,
        lons[j1] + (lons[j2] - lons[j1]) * t,
        Number.isFinite(g1) && Number.isFinite(g2) ? g1 + (g2 - g1) * t : (Number.isFinite(g1) ? g1 : g2),
      ]);
      return key;
    };
    for (let i = 0; i < R - 1; i++) {
      for (let j = 0; j < C - 1; j++) {
        const bl = at(i, j), br = at(i, j + 1), tr = at(i + 1, j + 1), tl = at(i + 1, j);
        if (!Number.isFinite(bl) || !Number.isFinite(br) || !Number.isFinite(tr) || !Number.isFinite(tl)) continue;
        const code = (bl > level ? 1 : 0) | (br > level ? 2 : 0) | (tr > level ? 4 : 0) | (tl > level ? 8 : 0);
        if (code === 0 || code === 15) continue;
        const B = () => cross(`h${i},${j}`, i, j, i, j + 1);
        const Rt = () => cross(`v${i},${j + 1}`, i, j + 1, i + 1, j + 1);
        const T = () => cross(`h${i + 1},${j}`, i + 1, j, i + 1, j + 1);
        const L = () => cross(`v${i},${j}`, i, j, i + 1, j);
        switch (code) {
          case 1: case 14: link(L(), B()); break;
          case 2: case 13: link(B(), Rt()); break;
          case 3: case 12: link(L(), Rt()); break;
          case 4: case 11: link(Rt(), T()); break;
          case 6: case 9: link(B(), T()); break;
          case 7: case 8: link(L(), T()); break;
          case 5: case 10: {
            // A saddle: two lines pass through one cell. Which way they pair
            // is decided by the cell's centre, the usual tie-break.
            const centre = (bl + br + tr + tl) / 4 > level;
            if ((code === 5) === centre) { link(L(), T()); link(B(), Rt()); }
            else { link(L(), B()); link(Rt(), T()); }
            break;
          }
        }
      }
    }

    // ---- join segments into lines, starting from loose ends first so an
    // open line is walked from one end to the other, then closed loops.
    const used = new Set();
    const walk = (start) => {
      const keys = [start];
      used.add(start);
      let prev = null, cur = start;
      for (;;) {
        const next = (links.get(cur) || []).find((k) => k !== prev && !used.has(k));
        if (!next) {
          // close a loop back to its start
          if ((links.get(cur) || []).includes(start) && keys.length > 2) keys.push(start);
          break;
        }
        used.add(next); keys.push(next); prev = cur; cur = next;
      }
      return keys;
    };
    const chains = [];
    for (const [k, ns] of links) if (ns.length === 1 && !used.has(k)) chains.push(walk(k));
    for (const k of links.keys()) if (!used.has(k)) chains.push(walk(k));

    for (const keys of chains) {
      if (keys.length < minPoints) continue;
      const pts = keys.map((k) => point.get(k));
      // ---- cut into runs by strength; a run shares its first point with
      // the end of the one before, so the line is drawn without gaps.
      const strength = (g) => (!Number.isFinite(g) ? 0 : g >= STRONG_F_PER_NM ? 2 : g >= BREAK_F_PER_NM ? 1 : 0);
      const runs = [];
      let cur = null;
      for (const p of pts) {
        const s = strength(p[2]);
        if (!cur || cur[0] !== s) {
          const last = cur ? cur[1][cur[1].length - 1] : null;
          cur = [s, last ? [last] : []];
          runs.push(cur);
        }
        cur[1].push(p);
      }
      const out = runs
        .map(([s, rp]) => [s, simplify(rp, tolerance).map(([la, lo2]) => [round3(la), round3(lo2)])])
        .filter(([, rp]) => rp.length >= 2);
      if (!out.length) continue;
      lines.push({ f: round1(level), runs: out });
      // One label per line, at its middle point.
      const mid = pts[Math.floor(pts.length / 2)];
      labels.push([round3(mid[0]), round3(mid[1]), round1(level)]);
    }
  }
  return { lines, labels };
}

const round3 = (x) => Math.round(x * 1000) / 1000;
const round1 = (x) => Math.round(x * 10) / 10;

// Douglas-Peucker on [lat, lon, ...] points.
function simplify(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let best = -1, bestD = tol;
    const [ay, ax] = pts[a], [by, bx] = pts[b];
    const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy);
    for (let k = a + 1; k < b; k++) {
      // A closed ring starts and ends on the same point, so there is no
      // line to measure from; measure from the point itself.
      const d = len < 1e-9
        ? Math.hypot(pts[k][1] - ax, pts[k][0] - ay)
        : Math.abs(dy * (pts[k][1] - ax) - dx * (pts[k][0] - ay)) / len;
      if (d > bestD) { bestD = d; best = k; }
    }
    if (best >= 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, k) => keep[k]);
}

/* ERDDAP's .csv0 (no header): "time,lat,lon,value" per line, latitude
   ascending, longitude fastest. Values in °C or K; returns °F. */
export function gridFromCsv0(text) {
  const latsSet = new Map(), lonsSet = new Map(), rows = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    const parts = line.split(',');
    if (parts.length < 4) continue;
    const la = Number(parts[1]), lo = Number(parts[2]), v = Number(parts[3]);
    if (!Number.isFinite(la) || !Number.isFinite(lo)) continue;
    if (!latsSet.has(la)) latsSet.set(la, latsSet.size);
    if (!lonsSet.has(lo)) lonsSet.set(lo, lonsSet.size);
    rows.push([la, lo, v]);
  }
  const lats = [...latsSet.keys()].sort((a, b) => a - b);
  const lons = [...lonsSet.keys()].sort((a, b) => a - b);
  const li = new Map(lats.map((x, k) => [x, k])), lj = new Map(lons.map((x, k) => [x, k]));
  const values = new Float64Array(lats.length * lons.length).fill(NaN);
  for (const [la, lo, v] of rows) {
    if (!Number.isFinite(v)) continue;
    const c = v > 200 ? v - 273.15 : v;          // MUR is published in °C; guard against kelvin
    values[li.get(la) * lons.length + lj.get(lo)] = c * 9 / 5 + 32;
  }
  return { lats, lons, values };
}

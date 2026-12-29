/* Drawing the satellite maps so they sit where the water is.
 *
 * TWO jobs.
 *
 * 1. Put pictures in the right place. The satellite pictures arrive drawn
 *    with latitude spaced evenly down the image. The map spaces latitude
 *    the way every web map does (Mercator): further apart the further
 *    north. Laid straight on, a picture is right at its top and bottom
 *    edges and wrong in between. Over the old Gulf box that was up to
 *    6 nm at the middle; over the whole area, 8 to 45 N, it would be
 *    about 50 nm. Measured and fixed 2026-12-02, when the temperature
 *    lines - which are placed exactly - did not sit on the colours under
 *    them. mercatorize() redraws a picture row by row so each row lands
 *    on its own latitude.
 *
 * 2. Colour sea temperature for the water on the screen. The server sends
 *    temperatures as numbers (refresh-ocean-wide -> sst-grid.bin.gz), not
 *    a picture, and renderSst() colours them here, stretched between the
 *    coolest and warmest water in view. One fixed scale for the Gulf of
 *    Maine and the Caribbean at once would paint the Gulf in two colours
 *    and hide every break in it; stretched to the view, a break off
 *    Orange Beach gets the whole palette.
 */
import { imageUrl } from './tile-cache.js';

const mercY = (latDeg) => Math.log(Math.tan(Math.PI / 4 + (latDeg * Math.PI) / 360));
const latOfY = (y) => (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * (180 / Math.PI);

/* The palette, purple (cool) through blue, green and yellow to red
   (warm), close to the one the server pictures used so the map still
   looks the way it did. Exported so the legend draws the same thing. */
export const SST_STOPS = [
  [0.00, [128, 0, 160]], [0.14, [48, 32, 255]], [0.30, [0, 176, 255]], [0.44, [0, 224, 128]],
  [0.58, [190, 238, 0]], [0.70, [255, 208, 0]], [0.84, [255, 96, 0]], [1.00, [192, 0, 0]],
];
export const SST_GRADIENT_CSS = `linear-gradient(90deg, ${SST_STOPS.map(([t, c]) => `rgb(${c.join(',')}) ${Math.round(t * 100)}%`).join(', ')})`;

function colourAt(t) {
  for (let k = 1; k < SST_STOPS.length; k++) {
    const [t1, c1] = SST_STOPS[k];
    if (t <= t1) {
      const [t0, c0] = SST_STOPS[k - 1];
      const f = (t - t0) / (t1 - t0 || 1);
      return c0.map((v, i) => Math.round(v + (c1[i] - v) * f));
    }
  }
  return SST_STOPS[SST_STOPS.length - 1][1];
}

const toBlobUrl = (canvas) => new Promise((resolve, reject) => {
  canvas.toBlob((b) => (b ? resolve(URL.createObjectURL(b)) : reject(new Error('could not draw'))), 'image/png');
});

const loadImage = (src) => new Promise((resolve, reject) => {
  const img = new Image();
  img.onload = () => resolve(img);
  img.onerror = () => reject(new Error('image did not load'));
  img.src = src;
});

/** An evenly-spaced-latitude picture, redrawn for the web map. Resolves to
    a blob URL to hand to L.imageOverlay with the same bounds. */
export async function mercatorize(src, south, north, { clearBlack = false } = {}) {
  const img = await loadImage(src);
  const W = img.naturalWidth, Hsrc = img.naturalHeight;
  if (!W || !Hsrc) throw new Error('empty image');
  const yS = mercY(south), yN = mercY(north);
  const H = Hsrc;                       // same number of rows, just redistributed
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const px = ctx.getImageData(0, 0, W, Hsrc).data;
  /* The chlorophyll stacks published 2026-12-01 to 12-02 had their empty
     pixels (cloud, land) solid black instead of see-through - a palette
     bug, fixed in chl_composite.py - and copies of them are saved on
     phones. No colour on the chlorophyll scale is pure black, so pure
     black is made see-through here, whatever file it came from.
     Done BEFORE the rows are blended below, or the black would be mixed
     into the water next to it as a dark rim. */
  if (clearBlack) {
    for (let k = 0; k < px.length; k += 4) {
      if (px[k] === 0 && px[k + 1] === 0 && px[k + 2] === 0) px[k + 3] = 0;
    }
  }
  /* Each map row is blended from the two picture rows either side of its
     latitude (2026-12-29). Picking the nearest row instead repeated some
     rows and dropped others, a faint staircase across every colour edge.
     The blend is weighted by how see-through each pixel is, so a cloud or
     land gap never pulls a dark edge into the water beside it. Sideways
     the picture is not moved, and the browser's own smooth scaling does
     the rest when the map is zoomed in. */
  const out = ctx.createImageData(W, H);
  const o = out.data;
  for (let r = 0; r < H; r++) {
    const lat = latOfY(yN - ((r + 0.5) / H) * (yN - yS));
    const fy = Math.min(Hsrc - 1, Math.max(0, ((north - lat) / (north - south)) * Hsrc - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(Hsrc - 1, y0 + 1), t = fy - y0;
    const a = y0 * W * 4, b = y1 * W * 4, d = r * W * 4;
    for (let j = 0; j < W * 4; j += 4) {
      const wa = px[a + j + 3] * (1 - t), wb = px[b + j + 3] * t;
      const wsum = wa + wb;
      if (wsum < 0.5) continue;           // stays fully see-through (0,0,0,0)
      o[d + j] = (px[a + j] * wa + px[b + j] * wb) / wsum;
      o[d + j + 1] = (px[a + j + 1] * wa + px[b + j + 1] * wb) / wsum;
      o[d + j + 2] = (px[a + j + 2] * wa + px[b + j + 2] * wb) / wsum;
      o[d + j + 3] = wsum;
    }
  }
  ctx.putImageData(out, 0, 0);
  return toBlobUrl(canvas);
}

/* ---- sea temperature from numbers -------------------------------------- */

/** Fetch (cache first) the grid and what it is. Resolves to
    { meta, bytes, fresh } where fresh resolves to a newer one or null. */
export async function loadSstGrid(metaUrl, gridUrl) {
  const read = async (metaSrc, gridSrc) => {
    const meta = await (await fetch(metaSrc)).json();
    const gz = await (await fetch(gridSrc)).arrayBuffer();
    const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    if (bytes.length !== meta.rows * meta.cols) throw new Error('grid size does not match');
    return { meta, bytes };
  };
  const [m, g] = await Promise.all([imageUrl(metaUrl), imageUrl(gridUrl)]);
  if (!m.url || !g.url) throw new Error('no sea temperature grid');
  const first = await read(m.url, g.url);
  const fresh = (m.fresh && g.fresh)
    ? Promise.all([m.fresh, g.fresh]).then(([mu, gu]) => (mu && gu ? read(mu, gu) : null)).catch(() => null)
    : Promise.resolve(null);
  return { ...first, fresh };
}

const fOf = (enc, b) => enc.base_f + (b - 1) * enc.step_f;

/** The coolest and warmest water in view, in °F: the 2nd and 98th
    percentiles, so one odd cell at the edge does not set the scale, and
    never narrower than 4 °F, so flat water is not dressed up as breaks. */
export function visibleRangeF(grid, view) {
  const { meta, bytes } = grid;
  const { rows, cols, lat0, dlat, lon0, dlon, encoding } = meta;
  const i0 = Math.max(0, Math.floor((view.south - lat0) / dlat)), i1 = Math.min(rows - 1, Math.ceil((view.north - lat0) / dlat));
  const j0 = Math.max(0, Math.floor((view.west - lon0) / dlon)), j1 = Math.min(cols - 1, Math.ceil((view.east - lon0) / dlon));
  const hist = new Uint32Array(256);
  let n = 0;
  const step = Math.max(1, Math.floor(Math.sqrt(((i1 - i0 + 1) * (j1 - j0 + 1)) / 200000)));
  for (let i = i0; i <= i1; i += step) {
    for (let j = j0; j <= j1; j += step) {
      const b = bytes[i * cols + j];
      if (b) { hist[b]++; n++; }
    }
  }
  if (n < 20) return null;
  const pick = (q) => { let acc = 0; for (let b = 1; b < 256; b++) { acc += hist[b]; if (acc >= q * n) return b; } return 255; };
  let lo = fOf(encoding, pick(0.02)), hi = fOf(encoding, pick(0.98));
  if (hi - lo < 4) { const mid = (lo + hi) / 2; lo = mid - 2; hi = mid + 2; }
  return [Math.floor(lo), Math.ceil(hi)];
}

/** Colour the grid between loF and hiF and lay it out for the web map.
    Resolves to a blob URL for L.imageOverlay over meta.bounds. */
export function renderSst(grid, loF, hiF) {
  const { meta, bytes } = grid;
  const { rows, cols, lat0, dlat, encoding } = meta;
  const { south, north, west, east } = meta.bounds;
  const lut = new Uint32Array(256);            // byte -> RGBA (little-endian ABGR)
  for (let b = 1; b < 256; b++) {
    const t = Math.min(1, Math.max(0, (fOf(encoding, b) - loF) / (hiF - loF)));
    const [r, g, bl] = colourAt(t);
    lut[b] = (255 << 24) | (bl << 16) | (g << 8) | r;
  }
  const yS = mercY(south), yN = mercY(north);
  const H = Math.round(cols * (yN - yS) / (((east - west) * Math.PI) / 180));
  const canvas = document.createElement('canvas');
  canvas.width = cols; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(cols, H);
  const out = new Uint32Array(img.data.buffer);
  for (let r = 0; r < H; r++) {
    const lat = latOfY(yN - ((r + 0.5) / H) * (yN - yS));
    const i = Math.round((lat - lat0) / dlat);
    if (i < 0 || i >= rows) continue;
    const src = i * cols, dst = r * cols;
    for (let j = 0; j < cols; j++) out[dst + j] = lut[bytes[src + j]];
  }
  ctx.putImageData(img, 0, 0);
  return toBlobUrl(canvas);
}

/* ---- temperature-break lines for the water on screen ------------------- */

let worker = null, nextId = 0;
const waiting = new Map();
function isoWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./iso-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => { const w = waiting.get(e.data.id); if (w) { waiting.delete(e.data.id); w(e.data); } };
  return worker;
}

/** Lines for the grid inside `view` (plus a margin), at a level of detail
    that keeps the work to about 250,000 cells however far out you are.
    Resolves to { lines, labels } in the same shape as the server file. */
export function linesForView(grid, view) {
  const { meta, bytes } = grid;
  const { rows, cols, lat0, dlat, lon0, dlon, encoding } = meta;
  const padLat = (view.north - view.south) * 0.15, padLon = (view.east - view.west) * 0.15;
  const i0 = Math.max(0, Math.floor((view.south - padLat - lat0) / dlat));
  const i1 = Math.min(rows - 1, Math.ceil((view.north + padLat - lat0) / dlat));
  const j0 = Math.max(0, Math.floor((view.west - padLon - lon0) / dlon));
  const j1 = Math.min(cols - 1, Math.ceil((view.east + padLon - lon0) / dlon));
  if (i1 - i0 < 2 || j1 - j0 < 2) return Promise.resolve({ lines: [], labels: [] });
  const stride = Math.max(1, Math.ceil(Math.sqrt(((i1 - i0 + 1) * (j1 - j0 + 1)) / 250000)));
  const lats = [], lons = [];
  for (let i = i0; i <= i1; i += stride) lats.push(lat0 + i * dlat);
  for (let j = j0; j <= j1; j += stride) lons.push(lon0 + j * dlon);
  const values = new Float64Array(lats.length * lons.length);
  let k = 0;
  for (let i = i0; i <= i1; i += stride) {
    for (let j = j0; j <= j1; j += stride) {
      const b = bytes[i * cols + j];
      values[k++] = b ? fOf(encoding, b) : NaN;
    }
  }
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    waiting.set(id, (m) => (m.ok ? resolve(m) : reject(new Error(m.error))));
    isoWorker().postMessage({
      id, lats, lons, values,
      tolerance: 0.008 * stride, minPoints: 10,
    }, [values.buffer]);
  });
}

/* refresh-ocean-maps — snapshot the ocean satellite layers.

   Every angler opening Ocean Maps used to hit NOAA CoastWatch ERDDAP
   directly. ERDDAP renders each PNG on demand out of gridded NetCDF
   (jplMURSST41 is a 1 km global field), so those requests are slow,
   fail when NOAA is busy, and — at any real user count — are exactly
   how an app gets rate-limited or IP-blocked by NOAA.

   The imagery is identical for every user: one fixed region, one
   "latest" timestep. So render it ONCE here and let everyone read a
   static file off the CDN.

   Writes to the public `ocean-maps` bucket:
     chl-latest.png    chlorophyll, current 8-day composite
     sst-latest.png    sea surface temp, current daily MUR field
     chlh0-latest.png  chlorophyll, twelve days of 750 m passes stacked
                       (built by .github/workflows/chl-composite.yml)
     chld-latest.png   a copy of chlh0, the name older app builds draw
     chlh1/2-latest.png  blank; older builds draw them under chlh0
     manifest.json     { capturedAt, layers: { chl: {...}, sst: {...} } }

   The manifest is what the client checks — it carries per-layer ok/
   bytes so a half-failed refresh is visible rather than silently
   serving a stale or missing image.

   PARTIAL FAILURE IS NOT FATAL: if one layer fetches and the other
   doesn't, the good one is still published and the manifest records
   the failure. Overwriting a working snapshot with nothing would be
   worse than leaving yesterday's image up.

   Auth: x-cron-secret header must match CRON_SECRET (same convention
   as auto-update-regulations), so pg_cron can call it headless.
   Admins can also trigger it from the Ocean panel with a user JWT.

   Body (optional): { width?: number, height?: number } */

import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
// deno-lint-ignore no-explicit-any
import { fixPaletteTransparency } from '../_shared/png-fix.js';
// deno-lint-ignore no-explicit-any
import { isotherms, gridFromCsv0 } from '../_shared/isotherms.js';

const BUCKET = 'ocean-maps';
/* Same failover as find-hotspots, and for the same reason: coastwatch.pfeg
   went fully 503 and took the satellite layers down with it, with no second
   address to try. upwell.pfeg is a separate ERDDAP instance serving the same
   dataset ids. URLs are built with a {H} token where the host goes and the
   fetchers substitute each host in turn, so a builder cannot pin itself to
   one server. */
const ERDDAP_HOSTS = [
  'https://coastwatch.pfeg.noaa.gov/erddap',
  'https://upwell.pfeg.noaa.gov/erddap',
  // A different institution, so it survives a NOAA-wide failure. It carries
  // jplMURSST41 (the sea-temperature layer); the colour layer is an ERD
  // dataset it probably does not have, and a host without a dataset answers
  // 404, which just moves the walk along.
  'https://erddap.marine.usf.edu/erddap',
];
const ERDDAP_BASE = '{H}';
const ERDDAP_WMS = `${ERDDAP_BASE}/wms`;

// Must match REGION_BOUNDS in src/screens_ocean.jsx — [S,W] [N,E].
const REGION = { south: 22.0, west: -98.5, north: 31.5, east: -77.5 };

// Rendered once, so we can afford retina. The old per-user request was
// 600x272 and got upscaled on tablets.
const DEFAULT_W = 1800;
const DEFAULT_H = 816;

// ERDDAP can sit on a slow render for a long time; cap it so one bad
// layer can't run the whole function into its wall-clock limit.
const FETCH_TIMEOUT_MS = 90_000;

const LAYERS = [
  { key: 'chl',  dataset: 'erdMH1chla8day_R2022NRT', variable: 'chlorophyll' },
  { key: 'sst',  dataset: 'jplMURSST41',             variable: 'analysed_sst' },
];

/* SST colour range in °C, by month. Must stay in sync with sstRangeC()
   in src/screens_ocean.jsx, which draws the legend.

   ERDDAP's default range saturated: the Gulf runs 29-32 °C through late
   summer against a palette topping out near 31.7 °C, so the whole basin
   rendered solid red and the temperature BREAKS the layer exists to show
   were invisible. */
function sstRangeC(month: number): [number, number] {
  if (month >= 5 && month <= 8)  return [27, 32];  // Jun-Sep
  if (month >= 3 && month <= 4)  return [22, 29];  // Apr-May
  if (month >= 9 && month <= 10) return [22, 29];  // Oct-Nov
  return [14, 24];                                 // Dec-Mar
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' },
  });
}

/* SST goes through griddap .transparentPng, not WMS.

   This ERDDAP's WMS refuses any style override — it answers
   "STYLE=boxfill/rainbow is invalid (must be \"\")" — and without a
   style it also ignores colorBarMinimum/Maximum, so the palette is
   whatever the dataset defaults to. In late summer that put the entire
   29-32 °C Gulf at the top of the scale: sampled pixels came back
   255,0,0 through 139,0,0, pure red with no green or blue channel.

   griddap's .transparentPng renders just the data (no axes or legend,
   so it drops straight onto the map) and DOES honour .colorBar, which
   is the only way to fix the range. */
/* The colour range, measured rather than assumed.
 *
 * A fixed month table cannot win. Set it wide and every break disappears
 * into one smear; set it narrow and the first unusual week saturates the
 * whole Gulf solid red — which is exactly what happened in October, with
 * water at 29-30 °C against a table topping out at 29.
 *
 * So read a coarse sample of the actual field first and colour between its
 * 2nd and 98th percentiles. The tails are clipped because a single
 * cloud-edge pixel at 15 °C would otherwise stretch the scale and flatten
 * everything real. The span is floored at 3 °C so a genuinely uniform sea
 * does not get amplified into dramatic-looking noise.
 */
async function measuredSstRangeC(dataset: string, variable: string): Promise<[number, number]> {
  const fallback = sstRangeC(new Date().getUTCMonth());
  try {
    // Stride 40 on a 0.01° grid is ~45 km: far too coarse to map, ample
    // to characterise a distribution.
    const subset = `${variable}[(last)][(${REGION.south}):40:(${REGION.north})][(${REGION.west}):40:(${REGION.east})]`;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
    let r: Response | null = null;
    try {
      for (const host of ERDDAP_HOSTS) {
        try {
          const got = await fetch(`${host}/griddap/${dataset}.json?${subset}`, { signal: ctl.signal });
          if (got.ok) { r = got; break; }
        } catch { /* try the next host */ }
      }
    } finally {
      clearTimeout(timer);
    }
    if (!r) return fallback;
    const doc = await r.json();
    const names: string[] = doc.table.columnNames;
    const iVal = names.indexOf(variable);
    const vals: number[] = [];
    for (const row of doc.table.rows) {
      const v = row[iVal];
      if (v != null && Number.isFinite(v)) vals.push(v);
    }
    if (vals.length < 50) return fallback;
    vals.sort((a, b) => a - b);
    const at = (q: number) => vals[Math.min(vals.length - 1, Math.floor(q * vals.length))];
    let lo = at(0.02), hi = at(0.98);
    if (hi - lo < 3) {
      const mid = (hi + lo) / 2;
      lo = mid - 1.5; hi = mid + 1.5;
    }
    return [Math.round(lo * 10) / 10, Math.round(hi * 10) / 10];
  } catch {
    return fallback;
  }
}

function sstGriddapUrl(dataset: string, variable: string, lo: number, hi: number) {
  const subset = `${variable}[(last)][(${REGION.south}):(${REGION.north})][(${REGION.west}):(${REGION.east})]`;
  // .colorBar = palette|continuous|scale|min|max|nSections
  return `${ERDDAP_BASE}/griddap/${dataset}.transparentPng?${subset}&.colorBar=Rainbow|||${lo}|${hi}|`;
}

function wmsUrl(key: string, dataset: string, variable: string, width: number, height: number) {
  const params = new URLSearchParams({
    service: 'WMS', version: '1.3.0', request: 'GetMap',
    crs: 'EPSG:4326',
    bbox: `${REGION.south},${REGION.west},${REGION.north},${REGION.east}`,
    width: String(width), height: String(height),
    layers: `${dataset}:${variable}`, styles: '',
    format: 'image/png', transparent: 'true',
  });
  return `${ERDDAP_WMS}/${dataset}/request?${params.toString()}`;
}

async function fetchLayer(template: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
  let last = { ok: false as const, error: 'no erddap host tried' };
  for (const host of ERDDAP_HOSTS) {
    const got = await fetchLayerFrom(template.replace('{H}', host), host);
    if (got.ok) return got;
    last = got;
  }
  return last;
}

async function fetchLayerFrom(url: string, host: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) return { ok: false, error: `${host} ${r.status}` };
    const ct = r.headers.get('content-type') || '';
    const buf = new Uint8Array(await r.arrayBuffer());
    // ERDDAP reports errors as an XML/text body with a 200, so a
    // non-image content-type or a suspiciously tiny payload means the
    // render failed even though the HTTP call "succeeded".
    if (!/image\/png/i.test(ct)) {
      const head = new TextDecoder().decode(buf.slice(0, 900));
      return { ok: false, error: `non-image response (${ct}): ${head}` };
    }
    if (buf.byteLength < 1000) return { ok: false, error: `suspiciously small png (${buf.byteLength}B)` };
    return { ok: true, bytes: buf };
  } catch (e) {
    const msg = (e as Error).name === 'AbortError'
      ? `timeout after ${FETCH_TIMEOUT_MS}ms`
      : (e as Error).message;
    return { ok: false, error: msg };
  } finally {
    clearTimeout(timer);
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
      },
    });
  }
  if (req.method !== 'POST') return jsonResponse({ error: 'method_not_allowed' }, 405);

  const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
  const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const CRON_SECRET  = Deno.env.get('CRON_SECRET');
  if (!SUPABASE_URL || !SERVICE_ROLE) return jsonResponse({ error: 'server_misconfigured' }, 500);
  if (!CRON_SECRET)                   return jsonResponse({ error: 'missing CRON_SECRET' }, 500);

  // Cron calls carry the shared secret. An admin triggering a manual
  // refresh from the Ocean panel carries a normal user JWT instead.
  const cronOk = req.headers.get('x-cron-secret') === CRON_SECRET;
  let adminOk = false;
  if (!cronOk) {
    const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (jwt) {
      const db = createClient(SUPABASE_URL, SERVICE_ROLE);
      const { data } = await db.auth.getUser(jwt);
      adminOk = ['robertb1023@me.com', 'annelies@reelintel.ai', 'harper@reelintel.ai'].includes((data?.user?.email || '').toLowerCase());
    }
  }
  if (!cronOk && !adminOk) return jsonResponse({ error: 'forbidden' }, 403);

  let width = DEFAULT_W, height = DEFAULT_H;
  try {
    const body = await req.json();
    if (Number.isFinite(body?.width))  width  = Math.max(256, Math.min(4096, Math.floor(body.width)));
    if (Number.isFinite(body?.height)) height = Math.max(256, Math.min(4096, Math.floor(body.height)));
  } catch { /* empty body is fine */ }

  const db = createClient(SUPABASE_URL, SERVICE_ROLE);
  const capturedAt = new Date().toISOString();
  const results: Record<string, unknown> = {};
  let published = 0;

  for (const layer of LAYERS) {
    let sstRange: [number, number] | null = null;
    if (layer.key === 'sst') sstRange = await measuredSstRangeC(layer.dataset, layer.variable);
    const url = layer.key === 'sst'
      ? sstGriddapUrl(layer.dataset, layer.variable, sstRange![0], sstRange![1])
      : wmsUrl(layer.key, layer.dataset, layer.variable, width, height);
    const got = await fetchLayer(url);
    if (!got.ok) {
      // Leave whatever is already in the bucket alone — a stale image
      // beats a missing one.
      results[layer.key] = { ok: false, error: got.error, dataset: layer.dataset };
      continue;
    }
    const path = `${layer.key}-latest.png`;
    const { error } = await db.storage.from(BUCKET).upload(path, got.bytes, {
      contentType: 'image/png',
      upsert: true,
      // Clients get a fresh image within the refresh window without
      // re-downloading on every open.
      cacheControl: '3600',
    });
    if (!error && sstRange) {
      // The legend must read the range the image was actually drawn with.
      // Recomputing it anywhere else is how a scale ends up labelled with
      // numbers the colours do not match.
      await db.storage.from(BUCKET).upload(
        `${layer.key}-latest.json`,
        new Blob([JSON.stringify({ lo: sstRange[0], hi: sstRange[1], unit: 'C', captured_at: capturedAt })]),
        { contentType: 'application/json', upsert: true, cacheControl: '3600' },
      ).catch(() => {});
    }
    if (error) {
      results[layer.key] = { ok: false, error: `upload: ${error.message}`, dataset: layer.dataset };
      continue;
    }
    published += 1;
    results[layer.key] = {
      ok: true, path, bytes: got.bytes.byteLength,
      dataset: layer.dataset, width, height,
    };
  }

  /* Temperature-break lines: one line per whole °F, drawn bold where the
     water changes fast (see _shared/isotherms.js). The numbers come from
     the same MUR field the sea-temp picture is coloured from, every third
     grid point (about 3 km) - measured 2026-12-02 at 1.5 s to fetch, under
     half a second to draw, 65 KB out. The app draws the lines itself, so
     they stay sharp at any zoom. A failure leaves yesterday's file. */
  try {
    const subset = `analysed_sst[(last)][(${REGION.south}):3:(${REGION.north})][(${REGION.west}):3:(${REGION.east})]`;
    let text = '', host = '';
    for (const h of ERDDAP_HOSTS) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 45_000);
      try {
        const r = await fetch(`${h}/griddap/jplMURSST41.csv0?${subset}`, { signal: ctl.signal });
        if (r.ok) { text = await r.text(); host = h; break; }
      } catch { /* next host */ } finally { clearTimeout(timer); }
    }
    if (!text) throw new Error('no ERDDAP host answered');
    const observed = text.slice(0, text.indexOf(','));
    const grid = gridFromCsv0(text);
    const { lines, labels } = isotherms(grid);
    if (lines.length < 10) throw new Error(`only ${lines.length} lines - not published`);
    const body = JSON.stringify({ schema: 'reelintel-isotherms/v1', observed, step_f: 1, bounds: REGION, lines, labels });
    const { error } = await db.storage.from(BUCKET).upload('sst-isotherms.json', new TextEncoder().encode(body), {
      contentType: 'application/json', upsert: true, cacheControl: '3600',
    });
    if (error) throw new Error(`upload: ${error.message}`);
    published += 1;
    results.isotherms = { ok: true, path: 'sst-isotherms.json', bytes: body.length, lines: lines.length, time: observed, host };
  } catch (e) {
    results.isotherms = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  /* The sharp chlorophyll picture: one image, already stacked.
     This used to fetch the three newest 750 m passes and let the app
     stack them. On 2026-11-30 those three covered 27% of the water off
     Orange Beach - the rest was cloud - and Rob asked why the map was
     not complete. Twelve days from two satellites cover 87%, but that
     is twenty-four 14 MB images, which neither this function nor a
     phone can stack. So a GitHub workflow (chl-composite.yml) stacks
     them, newest on top, and leaves one image on the `ocean-data`
     branch; this copies it into the bucket.

     It is written under the names apps ALREADY installed draw - chlh0
     and chld - so they get the full picture today, with no update. The
     two older-pass names they also draw underneath are blanked, because
     a pass left there from November would otherwise show through every
     future cloud hole for ever.

     If the copy fails, what is in the bucket is left alone. */
  const COMPOSITE = 'https://raw.githubusercontent.com/robertboot/know-your-catch/ocean-data';
  // One fully see-through pixel. The one used from 2026-12-01 to 12-02 was
  // a half-see-through BLUE pixel (0,0,255,127) - a common placeholder
  // copied without checking - and installed apps stretched it over the
  // whole Gulf as a blue sheet. Decoded and checked this time.
  const BLANK_PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
  const put = (path: string, bytes: Uint8Array) => db.storage.from(BUCKET).upload(path, bytes, {
    contentType: 'image/png', upsert: true, cacheControl: '3600',
  });
  try {
    const stamp = Date.now();   // the raw host caches by URL for five minutes
    const metaRes = await fetch(`${COMPOSITE}/chl-composite.json?t=${stamp}`);
    if (!metaRes.ok) throw new Error(`composite details: HTTP ${metaRes.status}`);
    const meta = await metaRes.json();
    const b = meta?.bounds || {};
    // An image drawn on other bounds looks fine and is a hundred miles off.
    if (b.south !== REGION.south || b.north !== REGION.north || b.west !== REGION.west || b.east !== REGION.east) {
      throw new Error(`composite bounds ${JSON.stringify(b)} are not this map's`);
    }
    const imgRes = await fetch(`${COMPOSITE}/chl-composite.png?t=${stamp}`);
    if (!imgRes.ok) throw new Error(`composite image: HTTP ${imgRes.status}`);
    // Repairs see-through for stacks made before the palette fix (_shared/png-fix.js).
    const bytes = fixPaletteTransparency(new Uint8Array(await imgRes.arrayBuffer()));
    if (bytes.byteLength < 100_000 || bytes[0] !== 0x89 || bytes[1] !== 0x50) throw new Error(`composite image is not a picture (${bytes.byteLength} bytes)`);
    for (const path of ['chlh0-latest.png', 'chld-latest.png']) {
      const { error } = await put(path, bytes);
      if (error) throw new Error(`upload ${path}: ${error.message}`);
    }
    for (const path of ['chlh1-latest.png', 'chlh2-latest.png']) {
      const { error } = await put(path, BLANK_PNG);
      if (error) throw new Error(`upload ${path}: ${error.message}`);
    }
    // The newsletter's flat copy of the same stack (chl_composite.py).
    // Optional: an older ocean-data branch without it changes nothing.
    try {
      const er = await fetch(`${COMPOSITE}/chl-composite-email.jpg?t=${stamp}`);
      if (er.ok) {
        const eb = new Uint8Array(await er.arrayBuffer());
        if (eb.byteLength > 20_000 && eb[0] === 0xff && eb[1] === 0xd8) {
          await db.storage.from(BUCKET).upload('chl-email.jpg', eb, { contentType: 'image/jpeg', upsert: true, cacheControl: '3600' });
        }
      }
    } catch { /* the email falls back to the 8-day picture */ }
    published += 1;
    const info = {
      ok: true, bytes: bytes.byteLength,
      dataset: 'NOAA-20 + NOAA-21 VIIRS, 750 m, stacked',
      time: meta.newest_pass, oldest: meta.oldest_pass,
      passes: meta.passes_used, covers_pct: meta.covers_pct,
    };
    results.chlh0 = { ...info, path: 'chlh0-latest.png' };
    // The admin Ocean panel reads the sharp layer's status under its old key.
    results.chld = { ...info, path: 'chld-latest.png' };
  } catch (e) {
    results.chlh0 = { ok: false, error: e instanceof Error ? e.message : String(e), dataset: 'chlorophyll composite' };
  }

  const manifest = {
    capturedAt,
    region: REGION,
    layers: results,
  };
  const { error: manErr } = await db.storage.from(BUCKET).upload(
    'manifest.json',
    new TextEncoder().encode(JSON.stringify(manifest, null, 2)),
    { contentType: 'application/json', upsert: true, cacheControl: '300' },
  );
  if (manErr) return jsonResponse({ ok: false, error: `manifest upload: ${manErr.message}`, results }, 500);

  return jsonResponse({ ok: published > 0, published, capturedAt, results });
});

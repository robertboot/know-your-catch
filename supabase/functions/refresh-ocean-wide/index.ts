/* refresh-ocean-wide — the ocean maps beyond the northern Gulf.

   The first ocean maps covered one box, the US Gulf coast and Florida
   (22-31.5 N, 98.5-77.5 W). On 2026-12-02 Rob asked for the whole Gulf
   including Mexico, the Caribbean and the Atlantic coast. This builds the
   map for that whole area (WIDE, below) and leaves refresh-ocean-maps,
   and the files older app builds read, exactly as they were.

   Writes to the public `ocean-maps` bucket:
     sst-grid.bin.gz     sea temperature as numbers, not a picture: one
                         byte per 0.03-degree cell (0 = land or no data,
                         else (F - 28) * 2 + 1), gzipped. The app colours
                         it itself, stretched to whatever water is on the
                         screen, so the colours stay sharp whether you are
                         looking at the whole Atlantic or one ledge.
     sst-grid.json       what the grid is: bounds, size, date, encoding
     chl-wide-latest.png chlorophyll, 8-day composite, the whole area

   Sea temperature is fetched as NetCDF: 13 MB in 8 s, where the same grid
   as text took 33-41 s (measured 2026-12-02).

   Auth: x-cron-secret = CRON_SECRET. Deploy with verify_jwt = false.
*/
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
// deno-lint-ignore no-explicit-any
import { fixPaletteTransparency } from '../_shared/png-fix.js';
// deno-lint-ignore no-explicit-any
import { readGrid } from '../_shared/netcdf3.js';

const BUCKET = 'ocean-maps';
// Must match WIDE_BOUNDS in src/ocean-snapshots.js.
const WIDE = { south: 8.0, west: -98.5, north: 45.0, east: -59.0 };
const STRIDE = 3;                    // MUR is 0.01 degrees; every third point is ~3 km
const ENC_BASE_F = 28, ENC_STEP_F = 0.5;
const HOSTS = [
  'https://coastwatch.pfeg.noaa.gov/erddap',
  'https://upwell.pfeg.noaa.gov/erddap',
  'https://erddap.marine.usf.edu/erddap',
];

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

async function fetchFirst(path: string, timeoutMs: number, want: (r: Response) => boolean) {
  let last = '';
  for (const h of HOSTS) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(`${h}${path}`, { signal: ctl.signal });
      if (r.ok && want(r)) return { r, host: h };
      last = `${h} ${r.status}`;
      await r.body?.cancel();
    } catch (e) { last = `${h} ${(e as Error).name === 'AbortError' ? 'timeout' : (e as Error).message}`; }
    finally { clearTimeout(timer); }
  }
  throw new Error(`no ERDDAP host answered (${last})`);
}

async function gzip(bytes: Uint8Array) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const CRON_SECRET = Deno.env.get('CRON_SECRET') || '';
  if (!CRON_SECRET || req.headers.get('x-cron-secret') !== CRON_SECRET) return json({ error: 'forbidden' }, 403);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } });
  const put = (path: string, body: Uint8Array | string, contentType: string) =>
    db.storage.from(BUCKET).upload(path, typeof body === 'string' ? new TextEncoder().encode(body) : body,
      { contentType, upsert: true, cacheControl: '3600' });
  const results: Record<string, unknown> = {};
  const writeManifest = () => put('wide-manifest.json', JSON.stringify({ refreshed: new Date().toISOString(), bounds: WIDE, results }, null, 1), 'application/json');

  /* ---- chlorophyll for the whole area.
     First choice: twelve days of NOAA-20 and NOAA-21 passes stacked, newest
     on top, at 1.5 km - built by the chl-composite GitHub workflow
     (scripts/ocean/chl_composite.py --wide) and left on the ocean-data
     branch. The 8-day MODIS picture below is the fallback: on 2026-12-02 it
     was mostly cloud holes outside the Gulf. */
  let chlDone = false;
  try {
    const BR = 'https://raw.githubusercontent.com/robertboot/know-your-catch/ocean-data';
    const stamp = Date.now();
    const meta = await (await fetch(`${BR}/chl-composite-wide.json?t=${stamp}`)).json();
    const b = meta?.bounds || {};
    if (b.south !== WIDE.south || b.north !== WIDE.north || b.west !== WIDE.west || b.east !== WIDE.east) throw new Error('composite is for other bounds');
    const r = await fetch(`${BR}/chl-composite-wide.png?t=${stamp}`);
    if (!r.ok) throw new Error(`composite image ${r.status}`);
    // Repairs see-through for stacks made before the palette fix (_shared/png-fix.js).
    const png = fixPaletteTransparency(new Uint8Array(await r.arrayBuffer()));
    if (png.byteLength < 100_000 || png[0] !== 0x89) throw new Error('composite is not a picture');
    const up = await put('chl-wide-latest.png', png, 'image/png');
    if (up.error) throw new Error(`upload: ${up.error.message}`);
    results.chl_wide = { ok: true, bytes: png.byteLength, source: 'VIIRS 12-day stack', newest: meta.newest_pass, covers_pct: meta.covers_pct };
    chlDone = true;
  } catch (e) {
    results.chl_wide_stack = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  // ---- chlorophyll, 8-day composite, the whole area (fallback)
  if (!chlDone) try {
    const params = new URLSearchParams({
      service: 'WMS', version: '1.3.0', request: 'GetMap', crs: 'EPSG:4326',
      bbox: `${WIDE.south},${WIDE.west},${WIDE.north},${WIDE.east}`,
      width: '2260', height: '2120',
      layers: 'erdMH1chla8day_R2022NRT:chlorophyll', styles: '', format: 'image/png', transparent: 'true',
    });
    const { r, host } = await fetchFirst(`/wms/erdMH1chla8day_R2022NRT/request?${params}`, 40_000,
      (x) => /image\/png/i.test(x.headers.get('content-type') || ''));
    const png = new Uint8Array(await r.arrayBuffer());
    if (png.byteLength < 20_000) throw new Error(`chlorophyll image only ${png.byteLength} bytes`);
    const up = await put('chl-wide-latest.png', png, 'image/png');
    if (up.error) throw new Error(`upload: ${up.error.message}`);
    results.chl_wide = { ok: true, bytes: png.byteLength, host };
  } catch (e) {
    results.chl_wide = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  await writeManifest();

  // ---- sea temperature: the grid
  // Last, because it is the slow one: the free plan stops a function at
  // 150 s, and on 2026-12-02 a slow NOAA ran it out before the quick
  // chlorophyll copy ever started. The manifest is written after each part.
  try {
    const q = `analysed_sst[(last)][(${WIDE.south}):${STRIDE}:(${WIDE.north})][(${WIDE.west}):${STRIDE}:(${WIDE.east})]`;
    const { r, host } = await fetchFirst(`/griddap/jplMURSST41.nc?${q}`, 50_000,
      (x) => !/text|html|xml/i.test(x.headers.get('content-type') || ''));
    const g = readGrid(new Uint8Array(await r.arrayBuffer()).buffer, 'analysed_sst');
    const latAsc = g.lat[0] < g.lat[g.lat.length - 1];
    const lats: number[] = latAsc ? g.lat : [...g.lat].reverse();
    const R = lats.length, C = g.lon.length;
    const F = new Float64Array(R * C);
    for (let i = 0; i < R; i++) {
      const src = latAsc ? i : R - 1 - i;
      for (let j = 0; j < C; j++) {
        const c = g.data[src * C + j];
        F[i * C + j] = Number.isFinite(c) ? (c > 200 ? c - 273.15 : c) * 9 / 5 + 32 : NaN;
      }
    }
    const finite = F.reduce((a, v) => a + (Number.isFinite(v) ? 1 : 0), 0);
    if (finite < R * C * 0.2) throw new Error(`only ${finite} of ${R * C} cells have a temperature - not published`);

    const bytes = new Uint8Array(R * C);
    for (let k = 0; k < F.length; k++) {
      const v = F[k];
      bytes[k] = Number.isFinite(v) ? Math.max(1, Math.min(255, Math.round((v - ENC_BASE_F) / ENC_STEP_F) + 1)) : 0;
    }
    const gz = await gzip(bytes);
    // The day the satellite field is for: ERDDAP answers the time axis cheaply.
    let observed: string | null = null;
    try {
      const t = await fetchFirst('/griddap/jplMURSST41.json?time%5B(last)%5D', 10_000, () => true);
      observed = (await t.r.json())?.table?.rows?.[0]?.[0] ?? null;
    } catch { /* the date is a nicety; the map is not */ }
    let up = await put('sst-grid.bin.gz', gz, 'application/gzip');
    if (up.error) throw new Error(`upload grid: ${up.error.message}`);
    const meta = {
      schema: 'reelintel-sst-grid/v1', rows: R, cols: C,
      lat0: lats[0], dlat: (lats[R - 1] - lats[0]) / (R - 1),
      lon0: g.lon[0], dlon: (g.lon[C - 1] - g.lon[0]) / (C - 1),
      bounds: WIDE, order: 'rows south to north, columns west to east',
      encoding: { nodata: 0, base_f: ENC_BASE_F, step_f: ENC_STEP_F, formula: 'F = base_f + (byte - 1) * step_f' },
      observed, refreshed: new Date().toISOString(),
    };
    up = await put('sst-grid.json', JSON.stringify(meta), 'application/json');
    if (up.error) throw new Error(`upload grid details: ${up.error.message}`);
    results.grid = { ok: true, rows: R, cols: C, bytes: gz.byteLength, host };

    // The temperature-break lines are NOT drawn here: for the whole area
    // that ran over the 2-second compute limit edge functions have
    // (2026-12-02, "CPU Time exceeded"). The app draws them from this grid
    // for the water on screen (src/ocean-render.js, linesForView).

  } catch (e) {
    results.sst = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }

  await writeManifest();
  return json({ ok: Object.values(results).some((x: any) => x?.ok), results });
});

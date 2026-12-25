/* The pre-rendered ocean snapshots, and the box they cover — ONE copy.
 *
 * refresh-ocean-maps writes sst-latest.png and chl-latest.png every six
 * hours over a fixed Gulf box. An image overlay is only in the right place
 * if the bounds it is drawn with are exactly the bounds it was rendered
 * over, so those numbers must never be written out twice — the failure is
 * a map that looks perfectly reasonable and is a hundred miles wrong.
 *
 * The edge function has its own copy by necessity (it cannot import from
 * src/), and says so in a comment next to it. Everything on this side
 * reads these.
 */
import { SUPABASE_URL } from './supabase-client.js';

// [SW, NE] as [lat, lon] — Leaflet's order, matching REGION in
// supabase/functions/refresh-ocean-maps/index.ts.
export const SNAPSHOT_BOUNDS = [[22.0, -98.5], [31.5, -77.5]];

export const snapshotUrl = (layerKey) =>
  SUPABASE_URL
    ? `${SUPABASE_URL}/storage/v1/object/public/ocean-maps/${layerKey}-latest.png`
    : null;

// Temperature-break lines, written by refresh-ocean-maps beside the images.
export const isothermsUrl = () =>
  SUPABASE_URL ? `${SUPABASE_URL}/storage/v1/object/public/ocean-maps/sst-isotherms.json` : null;

/* The whole area, since 2026-12-02: the Gulf including Mexico, the
   Caribbean and the Atlantic coast to Maine. Must match WIDE in
   supabase/functions/refresh-ocean-wide/index.ts. SNAPSHOT_BOUNDS above
   stays the Gulf box, because installed apps draw those files over it. */
export const WIDE_BOUNDS = [[8.0, -98.5], [45.0, -59.0]];

const bucket = (name) => (SUPABASE_URL ? `${SUPABASE_URL}/storage/v1/object/public/ocean-maps/${name}` : null);
export const sstGridUrls = () => ({ meta: bucket('sst-grid.json'), grid: bucket('sst-grid.bin.gz') });
export const chlWideUrl = () => bucket('chl-wide-latest.png');

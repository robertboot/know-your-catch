/* Trip plan: waypoints an angler strings together on Plan your trip, and
 * the GPX file that carries them to a chartplotter.
 *
 * BETA (Rob, 2026-12-04): shown to admin accounts (so it shows in the
 * iPhone app for Rob), or on a browser that opened ?beta=trip
 * (remembered on that device; ?beta=off turns that back off).
 *
 * GPX 1.1 is the one waypoint/route file every plotter brand imports
 * (Garmin, Simrad/Lowrance/B&G, Raymarine) from an SD card or USB stick.
 * The file holds the waypoints AND a route through them in order, so the
 * plotter can follow the legs or the angler can pick single marks.
 *
 * Saved on the device, never needs signal: a plan made at the kitchen
 * table must still be there forty miles out.
 */
import { runFrom, compassPoint } from './home-water.js';
import { getLastSession } from './auth.js';
import { isAdminEmail } from './admin-emails.js';

const KEY = 'kyc.trip-plan.v1';
const BETA_KEY = 'kyc.beta.trip';

export function tripBetaOn() {
  try {
    const q = new URLSearchParams(window.location.search).get('beta');
    if (q === 'trip') localStorage.setItem(BETA_KEY, '1');
    if (q === 'off') localStorage.removeItem(BETA_KEY);
    if (localStorage.getItem(BETA_KEY) === '1') return true;
  } catch { /* fall through */ }
  // The iPhone app has no address bar: admins (Rob) always see the beta.
  try { return isAdminEmail(getLastSession()?.user?.email); } catch { return false; }
}

export function readTrip() {
  try {
    const t = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (t && Array.isArray(t.points)) return { name: t.name || 'My trip', speedKt: t.speedKt || 25, points: t.points };
  } catch { /* fall through */ }
  return { name: 'My trip', speedKt: 25, points: [] };
}
export function writeTrip(t) {
  try { localStorage.setItem(KEY, JSON.stringify(t)); } catch { /* private window: lives for the visit */ }
}

let seq = 0;
export const newPointId = () => `wp${Date.now().toString(36)}${(seq++).toString(36)}`;

/** Legs from the port through every waypoint, and back to the port.
    Each: { from, to, dist (nm), brg (deg true), point (compass) }. */
export function tripLegs(home, points, { returnHome = true } = {}) {
  const stops = [{ name: home.label, lat: home.lat, lon: home.lon }, ...points];
  if (returnHome && points.length) stops.push({ name: home.label, lat: home.lat, lon: home.lon });
  const legs = [];
  for (let k = 1; k < stops.length; k++) {
    const a = stops[k - 1], b = stops[k];
    const r = runFrom(a.lat, a.lon, b.lat, b.lon);
    legs.push({ from: a.name, to: b.name, dist: r.dist, brg: r.brg, point: compassPoint(r.brg) });
  }
  return legs;
}

/* Waypoint names on plotters are short and plain: Garmin shows about
   ten characters, some older units choke on anything but letters,
   digits and spaces. */
const plotterName = (s, i) => {
  const clean = String(s || '').replace(/[^A-Za-z0-9 \-]/g, '').trim().slice(0, 14);
  return clean || `WP${String(i + 1).padStart(2, '0')}`;
};
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function tripGpx(trip) {
  const now = new Date().toISOString();
  const names = trip.points.map((p, i) => plotterName(p.name, i));
  const wpts = trip.points.map((p, i) =>
    `  <wpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">\n    <name>${xml(names[i])}</name>\n`
    + `    <desc>${xml(p.note || 'ReelIntel waypoint')}</desc>\n    <sym>Waypoint</sym>\n  </wpt>`).join('\n');
  const rtepts = trip.points.map((p, i) =>
    `    <rtept lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}"><name>${xml(names[i])}</name></rtept>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="ReelIntel" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${xml(trip.name)}</name><time>${now}</time></metadata>
${wpts}
  <rte>
    <name>${xml(plotterName(trip.name, 0))}</name>
${rtepts}
  </rte>
</gpx>
`;
}

/** Hand the file to the phone's share sheet where it can take files
    (iPhone: Save to Files, AirDrop, mail), else download it. */
export async function exportGpx(trip) {
  const text = tripGpx(trip);
  const fname = `${(trip.name || 'trip').replace(/[^A-Za-z0-9\-]+/g, '-').replace(/^-|-$/g, '') || 'trip'}.gpx`;
  const blob = new Blob([text], { type: 'application/gpx+xml' });
  try {
    const file = new File([blob], fname, { type: 'application/gpx+xml' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: trip.name });
      return 'shared';
    }
  } catch (e) {
    if (e && e.name === 'AbortError') return 'cancelled';
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = fname;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return 'downloaded';
}

/* "When are you going?" — a grade for each of the next ten days, for one
 * named water.
 *
 * One copy, used by the app's Plan Your Trip screen and the admin Trip
 * Planning tab (see [[duplicated-knowledge]]). It was built in admin first;
 * on 2026-12-04 Rob asked for it in the app and on the website, with a way
 * to check another water, as long as it is plain which water is shown.
 *
 * Each water is graded at one point offshore, 30-60 nm out, where the boat
 * goes, not at the coast. Daylight hours only (6 AM-6 PM): a 3 AM gale
 * does not stop a trip that leaves at seven. A day's grade leans toward
 * its worst stretch (60% average, 40% worst hour), same as the 6-hour
 * blocks on the Forecast screen.
 */
import { dayScore, biteIndex } from './forecast-extras.js';
import { sunPosition, moonPhase } from './helpers.js';
import { forecastModelsParam, mergeModelHourly } from './forecast-models.js';
import { waterPoint } from './water-point.js';
import { JURISDICTIONS } from './data.js';

export const GRADE_POINTS = {
  al_state:      { lat: 29.8, lon: -87.9 },
  ms_state:      { lat: 29.9, lon: -88.6 },
  la_state:      { lat: 28.6, lon: -90.0 },
  tx_state:      { lat: 27.8, lon: -96.4 },
  fl_state:      { lat: 27.5, lon: -83.6 },
  fl_atlantic:   { lat: 27.8, lon: -79.9 },
  fed_gulf:      { lat: 27.5, lon: -88.5 },
  fed_satlantic: { lat: 28.5, lon: -79.5 },
};

/** The waters that can be graded, in the app's own order and names. */
export const GRADE_WATERS = JURISDICTIONS
  .filter(j => GRADE_POINTS[j.id])
  .map(j => ({ id: j.id, name: j.name, ...GRADE_POINTS[j.id] }));

/** The spot Home grades, one copy for Home and the strip (Rob,
    2026-12-09: they must match): the STARRED fishing spot, else any saved
    spot, else the last catch, else the waters' centre, else the Gulf. */
export function homePlace(state, jurisdiction) {
  const spots = state?.fishingSpots || [];
  const starred = spots.find(s => s.starred) || spots[0] || null;
  const recent = (state?.catchLog || []).find(c => c.lat != null && c.lon != null);
  const jc = jurisdiction?.center;
  return starred ? { lat: starred.lat, lon: starred.lon, name: starred.name, starred: !!starred.starred }
    : recent ? { lat: recent.lat, lon: recent.lon, name: 'Last catch' }
    : jc ? { lat: jc.lat, lon: jc.lon, name: jurisdiction?.name || 'Selected waters' }
    : { lat: 27.5, lon: -84, name: 'Gulf of America' };
}

export function gradeWater(id) {
  return GRADE_WATERS.find(w => w.id === id) || GRADE_WATERS.find(w => w.id === 'fed_gulf');
}

/** The next ten days: [{ iso, label, sub }], today first, local dates. */
export function tripDays(n = 10) {
  const out = [];
  const t0 = new Date(); t0.setHours(12, 0, 0, 0);
  const p = (x) => String(x).padStart(2, '0');
  for (let i = 0; i < n; i++) {
    const d = new Date(t0.getTime() + i * 86400000);
    out.push({
      iso: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
      label: i === 0 ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'short' }),
      sub: d.toLocaleDateString(undefined, { month: 'numeric', day: 'numeric' }),
    });
  }
  return out;
}

/* Last answer per water, so the strip shows something with no signal. */
const CACHE_KEY = (id) => `kyc.day-grades.v1.${id}`;
export function readDayGrades(id) {
  try {
    const raw = JSON.parse(localStorage.getItem(CACHE_KEY(id)) || 'null');
    return raw && raw.days ? raw : null;
  } catch { return null; }
}

/** Fetch the ten days for a water. Resolves to { [iso]: { wind, gust, waveFt, periodS, score } }. */
/* Scored EXACTLY as Home scores its days (screens1.jsx, the ten-day
   outlook): daylight hours by the sun at that spot, the same small bite
   nudge, dayScore (60% average, 40% worst hour), and today counted only
   from now on. Rob, 2026-12-09: Home and this strip "need to match" -
   same spot, same sums, same letter. */
export async function fetchDayGrades(water) {
  const { lat: pinLat, lon: pinLon } = water;
  // Same water point Home reads (water-point.js), so the strip and Home match.
  const { lat, lon } = await waterPoint(pinLat, pinLon);
  const wx = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
    + `&hourly=wind_speed_10m,wind_gusts_10m,weather_code`
    + `&forecast_days=10&timezone=auto&wind_speed_unit=kn&cell_selection=sea`
    + forecastModelsParam(lat, lon);
  const mr = `https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}`
    + `&hourly=wave_height,wave_period&forecast_days=10&timezone=auto&cell_selection=sea`;
  const [a, b] = await Promise.all([fetch(wx), fetch(mr).catch(() => null)]);
  if (!a.ok) throw new Error(`weather ${a.status}`);
  const j = mergeModelHourly(await a.json());
  const m = b && b.ok ? await b.json() : null;
  const marineByMs = new Map();
  (m?.hourly?.time || []).forEach((iso, i) => marineByMs.set(new Date(iso).getTime(), {
    waveFt: m.hourly.wave_height?.[i] != null ? m.hourly.wave_height[i] * 3.28084 : null,
    periodS: m.hourly.wave_period?.[i] ?? null,
  }));
  const moonIllum = moonPhase(new Date()).illumination;
  const nowMs = Date.now();
  const times = j.hourly?.time || [];
  const byDay = {};
  for (let i = 0; i < times.length; i++) {
    const when = new Date(times[i]).getTime();
    const mw = marineByMs.get(when) || null;
    (byDay[times[i].slice(0, 10)] ||= []).push({
      when,
      isDaylight: sunPosition(new Date(when), lat, lon).altitudeDeg > 0,
      wind: j.hourly.wind_speed_10m?.[i],
      gust: j.hourly.wind_gusts_10m?.[i],
      waveFt: mw?.waveFt ?? null,
      periodS: mw?.periodS ?? null,
      weatherCode: j.hourly.weather_code?.[i],
      bite: biteIndex(new Date(when), lat, lon, moonIllum),
    });
  }
  const todayKey = times[0]?.slice(0, 10);
  const out = {};
  for (const [d, hrs] of Object.entries(byDay)) {
    const ahead = hrs.filter(h => h.isDaylight && (d !== todayKey || h.when + 3600000 > nowMs));
    const avg = (k) => {
      const v = ahead.map(h => h[k]).filter(x => x != null);
      return v.length ? v.reduce((x, y) => x + y, 0) / v.length : null;
    };
    const score = dayScore(hrs, d === todayKey ? nowMs : null);
    if (score == null) continue;
    out[d] = { wind: avg('wind'), gust: Math.max(...ahead.map(h => h.gust ?? 0)) || null,
               waveFt: avg('waveFt'), periodS: avg('periodS'), score };
  }
  try { localStorage.setItem(CACHE_KEY(water.id), JSON.stringify({ at: Date.now(), days: out })); } catch { /* fine */ }
  return out;
}

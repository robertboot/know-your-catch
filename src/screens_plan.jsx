/* Plan Your Trip — where to go, and when.
 *
 * Home answers one question: should I go today. This answers the other
 * one, and it is deliberately a separate screen rather than more cards on
 * Home — a trip is planned sitting down, days ahead, not glanced at over
 * coffee.
 *
 * Everything here reads cached rows. The page is opened on the way out of
 * the pass as often as at the kitchen table, so nothing on it may depend
 * on a signal. Where a reading is old, it says so: a break is an
 * OBSERVATION of one satellite pass, and by Thursday a Sunday pass has
 * drifted miles.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { T } from './theme.js';
import { H1, Card } from './components.jsx';
import { client } from './supabase-client.js';
import { OceanMapsScreen, SPOT_COLORS, SPOT_LABELS } from './screens_ocean.jsx';
import { readMarineCache, writeMarineCache, describeAge } from './marine-cache.js';
import { homeWater, reachableSpots, compassPoint, MAX_RUN_NM,
         groupByBreak, spotStanding, spotAgeNote, breakKey,
         plainWhy, spotStats, spotRankColor, formatLatLon } from './home-water.js';
import { GRADE_WATERS, GRADE_POINTS, gradeWater, tripDays, fetchDayGrades, readDayGrades, homePlace } from './day-grades.js';
import { fishabilityGrade, fishabilityColor } from './forecast-extras.js';
import { waterPoint } from './water-point.js';
import { tripBetaOn, readTrip, writeTrip, newPointId, tripLegs, exportGpx } from './trip-plan.js';

const fmt = (n, d = 0) => (n == null ? '—' : Number(n).toFixed(d));

/* "When are you going?" — ten days graded for one named water.
   Back by Rob's request 2026-12-04 (dropped 2026-11-05 because a day grade
   next to Home's this-hour grade looked like a disagreement; so the line
   under it says exactly what is graded: daylight hours, offshore). Another
   water can be checked, and when it is, the card says in so many words
   that these are not your waters, with one tap back. */
function DayStrip({ state, dayIso, onDay, sz, waterId, setWaterId, onForecast, home }) {
  const mine = GRADE_POINTS[state?.jurisdiction] ? state.jurisdiction : null;
  /* Your own waters are graded at the spot Home grades (your starred
     spot), so the two always show the same letter (Rob, 2026-12-09). */
  const own = !mine || waterId === mine;
  const cacheId = own ? `home:${home.lat.toFixed(3)},${home.lon.toFixed(3)}` : waterId;
  const water = own ? { id: cacheId, lat: home.lat, lon: home.lon, name: `⭐ ${home.name}` } : gradeWater(waterId);
  const [cond, setCond] = useState(() => readDayGrades(cacheId)?.days || null);
  const [err, setErr] = useState('');
  const days = useMemo(() => tripDays(), []);

  useEffect(() => {
    let alive = true;
    setErr('');
    setCond(readDayGrades(cacheId)?.days || null);
    fetchDayGrades(water)
      .then((out) => { if (alive) setCond(out); })
      .catch((e) => { if (alive) setErr(String(e?.message || e)); });
    return () => { alive = false; };
  }, [cacheId]);

  const day = cond?.[dayIso] || null;
  const other = mine && waterId !== mine;
  return (
    <Card style={{ padding: sz(14, 16, 18), borderRadius: 16, marginBottom: 14, minWidth: 0, overflow: 'visible' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ ...sideHeading, marginBottom: 0, flex: '1 1 auto' }}>When are you going?</div>
        <PickerChip icon="≋" label={water.name} value={waterId}
                    options={GRADE_WATERS.map(w => ({ value: w.id, label: w.id === mine ? `${w.name} (your waters)` : w.name }))}
                    onPick={setWaterId} />
      </div>
      <div style={{ fontSize: 12.5, color: other ? T.warn : T.inkMute, marginTop: 6, lineHeight: 1.45 }}>
        {other ? (
          <>Showing <b>{water.name}</b>, not your waters.{' '}
            <button type="button" onClick={() => setWaterId(mine)} style={{
              background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit',
              fontSize: 'inherit', color: T.brass, fontWeight: 800, textDecoration: 'underline',
            }}>Back to {gradeWater(mine).name}</button></>
        ) : (
          <>Graded for <b style={{ color: T.ink }}>{water.name}</b>, the same reading as your Home screen: daylight hours, about 10 nm offshore at the buoy on the map.</>
        )}
      </div>
      <div style={{
        display: 'flex', gap: 6, marginTop: 10, paddingBottom: 6, width: '100%', minWidth: 0,
        overflowX: 'auto', overflowY: 'hidden', WebkitOverflowScrolling: 'touch', scrollSnapType: 'x proximity',
      }}>
        {days.map((d) => {
          const c = cond?.[d.iso];
          const col = c?.score != null ? fishabilityColor(c.score) : T.cardEdge;
          const on = dayIso === d.iso;
          return (
            <button key={d.iso} type="button" onClick={() => onDay(d.iso)} style={{
              flex: '0 0 auto', minWidth: 64, padding: '8px 9px', borderRadius: 10, scrollSnapAlign: 'start',
              cursor: 'pointer', textAlign: 'center', color: T.ink, fontFamily: 'inherit',
              background: on ? T.parchmentDeep : 'transparent',
              border: `1px solid ${on ? T.brass : T.cardEdge}`, borderBottom: `3px solid ${col}`,
            }}>
              <div style={{ fontSize: 12.5, fontWeight: 800 }}>{d.label}</div>
              <div style={{ fontSize: 10.5, color: T.inkMute }}>{d.sub}</div>
              <div style={{ fontSize: 14, fontWeight: 900, marginTop: 2, color: col }}>
                {c?.score != null ? fishabilityGrade(c.score) : '—'}
              </div>
            </button>
          );
        })}
      </div>
      {day && (
        <div style={{ fontSize: 13, color: T.inkMute, marginTop: 6, lineHeight: 1.5 }}>
          {fmt(day.wind)} kt{day.gust ? ` gusting ${fmt(day.gust)}` : ''}
          {day.waveFt != null ? ` · ${fmt(day.waveFt, 1)} ft` : ''}
          {day.periodS != null ? ` at ${fmt(day.periodS, 1)} s` : ''}
          {day.score != null && day.score < 60 && (
            <span style={{ color: T.closed, fontWeight: 800 }}> · too rough to be worth planning around</span>
          )}
        </div>
      )}
      {onForecast && (
        <button type="button" onClick={onForecast} style={{
          marginTop: 8, padding: 0, background: 'none', border: 'none', cursor: 'pointer',
          fontFamily: 'inherit', fontSize: 13.5, fontWeight: 800, color: T.brass,
        }}>View the detailed forecast ›</button>
      )}
      {err && !cond && (
        <div style={{ fontSize: 12.5, color: T.inkMute, marginTop: 6 }}>
          No forecast right now (no signal?). The spots below still work.
        </div>
      )}
    </Card>
  );
}

/* A chip that opens a short list under itself. Used for the port and the
   range, which are the two things the whole page is computed from and
   were previously only changeable in Settings, a screen away. */
function PickerChip({ label, icon, options, value, onPick }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ position: 'relative' }}>
      <button type="button" onClick={() => setOpen(o => !o)} style={{
        display: 'inline-flex', alignItems: 'center', gap: 8, cursor: 'pointer',
        padding: '10px 14px', borderRadius: 12, fontFamily: 'inherit',
        fontSize: 13.5, fontWeight: 800, color: T.ink,
        background: T.parchmentDeep, border: `1.5px solid ${open ? T.brass : T.cardEdge}`,
        maxWidth: 190,
      }}>
        <span aria-hidden style={{ color: T.brass }}>{icon}</span>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
        <span aria-hidden style={{ color: T.inkMute, fontSize: 11 }}>▾</span>
      </button>
      {open && (
        <div style={{
          position: 'absolute', top: '100%', left: 0, marginTop: 6, zIndex: 60,
          background: T.parchmentDeep, border: `1px solid ${T.cardEdge}`,
          borderRadius: 12, padding: 6, minWidth: 180,
          boxShadow: '0 8px 22px rgba(0,0,0,.45)',
        }}>
          {options.map((o) => (
            <button key={String(o.value)} type="button"
                    onClick={() => { onPick(o.value); setOpen(false); }}
                    style={{
                      display: 'block', width: '100%', textAlign: 'left', cursor: 'pointer',
                      padding: '9px 11px', borderRadius: 9, border: 'none', fontFamily: 'inherit',
                      fontSize: 13.5, fontWeight: o.value === value ? 800 : 600,
                      color: o.value === value ? T.ink : T.inkSoft,
                      background: o.value === value ? T.cardEdge : 'transparent',
                    }}>{o.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

/* Trip plan (BETA, ?beta=trip). Waypoints from suggested spots or dropped
   on the map, the legs between them from the port, and a GPX file for the
   plotter. See src/trip-plan.js. */
function TripCard({ trip, setTrip, home, adding, setAdding, sz, fill = false }) {
  const [note, setNote] = useState('');
  const letter = (i) => String.fromCharCode(65 + (i % 26));
  const legs = useMemo(() => tripLegs(trip.points), [trip.points]);
  const total = legs.reduce((a, l) => a + l.dist, 0);
  const hours = trip.speedKt > 0 ? total / trip.speedKt : null;
  const hm = (h) => (h == null ? '—' : `${Math.floor(h)}h ${String(Math.round((h % 1) * 60)).padStart(2, '0')}m`);
  const set = (patch) => setTrip((t) => ({ ...t, ...patch }));
  const setPoints = (fn) => setTrip((t) => ({ ...t, points: fn(t.points) }));
  const move = (i, d) => setPoints((ps) => {
    const j = i + d; if (j < 0 || j >= ps.length) return ps;
    const out = ps.slice(); [out[i], out[j]] = [out[j], out[i]]; return out;
  });
  const copy = async (text, what) => {
    try { await navigator.clipboard.writeText(text); setNote(`${what} copied`); }
    catch { setNote('Could not copy — press and hold the text instead'); }
    setTimeout(() => setNote(''), 2500);
  };
  const allText = trip.points.map((p, i) => `${letter(i)}. ${p.name}: ${formatLatLon(p.lat, p.lon)}`).join('\n');
  const btn = (extra) => ({
    padding: '9px 12px', borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit',
    fontSize: 13, fontWeight: 800, border: `1.5px solid ${T.cardEdge}`, background: T.parchmentDeep, color: T.ink, ...extra,
  });
  const small = { width: 30, height: 30, borderRadius: 8, border: `1px solid ${T.cardEdge}`, background: 'transparent',
                  color: T.inkSoft, cursor: 'pointer', fontSize: 14, fontWeight: 900, fontFamily: 'inherit' };

  return (
    <Card style={{ padding: sz(14, 16, 18), borderRadius: 16, marginTop: 14,
                   ...(fill ? { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', boxSizing: 'border-box' } : null) }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ ...sideHeading, marginBottom: 0, flex: '1 1 auto' }}>
          Your trip
        </div>
        <button type="button" onClick={() => setAdding(!adding)}
                style={btn(adding ? { borderColor: T.warn, color: T.warn } : { borderColor: T.brass, color: T.brass })}>
          {adding ? 'Cancel' : '＋ Drop a waypoint'}
        </button>
      </div>
      {adding && (
        <div style={{ marginTop: 8, fontSize: 13, color: T.warn, fontWeight: 700 }}>
          Tap the map where you want the waypoint.
        </div>
      )}
      {!trip.points.length && !adding && (
        <div style={{ marginTop: 8, fontSize: 13, color: T.inkMute, lineHeight: 1.5 }}>
          Drop your first waypoint where you leave from, like your pass or ramp; the trip starts there.
          Then add suggested spots with "Add to trip" or drop more waypoints on the map. You'll get the
          coordinates for each one and a file to load on your chartplotter.
        </div>
      )}

      {trip.points.map((p, i) => (
        <div key={p.id} style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10,
                                 paddingTop: 10, borderTop: `1px solid ${T.cardEdge}` }}>
          <span style={{ flex: '0 0 auto', width: 26, height: 26, borderRadius: 6, background: '#fff', color: '#0b1220',
                         fontWeight: 900, fontSize: 14, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{letter(i)}</span>
          <div style={{ flex: 1, minWidth: 0 }}>
            <input value={p.name} maxLength={40} aria-label={`Name of waypoint ${letter(i)}`}
                   onChange={(e) => { const v = e.target.value; setPoints((ps) => ps.map((x) => (x.id === p.id ? { ...x, name: v } : x))); }}
                   style={{ width: '100%', boxSizing: 'border-box', background: 'transparent', border: 'none',
                            borderBottom: `1px dashed ${T.cardEdge}`, color: T.ink, fontFamily: 'inherit',
                            fontSize: 14.5, fontWeight: 800, padding: '2px 0' }} />
            <button type="button" onClick={() => copy(formatLatLon(p.lat, p.lon), 'Coordinates')}
                    title="Copy coordinates"
                    style={{ background: 'none', border: 'none', padding: '3px 0 0', cursor: 'pointer', fontFamily: 'inherit',
                             fontSize: 13, color: T.inkSoft, fontVariantNumeric: 'tabular-nums', textAlign: 'left' }}>
              {formatLatLon(p.lat, p.lon)} <span style={{ color: T.brass, fontWeight: 800 }}>Copy</span>
            </button>
          </div>
          <button type="button" aria-label="Move up" style={small} onClick={() => move(i, -1)}>↑</button>
          <button type="button" aria-label="Move down" style={small} onClick={() => move(i, 1)}>↓</button>
          <button type="button" aria-label="Remove" style={small}
                  onClick={() => setPoints((ps) => ps.filter((x) => x.id !== p.id))}>✕</button>
        </div>
      ))}

      {trip.points.length > 0 && (
        <>
          <div style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${T.cardEdge}` }}>
            <div style={{ fontSize: 10.5, letterSpacing: 0.6, textTransform: 'uppercase', fontWeight: 800, color: T.inkMute }}>
              The run
            </div>
            {legs.map((l, k) => (
              <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13,
                                    color: T.inkSoft, marginTop: 5, fontVariantNumeric: 'tabular-nums' }}>
                <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {letter(k)} → {letter(k + 1)}
                </span>
                <span style={{ flex: '0 0 auto' }}>
                  {l.dist.toFixed(1)} nm · {String(Math.round(l.brg) % 360).padStart(3, '0')}° {l.point}
                  {trip.speedKt > 0 ? ` · ${hm(l.dist / trip.speedKt)}` : ''}
                </span>
              </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginTop: 8,
                          fontSize: 14, fontWeight: 800, color: T.ink }}>
              <span>Total {total.toFixed(1)} nm · {hm(hours)}</span>
              <label style={{ fontSize: 12.5, color: T.inkMute, fontWeight: 700 }}>
                at{' '}
                <input type="number" min={5} max={70} value={trip.speedKt}
                       onChange={(e) => set({ speedKt: Math.max(0, Number(e.target.value) || 0) })}
                       style={{ width: 52, background: T.parchmentDeep, color: T.ink, border: `1px solid ${T.cardEdge}`,
                                borderRadius: 6, padding: '3px 5px', fontFamily: 'inherit', fontSize: 13 }} /> kt
              </label>
            </div>
            <div style={{ fontSize: 11.5, color: T.inkMute, marginTop: 4 }}>
              Starts at waypoint A. Headings are true, straight-line. Check your plotter for land and hazards.
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 12 }}>
            <button type="button" style={btn({ background: T.brass, color: '#0b1220', borderColor: T.brass })}
                    onClick={async () => { const r = await exportGpx(trip); if (r === 'downloaded') setNote('Saved trip file (.gpx)'); }}>
              Export to plotter (.gpx)
            </button>
            <button type="button" style={btn()} onClick={() => copy(allText, 'All coordinates')}>Copy all coordinates</button>
            <button type="button" style={btn({ color: T.inkMute })}
                    onClick={() => { if (window.confirm('Clear every waypoint from this trip?')) setPoints(() => []); }}>
              Clear
            </button>
          </div>
          <div style={{ fontSize: 11.5, color: T.inkMute, marginTop: 8, lineHeight: 1.5 }}>
            To load on your boat: save the .gpx file to an SD card or USB stick, put it in the chartplotter and
            import waypoints/routes (Garmin, Simrad, Lowrance, B&amp;G and Raymarine all read .gpx). On a Garmin,
            go to User Data &gt; Data Transfer, set File Type to GPX, then Merge from Card.
          </div>
        </>
      )}
      {note && <div style={{ marginTop: 8, fontSize: 12.5, color: T.open, fontWeight: 700 }}>{note}</div>}
    </Card>
  );
}

/* A round arrow, sized for a thumb on a moving boat. */
function PagerButton({ onClick, label, children }) {
  return (
    <button type="button" aria-label={label}
            onClick={(e) => { e.stopPropagation(); onClick(); }}
            style={{
              width: 34, height: 34, borderRadius: '50%', cursor: 'pointer',
              border: `1.5px solid ${T.cardEdge}`, background: T.parchmentDeep,
              color: T.ink, fontSize: 19, fontWeight: 900, lineHeight: 1,
              fontFamily: 'inherit', display: 'flex',
              alignItems: 'center', justifyContent: 'center',
            }}>{children}</button>
  );
}

const sideHeading = {
  fontSize: 13, fontWeight: 800, letterSpacing: 1.4, color: T.ink,
  textTransform: 'uppercase', marginBottom: 12,
};

export function PlanTripScreen({ state, jurisdiction = null, tier = 'phone', onForecast = null }) {
  const [spots, setSpots] = useState(null);
  const [spotsAge, setSpotsAge] = useState(null);
  const [focus, setFocus] = useState(null);   // which break the map should zoom to
  const [pick, setPick] = useState(0);       // which break the card is showing
  const [fromId, setFromId] = useState(null); // which saved spot to plan from
  const [range, setRange] = useState(MAX_RUN_NM);
  const [openPanel, setOpenPanel] = useState(true);
  // Where the map's layer switches go on a wide screen: the sidebar, above
  // the hot spots, instead of a panel opened over the water (Rob, 2026-12-02).
  const [dayIso, setDayIso] = useState(() => tripDays(1)[0].iso);
  const beta = useMemo(() => tripBetaOn(), []);
  const [trip, setTrip] = useState(readTrip);
  const [adding, setAdding] = useState(false);
  useEffect(() => { writeTrip(trip); }, [trip]);
  const addPoint = (p) => setTrip((t) => ({ ...t, points: [...t.points, { id: newPointId(), ...p }] }));
  const onMapPick = useMemo(() => (adding
    ? (ll) => { addPoint({ ...ll, name: `Waypoint ${trip.points.length + 1}` }); setAdding(false); }
    : null), [adding, trip.points.length]);
  const [waterId, setWaterId] = useState(() => (GRADE_POINTS[state?.jurisdiction] ? state.jurisdiction : 'fed_gulf'));
  const homeSpot = useMemo(() => homePlace(state, jurisdiction), [state, jurisdiction]);
  const ownWater = !GRADE_POINTS[state?.jurisdiction] || waterId === state.jurisdiction;
  /* The buoy marks where the grades are READ: ~10 nm out on the water
     from the starred spot (water-point.js), not the pin on the beach.
     Rob, 2026-12-29: the buoy still sat on Orange Beach after the
     readings moved offshore, which looked like nothing had changed. */
  const [homeWp, setHomeWp] = useState(null);
  useEffect(() => {
    let alive = true;
    waterPoint(homeSpot.lat, homeSpot.lon).then((p) => { if (alive) setHomeWp(p); });
    return () => { alive = false; };
  }, [homeSpot.lat, homeSpot.lon]);
  const beacon = useMemo(() => {
    if (ownWater) {
      const at = homeWp || homeSpot;
      return { lat: at.lat, lon: at.lon,
               label: homeWp?.moved ? `⭐ ${homeSpot.name} · offshore reading` : `⭐ ${homeSpot.name}` };
    }
    const w = gradeWater(waterId); return { lat: w.lat, lon: w.lon, label: w.name };
  }, [waterId, ownWater, homeSpot, homeWp]);

  /* Plan from any saved spot, not only the starred one. An angler who
     keeps a boat in two places had to change the star in Settings to ask
     "what about from there" — and changing the star changes every other
     screen too. */
  const ports = useMemo(() => (state?.fishingSpots || [])
    .filter(p => Number.isFinite(p.lat) && Number.isFinite(p.lon)), [state]);
  const home = useMemo(() => {
    const chosen = fromId ? ports.find(p => (p.id || p.name) === fromId) : null;
    return chosen ? { lat: chosen.lat, lon: chosen.lon, label: chosen.name } : homeWater(state);
  }, [state, ports, fromId]);
  /* App passes screenSize(), which says 'tablet-landscape' for a desktop
     browser — a tier this screen never tested for, so every size here
     fell through to the PHONE value and a 27-inch monitor got phone
     type. Both wide tiers are the desktop case. */
  const wide = tier === 'desktop' || tier === 'tablet-landscape';
  const sz = (p, t, d) => (wide ? d : tier === 'tablet' ? t : p);
  const gutter = sz(16, 20, 24);


  useEffect(() => {
    let alive = true;
    (async () => {
      const cached = readMarineCache('hotspots', 0, 0);
      if (cached && alive) {
        setSpots(groupByBreak(reachableSpots(cached.data, home, range)));
        setSpotsAge(cached.ageMs);
      }
      const c = client();
      if (!c) return;
      const since = new Date(Date.now() - 72 * 3600000).toISOString();
      const { data, error } = await c.from('hotspots')
        .select('id,region_id,score,why,kind,lat,lon,sst_f,depth_ft,current_kt,length_nm,bearing_deg,cells,observed_at')
        .gte('observed_at', since)
        .order('score', { ascending: false })
        .limit(60);
      if (!alive || error || !data) return;
      setSpots(groupByBreak(reachableSpots(data, home, range)));
      setSpotsAge(null);
      writeMarineCache('hotspots', 0, 0, data);
    })();
    return () => { alive = false; };
  }, [home.lat, home.lon, range]);

  /* How old these will be on the day picked. Null when there is nothing
     to say — same day, or nothing to say it about. */
  const ageNote = useMemo(() => {
    if (!spots?.length) return null;
    const observed = spots.reduce((a, s) => (a && a > s.observed_at ? a : s.observed_at), null);
    return spotAgeNote(observed, dayIso, dayIso === tripDays(1)[0].iso);
  }, [spots, dayIso]);

  /* One list, numbered once. The map is given the same numbers and the
     same colours, so "2" on the card and "2" on the water are the same
     break rather than two things that look similar. */
  const shown = useMemo(() => (spots || []).slice(0, 6), [spots]);
  const numbers = useMemo(() => {
    const out = {};
    shown.forEach((s, i) => { out[breakKey(s)] = { n: i + 1, color: spotRankColor(i) }; });
    return out;
  }, [shown]);

  useEffect(() => { setPick(0); }, [shown.length]);


  /* Wide: the trip card is exactly as tall as the map beside it and
     scrolls inside (Rob, 2026-12-04). */
  const mapColRef = useRef(null);
  const [mapColH, setMapColH] = useState(null);
  useEffect(() => {
    const el = mapColRef.current;
    if (!wide || !el || typeof ResizeObserver === 'undefined') { setMapColH(null); return undefined; }
    const ro = new ResizeObserver(() => setMapColH(Math.round(el.getBoundingClientRect().height)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [wide]);

  const tripCard = (
    <TripCard trip={trip} setTrip={setTrip} home={home} adding={adding} fill={wide}
              setAdding={(v) => { setAdding(v); if (v) document.getElementById('plan-map')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }}
              sz={sz} />
  );

  return (
    <div style={{ padding: sz('16px 16px 8px', '20px 20px 10px', '24px 24px 12px'),
                  position: 'relative' }}>
      <H1 size={sz(22, 26, 30)} style={{ marginBottom: 4 }}>Plan your trip</H1>
      <div style={{ fontSize: sz(12.5, 14, 15.5), color: T.inkMute, marginBottom: 12, lineHeight: 1.5 }}>
        Find promising water.
      </div>

      {/* The two inputs the whole page is computed from, on the page.
          Wide, they sit up on the title line where a website puts its
          filters, instead of stacking under the heading. */}
      <div style={{ display: 'flex', gap: 9, marginBottom: 14, flexWrap: 'wrap',
                    ...(wide ? { position: 'absolute', top: 24, right: gutter } : null) }}>
        <PickerChip icon="◉" label={home.label} value={fromId}
                    options={[{ value: null, label: `${homeWater(state).label} (default)` },
                              ...ports.map(p => ({ value: p.id || p.name, label: p.name }))]}
                    onPick={setFromId} />
        <PickerChip icon="⌖" label={`${range} nm`} value={range}
                    options={[50, 100, 150, 200].map(n => ({ value: n, label: `${n} nm` }))}
                    onPick={setRange} />
      </div>

      <DayStrip state={state} dayIso={dayIso} onDay={setDayIso} sz={sz} waterId={waterId} setWaterId={setWaterId} home={homeSpot}
                onForecast={onForecast ? () => onForecast({ lat: beacon.lat, lon: beacon.lon, label: beacon.label }) : null} />

      {/* The map, open. It is the answer on this page, not a destination
          off it — a button that only reveals something already loaded is a
          tap that does nothing. Embedded drops the map screen's own title
          and padding so it reads as part of this page. */}
      {/* Wide, the map and the card sit side by side: a browser window is
          wider than it is tall, so stacking them put the card off the
          bottom of a screen that had room for both. Narrow, it stays one
          column, edge to edge — the map is the page there, and a 16 px
          gutter on each side bought nothing and cost the water. */}
      <div style={wide
        ? { display: 'flex', gap: 16, alignItems: 'flex-start', marginTop: 2 }
        : { display: 'block' }}>
      <div ref={mapColRef} style={wide
        ? { flex: '1 1 0', minWidth: 0, borderRadius: 16, overflow: 'hidden',
            border: `1px solid ${T.cardEdge}` }
        : { marginTop: 2, marginLeft: -gutter, marginRight: -gutter }}>
        <div id="plan-map" />
        <OceanMapsScreen isTablet={tier !== 'phone'} initialLayer={null} state={state}
                         embedded focusBreak={focus} spotNumbers={numbers}
                         layersBar={wide} beacon={beacon}
                         tripPoints={beta ? trip.points : null} tripHome={null}
                         onMapPick={beta ? onMapPick : null}
                         onToggleDrop={beta ? () => setAdding((a) => !a) : null}
                         highlightBreak={shown[pick] ? breakKey(shown[pick]) : null}
                         onPickSpot={(k) => {
                           const i = shown.findIndex(x => breakKey(x) === k);
                           if (i >= 0) { setPick(i); setOpenPanel(true); }
                         }} />
      </div>

      {/* The side panel: everything that describes the water the map is
          showing. */}
      <div style={wide ? { flex: '0 0 360px', maxWidth: 360 } : null}>

      {/* Wide: the trip first, then the spots (Rob, 2026-12-04). The
          layers moved onto the map as a row of switches. */}
      {beta && wide && (
        <div style={{ marginTop: -14, marginBottom: 14, display: 'flex', flexDirection: 'column',
                      ...(mapColH ? { height: mapColH + 14 } : null) }}>
          {tripCard}
        </div>
      )}
      {wide && <div style={{ ...sideHeading, margin: '4px 2px 6px' }}>Hot Spots</div>}

      {spots == null && (
        <Card style={{ marginTop: 8 }}>
          <div style={{ padding: 16, textAlign: 'center', color: T.inkMute, fontSize: 14 }}>Loading…</div>
        </Card>
      )}

      {/* Nothing within reach is a real answer, and a better one than the
          nearest thing hundreds of miles away. */}
      {spots?.length === 0 && (
        <Card style={{ marginTop: 8 }}>
          <div style={{ padding: 16, color: T.inkSoft, fontSize: 14, lineHeight: 1.55 }}>
            No breaks within {MAX_RUN_NM} nm of {home.label} in the last satellite pass. The water
            is even out there — worth watching the day strip above and coming back.
          </div>
        </Card>
      )}

      {/* No heading over the card.
          "WHERE TO GO" and two lines explaining the numbering pushed the
          first spot most of a screen below the map it belongs to — a
          heading, a paragraph and a collapse button, to introduce a card
          that says all of it itself. The handle collapses the panel, the
          way the mockup's sheet does. */}
      {shown.length > 0 && (
        <button type="button" aria-label={openPanel ? 'Hide details' : 'Show details'}
                onClick={() => setOpenPanel(o => !o)}
                style={{
                  display: 'block', width: '100%', padding: '9px 0 5px', cursor: 'pointer',
                  background: 'transparent', border: 'none',
                }}>
          <span style={{
            display: 'block', width: 44, height: 5, borderRadius: 999,
            margin: '0 auto', background: T.cardEdge,
          }} />
        </button>
      )}

      <div style={{ marginTop: 4 }}>
        {(openPanel ? [shown[Math.min(pick, shown.length - 1)]] : []).filter(Boolean).map((s) => {
          const i = Math.min(pick, shown.length - 1);
          const key = breakKey(s);
          const colour = spotRankColor(i);
          const on = focus === key;
          const stats = spotStats(s);
          const st = spotStanding(s.score);
          const tone = st.tone === 'good' ? T.open : st.tone === 'fair' ? T.brass : T.inkMute;
          return (
          /* Numbered, and the number is on the map too. Tapping still
             zooms to one, but the map already shows every area on this
             list — the tap is for a closer look, not the only way to see
             where a card is pointing. */
          <Card key={s.id || i} onClick={() => setFocus(on ? null : key)}
                style={{
                  padding: sz(14, 17, 19), borderRadius: 16, cursor: 'pointer',
                  borderLeft: `5px solid ${colour}`,
                  outline: on ? `2px solid ${colour}` : 'none',
                }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 11 }}>
              <span style={{
                flex: '0 0 auto', width: 26, height: 26, borderRadius: '50%',
                background: colour, color: '#0b1220', fontWeight: 900, fontSize: 14,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>{i + 1}</span>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontSize: sz(17, 19, 21), fontWeight: 800, color: T.ink, lineHeight: 1.2 }}>
                  {Math.round(s._run.dist)} nm {compassPoint(s._run.brg)}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 3,
                              flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12.5, color: T.inkMute }}>
                    <span style={{ color: SPOT_COLORS[s.kind] || T.brass, fontWeight: 800 }}>
                      {SPOT_LABELS[s.kind] || s.kind}
                    </span>
                    {' · '}of {home.label}
                    {spotsAge != null ? ` · saved ${describeAge(spotsAge)}` : ''}
                  </span>
                  {/* What the score MEANS, not a letter borrowed from the
                      safety scale. A 20 here is a faint fishing sign; an F
                      on the day strip is a sea you should not be out in. */}
                  <span style={{
                    fontSize: 11, fontWeight: 800, letterSpacing: 0.4,
                    color: tone, border: `1px solid ${tone}55`, borderRadius: 999,
                    padding: '3px 8px', whiteSpace: 'nowrap', textTransform: 'uppercase',
                  }}>{st.label}</span>
                </div>
              </div>
              {/* One at a time, paged from inside the card.
                  Four cards side by side left each too narrow for the
                  numbers it carries and gave the angler four things to
                  read at once. The arrows belong on the card they turn,
                  not in the section heading above it, where they read as
                  controls for the whole page. */}
              {shown.length > 1 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 9, flex: '0 0 auto' }}>
                  <PagerButton label="Previous area"
                               onClick={() => setPick((p) => (p - 1 + shown.length) % shown.length)}>‹</PagerButton>
                  <span style={{ fontSize: 15, fontWeight: 800, color: T.inkMute,
                                 fontVariantNumeric: 'tabular-nums', minWidth: 42, textAlign: 'center' }}>
                    {pick + 1} / {shown.length}
                  </span>
                  <PagerButton label="Next area"
                               onClick={() => setPick((p) => (p + 1) % shown.length)}>›</PagerButton>
                </div>
              )}
            </div>

            {/* A sentence, not the instrument read-out. The server's `why`
                is a comma-run of six measurements ending in the run from
                that REGION's port — a second, different distance to one
                spot, which is the bug the Home card had. */}
            <div style={{ fontSize: sz(13.5, 15, 16), color: T.inkSoft, lineHeight: 1.5, marginTop: 9 }}>
              {plainWhy(s)}
            </div>

            {/* The numbers in a row, so two breaks can be read across
                rather than parsed out of two paragraphs. */}
            {stats.length > 0 && (
              <div style={{ display: 'flex', gap: 18, marginTop: 10, flexWrap: 'wrap' }}>
                {stats.map((x) => (
                  <div key={x.label}>
                    <div style={{ fontSize: 10, letterSpacing: 0.5, color: T.inkMute,
                                  textTransform: 'uppercase', fontWeight: 800 }}>{x.label}</div>
                    <div style={{ fontSize: sz(15, 16.5, 18), fontWeight: 800, color: T.ink,
                                  marginTop: 2 }}>{x.value}</div>
                  </div>
                ))}
              </div>
            )}
            {/* The mark itself, in the units a plotter takes.
                A card that says "22 nm SSW" and nothing else cannot be
                boated to — the angler has to find the area on the map,
                guess a middle and read it off by eye. */}
            {formatLatLon(s.lat, s.lon) && (
              <div style={{ marginTop: 10, paddingTop: 9, borderTop: `1px solid ${T.cardEdge}` }}>
                <div style={{ fontSize: 10, letterSpacing: 0.5, color: T.inkMute,
                              textTransform: 'uppercase', fontWeight: 800 }}>
                  Steer for
                </div>
                <div style={{ fontSize: sz(13.5, 15, 16), fontWeight: 800, color: T.ink,
                              marginTop: 2, fontVariantNumeric: 'tabular-nums' }}>
                  {formatLatLon(s.lat, s.lon)}
                </div>
                <div style={{ fontSize: 11, color: T.inkMute, marginTop: 3, lineHeight: 1.45 }}>
                  Middle of the area — start there and work the edge.
                </div>
                {beta && (() => {
                  const inTrip = trip.points.some((p) => p.spotKey === key);
                  return (
                    <button type="button" disabled={inTrip}
                            onClick={(e) => { e.stopPropagation(); addPoint({ lat: s.lat, lon: s.lon, spotKey: key,
                              name: `Spot ${i + 1} ${SPOT_LABELS[s.kind] || ''}`.trim(), note: plainWhy(s) }); }}
                            style={{ marginTop: 9, padding: '8px 12px', borderRadius: 10, cursor: inTrip ? 'default' : 'pointer',
                                     fontFamily: 'inherit', fontSize: 13, fontWeight: 800,
                                     border: `1.5px solid ${inTrip ? T.cardEdge : T.brass}`, background: 'transparent',
                                     color: inTrip ? T.inkMute : T.brass }}>
                      {inTrip ? '✓ In your trip' : '＋ Add to trip'}
                    </button>
                  );
                })()}
              </div>
            )}
          </Card>
          );
        })}

        {beta && !wide && tripCard}

        {!openPanel && (
          <div style={{ fontSize: 12.5, color: T.inkMute, textAlign: 'center', paddingBottom: 6 }}>
            {shown.length} suggested areas — tap the handle to show them.
          </div>
        )}

        {/* Under the card it qualifies, not above the section. At the top
            it was the first thing read about water the angler had not been
            shown yet; here it reads as the footnote it is. */}
        {/* What goes into a suggested spot, in words, no weights (Rob,
            2026-12-04). Must match find-hotspots' scoring: temperature
            break required, colour / bottom / current corroborate. */}
        {spots != null && (
          <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 12,
                        border: `1px solid ${T.cardEdge}`, fontSize: 12.5, color: T.inkMute, lineHeight: 1.55 }}>
            <div style={{ fontSize: 10.5, letterSpacing: 0.6, textTransform: 'uppercase', fontWeight: 800,
                          color: T.inkSoft, marginBottom: 4 }}>How spots are picked</div>
            Every spot starts with a <b style={{ color: T.ink }}>sea temperature break</b>, then is weighed on
            {' '}<b style={{ color: T.ink }}>water color changes</b> (chlorophyll),
            {' '}<b style={{ color: T.ink }}>bottom drop-offs and ledges</b>, and
            {' '}<b style={{ color: T.ink }}>current</b>. A temperature break is only shown when one of
            those backs it up, so cloud edges and satellite seams don't show up as spots.
          </div>
        )}

        {ageNote && openPanel && shown.length > 0 && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginTop: 10,
                        fontSize: 12, color: T.inkMute, lineHeight: 1.5 }}>
            <span aria-hidden style={{ color: T.brass, fontWeight: 900 }}>ⓘ</span>
            <span>{ageNote}</span>
          </div>
        )}
      </div>
      </div>
      </div>

    </div>
  );
}

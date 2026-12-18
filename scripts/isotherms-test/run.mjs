/* Temperature-break lines (supabase/functions/_shared/isotherms.js).
   Built fields with a known answer: the lines must sit where the water is
   that temperature, be drawn bold only where it changes fast, and never
   cross the coast. */
import { isotherms, gridFromCsv0, BREAK_F_PER_NM } from '../../supabase/functions/_shared/isotherms.js';

let failed = 0;
const ok = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : ' — ' + detail}`); if (!cond) failed += 1; };
const make = (f) => {
  const lats = [], lons = [];
  for (let i = 0; i <= 60; i++) lats.push(28 + i * 0.03);
  for (let j = 0; j <= 80; j++) lons.push(-88 + j * 0.03);
  const values = new Float64Array(lats.length * lons.length);
  lats.forEach((la, i) => lons.forEach((lo, j) => { values[i * lons.length + j] = f(la, lo); }));
  return { lats, lons, values };
};

{ // Warmer to the south by 1 °F per 0.3° of latitude: gentle, lines run east-west.
  const g = make((la) => 80 - (la - 28) * (1 / 0.3));
  const { lines, labels } = isotherms(g);
  const at75 = lines.find((l) => l.f === 75);
  ok('there is a line for each whole degree in the field', lines.length >= 5, `${lines.length} lines`);
  const lat75 = 28 + 5 * 0.3;
  ok('the 75° line runs along the latitude where it is 75°', at75 && at75.runs.every(([, pts]) => pts.every(([la]) => Math.abs(la - lat75) < 0.01)), JSON.stringify(at75?.runs?.[0]?.[1]?.slice(0, 2)));
  ok('a gentle field has no break', lines.every((l) => l.runs.every(([s]) => s === 0)));
  ok('every line has one label', labels.length === lines.length);
}
{ // A sharp front: 70 °F north of 29°N, 78 °F south of it, over 0.1°.
  const g = make((la) => 74 - 4 * Math.tanh((la - 29) / 0.05));
  const { lines } = isotherms(g);
  const mid = lines.find((l) => l.f === 74);
  ok('a sharp front is drawn as a break', mid && mid.runs.some(([s]) => s >= 1), JSON.stringify(mid?.runs?.map(([s]) => s)));
  ok(`its gradient is well over ${BREAK_F_PER_NM} °F per nm`, mid && mid.runs.every(([s]) => s === 2));
}
{ // Land: no line may be drawn through cells with no data.
  const g = make((la, lo) => (lo > -87.4 ? NaN : 80 - (la - 28) * (1 / 0.3)));
  const { lines } = isotherms(g);
  ok('no line is drawn over land', lines.every((l) => l.runs.every(([, pts]) => pts.every(([, lo]) => lo <= -87.4 + 1e-9))));
}
{ // A warm eddy: closed rings.
  const g = make((la, lo) => 76 + 4 * Math.exp(-(((la - 28.9) ** 2) + ((lo + 86.8) ** 2)) / 0.08));
  const { lines } = isotherms(g);
  const ring = lines.find((l) => l.f === 78);
  const pts = ring?.runs.flatMap(([, p]) => p) || [];
  ok('an eddy is drawn as a closed ring', ring && pts.length > 4 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 0.02, JSON.stringify([pts[0], pts[pts.length - 1]]));
}
{ // ERDDAP's csv0 is read in °C and returned in °F.
  const g = gridFromCsv0('2026-11-30T09:00:00Z,22.0,-98.5,NaN\n2026-11-30T09:00:00Z,22.0,-98.47,25.0\n2026-11-30T09:00:00Z,22.03,-98.5,26.0\n2026-11-30T09:00:00Z,22.03,-98.47,27.0\n');
  ok('csv0 is read as a grid, in °F', g.lats.length === 2 && g.lons.length === 2 && Number.isNaN(g.values[0]) && Math.abs(g.values[1] - 77) < 1e-9 && Math.abs(g.values[3] - 80.6) < 1e-9, JSON.stringify([...g.values]));
}

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\nisotherms: all pass');

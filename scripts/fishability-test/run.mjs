/* The grade has to match the water, not the grid cell.
 *
 * Oct 22 2026: Orange Beach graded A+ on a morning an angler called a
 * C-. The data the grade was built from said 5 kt and 1 ft, so the
 * scoring was faithful — the gap is that a wave model reports a smoothed
 * ~8 km significant height and is slow to carry the chop a fresh breeze
 * stands up. subScores now adds the sea the WIND implies (JONSWAP,
 * fetch-limited) when the model has not already counted it.
 *
 * These cases pin both edges: a windy day must come down, and a calm or
 * long-swell day must not be dragged down with it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const out = path.join(mkdtempSync(path.join(tmpdir(), 'fish-')), 'fx.mjs');
execFileSync('npx', ['esbuild', 'src/forecast-extras.js', '--bundle', '--format=esm',
  `--outfile=${out}`, '--loader:.json=json',
  '--define:import.meta.env={"VITE_SUPABASE_URL":"","VITE_SUPABASE_ANON_KEY":"","BASE_URL":"/"}'],
  { cwd: root, stdio: 'pipe' });
const { fishabilityHour, fishabilityGrade, windSeaFromWind } = await import(out);

let failed = 0;
const check = (name, ok, detail) => {
  console.log(`${ok ? 'ok   ' : 'FAIL '} ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) failed++;
};
const score = (h) => fishabilityHour(h);
const g = (h) => fishabilityGrade(score(h));

// The morning that started this. The numbers were real; the grade was
// right FOR THEM, and must stay right — this change must not turn flat
// calm into a mediocre day.
const calmMorning = { wind: 5.1, gust: 6.8, waveFt: 1.0, periodS: 5.1, code: 0 };
check('flat calm still grades A or better', score(calmMorning) >= 90,
      `${score(calmMorning)} ${g(calmMorning)}`);

// A long swell is a nice day, not a bad one — the first cut of this
// change dropped it to F.
const swellDay = { wind: 8, gust: 10, waveFt: 2.0, periodS: 9, code: 0 };
check('8 kt on a 2 ft nine-second swell stays B or better', score(swellDay) >= 80,
      `${score(swellDay)} ${g(swellDay)}`);

// The case the model used to miss: a fresh breeze the wave grid has not
// caught up with. 15 kt builds ~2.5 ft at 4 s over a 20 nm fetch.
const freshBreeze = { wind: 15, gust: 20, waveFt: 1.2, periodS: 5, code: 0 };
check('15 kt over a 1 ft modelled sea no longer grades above C',
      score(freshBreeze) <= 76, `${score(freshBreeze)} ${g(freshBreeze)}`);

const blowing = { wind: 20, gust: 26, waveFt: 2.0, periodS: 5, code: 0 };
check('20 kt grades F', score(blowing) < 60, `${score(blowing)} ${g(blowing)}`);

// More wind can never read as a better day.
let monotonic = true, prev = 101;
for (let w = 4; w <= 26; w += 2) {
  const s = score({ wind: w, gust: w * 1.3, waveFt: 1.0, periodS: 5, code: 0 });
  if (s > prev) monotonic = false;
  prev = s;
}
check('more wind never improves the grade', monotonic);

// The growth law itself, against figures a captain would recognise.
const w15 = windSeaFromWind(15, 20), w25 = windSeaFromWind(25, 20);
check('15 kt over 20 nm builds 2-3 ft at 3.5-4.5 s',
      w15.ft > 2 && w15.ft < 3 && w15.s > 3.5 && w15.s < 4.5,
      `${w15.ft.toFixed(1)} ft @ ${w15.s.toFixed(1)} s`);
check('25 kt over 20 nm builds 3.5-5 ft',
      w25.ft > 3.5 && w25.ft < 5, `${w25.ft.toFixed(1)} ft @ ${w25.s.toFixed(1)} s`);

// A measured split must not be counted twice: the API's total already
// contains its own wind wave.
const measured = { wind: 15, gust: 19, waveFt: 2.2, periodS: 4.5,
                   windWaveFt: 2.0, windWavePeriodS: 4, code: 0 };
const estimated = { wind: 15, gust: 19, waveFt: 2.2, periodS: 4.5, code: 0 };
check('a measured wind wave is not added on top of the total',
      Math.abs(score(measured) - score(estimated)) <= 12,
      `measured ${score(measured)} vs estimated ${score(estimated)}`);

/* ---- LOCKED 2026-12-29 (Rob): "An A needs to be an exceptional day. I
   want to follow Windy closer." and "people's lives are at stake. If they
   go out thinking it's calmer than it is we could be liable."

   Windy's own hourly numbers for Orange Beach, Dec 29-31 2026, graded
   with dayScore. If a change makes any of these kinder, it fails here.
   Loosening them is Rob's call, not a tuning tweak. */
const { dayScore } = await import(out);
const mk = (w, gu, wv, p) => w.map((x, i) => ({ wind: x, gust: gu[i],
  waveFt: Array.isArray(wv) ? wv[i] : wv, periodS: p, isDaylight: true, when: i }));
const windyTue = mk([8.1, 9.7, 11, 11, 12, 11, 11, 10], [13, 14, 16, 16, 16, 15, 14, 12], 0.7, 3);
const windyWed = mk([13, 13, 12, 12, 10, 9.3, 8.4, 6.8], [13, 13, 12, 12, 10, 9, 8, 7], [1, 1, 1.2, 1.2, 1.2, 1.2, 1, 1], 2.8);
const windyThu = mk([11, 11, 12, 12, 10, 9.5, 7.5, 7.5], [11, 12, 12, 12, 11, 10, 8, 8], [.8, .8, 1, .8, .7, .7, .7, .7], 3);
const calmDay  = mk([5, 5, 6, 6, 5, 4, 4, 5], [7, 7, 8, 8, 7, 6, 6, 7], 0.8, 5);
for (const [name, day, max] of [['Windy Tue 12/29 (11 kt gusting 16)', windyTue, 79],
                                ['Windy Wed 12/30 (13 kt, 1.2 ft @ 3 s)', windyWed, 72],
                                ['Windy Thu 12/31 (12 kt easing to 7)', windyThu, 82]]) {
  const s = dayScore(day);
  check(`${name} grades no better than ${fishabilityGrade(max)}`, s <= max, `${s} ${fishabilityGrade(s)}`);
}
check('an A still exists: 5 kt, light gusts, 0.8 ft', dayScore(calmDay) >= 90,
      `${dayScore(calmDay)} ${fishabilityGrade(dayScore(calmDay))}`);
const twelve = score({ wind: 12, gust: 12, waveFt: 0.8, periodS: 4 });
check('12 kt is never an A', twelve < 90, `${twelve} ${fishabilityGrade(twelve)}`);

/* ---- LOCKED: the forecast is read on the WATER, not at the pin.
   Dec 4 the day strip read 20 nm off Dauphin Island. Dec 10, to make it
   match Home, it was moved to the starred spot on the beach, where the
   models read the wind several knots light, and Home said A on a C+ day.
   Every forecast fetch must go through waterPoint(), and the email's
   points must stay offshore. */
import { readFileSync } from 'node:fs';
const land = JSON.parse(readFileSync(path.join(root, 'src/geo/land-wide.json'), 'utf8'));
const { waterPointFrom } = await import(path.join(root, 'src/water-point.js'));
const ob = waterPointFrom(land, 30.2527, -87.385);
check('Orange Beach pin reads ~10 nm south over water', ob.moved && ob.lat < 30.12 && ob.lat > 30.05,
      JSON.stringify(ob));
const di = waterPointFrom(land, 30.25, -88.075);
check('Dauphin Island pin reads offshore', di.moved && di.lat < 30.12, JSON.stringify(di));
const s1 = readFileSync(path.join(root, 'src/screens1.jsx'), 'utf8');
const pinFetches = s1.match(/open-meteo\.com\/v1\/(forecast|marine)\?latitude=\$\{lat\}/g) || [];
check('Home and Forecast fetch at the water point, never the pin',
      pinFetches.length === 0 && (s1.match(/await waterPoint\(lat, lon\)/g) || []).length >= 2,
      `${pinFetches.length} pin fetch(es)`);
const dg = readFileSync(path.join(root, 'src/day-grades.js'), 'utf8');
check('day strip fetches at the water point', dg.includes('await waterPoint(pinLat, pinLon)'));
const email = readFileSync(path.join(root, 'supabase/functions/weekly-report-generate/index.ts'), 'utf8');
check('weekly email reads its forecast at the offshore wx points', /weekForecast\(jur\.wx\[0\], jur\.wx\[1\]\)/.test(email));
check('weekly email grades with the shared fishability-core', email.includes("from '../../../src/fishability-core.js'"));
const models = readFileSync(path.join(root, 'src/forecast-models.js'), 'utf8');
check('wind takes the windier model', /WORST = new Set\(\['wind_speed_10m', 'wind_gusts_10m'\]\)/.test(models));

console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exit(failed ? 1 : 0);

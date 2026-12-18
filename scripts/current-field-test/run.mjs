/* The current layer must draw each point where it IS, and must not punch
   a hole in open water for one missing point.
   Both were wrong until 2026-12-01: the field sat 7.5 nm north-east of
   its data, and one absent point blanked a half-degree square. */
import { createCurrentField } from '../../src/current-field.js';

let failed = 0;
const ok = (name, cond, detail = '') => { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : ' — ' + detail}`); if (!cond) failed += 1; };
const near = (a, b) => Math.abs(a - b) < 1e-9;

// A 4x4 block of cell centres, the way the server publishes them. Each
// point flows due north at a speed that names its own latitude, and due
// east at a speed that names its longitude, so a sample says where the
// field thinks it is.
const lats = [29.125, 29.375, 29.625, 29.875];
const lons = [-87.125, -86.875, -86.625, -86.375];
const vec = (lat, lon) => {
  const u = lon + 87, v = lat - 29;            // east, north
  return [lat, lon, Math.hypot(u, v), (Math.atan2(u, v) * 180) / Math.PI];
};
const full = lats.flatMap((la) => lons.map((lo) => vec(la, lo)));

{
  const f = createCurrentField(full, 0.25);
  const s = f.sample(29.375, -86.875);
  ok('a sample ON a point returns that point', s && near(s[1], 0.375) && near(s[0], 0.125), JSON.stringify(s));
  const m = f.sample(29.5, -86.75);
  ok('a sample between points is the blend', m && near(m[1], 0.5) && near(m[0], 0.25), JSON.stringify(m));
  ok('nothing is drawn north of the last row', f.sample(29.95, -86.875) === null);
  ok('nothing is drawn east of the last column', f.sample(29.375, -86.3) === null);
  ok('seeds sit on the points themselves', f.cells.some(([la, lo]) => near(la, 29.125) && near(lo, -87.125)), JSON.stringify(f.cells[0]));
}
{
  // One point missing from the middle of open water.
  const holed = full.filter(([la, lo]) => !(la === 29.625 && lo === -86.625));
  const f = createCurrentField(holed, 0.25);
  const pts = [[29.5, -86.75], [29.75, -86.75], [29.5, -86.5], [29.75, -86.5]];
  ok('one missing point leaves no hole', pts.every(([la, lo]) => f.sample(la, lo) !== null));
}
{
  // Two missing on one side is a real edge.
  const edge = full.filter(([la]) => la !== 29.875);
  const f = createCurrentField(edge, 0.25);
  ok('two missing corners is the edge: nothing drawn', f.sample(29.75, -86.75) === null);
}
{
  // Points on whole multiples of the step still index correctly.
  const whole = full.map(([la, lo, k, d]) => [la - 0.125, lo - 0.125, k, d]);
  const f = createCurrentField(whole, 0.25);
  const s = f.sample(29.25, -87.0);
  ok('a grid on whole steps works too', s && near(s[1], 0.375), JSON.stringify(s));
}
ok('an empty field samples to nothing', createCurrentField([], 0.25).sample(29, -87) === null);

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log('\ncurrent field: all pass');

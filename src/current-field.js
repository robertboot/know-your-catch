/* The current field itself: the published points, indexed, and a way to
 * read the flow anywhere between them. No Leaflet and no DOM in here, so
 * it can be tested - scripts/current-field-test - without a browser.
 */
const toRad = (d) => (d * Math.PI) / 180;

export function createCurrentField(vectors, step = 0.25) {
  // vectors: [lat, lon, kt, dirDegToward]
  const byKey = new Map();
  /* Where the grid sits. The published points are cell CENTRES - 29.125,
     29.375 … - not multiples of the step, and the index used to be
     Math.round(lat / step). A centre divided by the step is always
     exactly something-and-a-half, which rounds up, so every point was
     filed one half-cell north-east of where it is and the whole field was
     drawn 7.5 nm off - far enough to run the current up the beach. The
     offset is read from the data, so the grid is indexed from its own
     points whatever their phase. */
  const mod = (x) => ((x % step) + step) % step;
  const first = (vectors || []).find((r) => Number.isFinite(r?.[0]) && Number.isFinite(r?.[1]));
  const offLat = first ? mod(first[0]) : 0;
  const offLon = first ? mod(first[1]) : 0;
  const gi = (lat) => Math.round((lat - offLat) / step);
  const gj = (lon) => Math.round((lon - offLon) / step);
  for (const [lat, lon, kt, dir] of vectors || []) {
    // Direction is the compass bearing the water flows TOWARD, which is how
    // a captain says it. Back to components for the maths.
    const u = Math.sin(toRad(dir)) * kt;   // east
    const v = Math.cos(toRad(dir)) * kt;   // north
    byKey.set(`${gi(lat)},${gj(lon)}`, [u, v]);
  }
  const at = (i, j) => byKey.get(`${i},${j}`) || null;

  /* Where the field actually HAS data.
     Particles used to be scattered uniformly across the view, which was
     fine when the data was one region: almost every seed landed on a
     cell. With the whole basin published the grid is sparse and holey —
     land, cloud, water below the 0.03 kt floor — so most seeds landed on
     nothing, died on their first frame and respawned on nothing again.
     The layer was working; it just spent its thousand particles on empty
     water. Seeding FROM the cells puts every particle on live data and
     spreads them the way the field itself is spread. */
  const cells = [...byKey.keys()].map((k) => {
    const [i, j] = k.split(',');
    return [Number(i) * step + offLat, Number(j) * step + offLon];
  });

  /* Bilinear sample. Returns null where the field has no data on any
     corner — over land, or outside the region — so a particle there dies
     instead of drifting on a guess. */
  function sample(lat, lon) {
    const fi = (lat - offLat) / step, fj = (lon - offLon) / step;
    const i0 = Math.floor(fi), j0 = Math.floor(fj);
    const ti = fi - i0, tj = fj - j0;
    let c00 = at(i0, j0), c10 = at(i0 + 1, j0), c01 = at(i0, j0 + 1), c11 = at(i0 + 1, j0 + 1);
    /* Three corners are enough; two are not.
       The rule was all four or nothing, because renormalising over any
       partial set let a particle coast a full cell past the field's edge
       and painted flow across the beach. But the server leaves out a
       point wherever the water is nearly still, and ONE missing point
       then blanked the four squares around it - a half-degree hole in
       the middle of open water, which reads as "no data" where the truth
       is "slack". A single missing corner is filled from the other
       three; with two or more gone it really is the edge, and the
       particle dies. */
    const have = [c00, c10, c01, c11].filter(Boolean);
    if (have.length < 3) return null;
    if (have.length === 3) {
      const fill = [(have[0][0] + have[1][0] + have[2][0]) / 3, (have[0][1] + have[1][1] + have[2][1]) / 3];
      c00 = c00 || fill; c10 = c10 || fill; c01 = c01 || fill; c11 = c11 || fill;
    }
    const u = c00[0] * (1 - ti) * (1 - tj) + c10[0] * ti * (1 - tj)
            + c01[0] * (1 - ti) * tj + c11[0] * ti * tj;
    const v = c00[1] * (1 - ti) * (1 - tj) + c10[1] * ti * (1 - tj)
            + c01[1] * (1 - ti) * tj + c11[1] * ti * tj;
    return [u, v];
  }

  // The box the points span, for the layer to clip its seeding to.
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const [la, lo] of cells) {
    if (la < minLat) minLat = la; if (la > maxLat) maxLat = la;
    if (lo < minLon) minLon = lo; if (lo > maxLon) maxLon = lo;
  }

  return { cells, sample, bounds: { minLat, maxLat, minLon, maxLon } };
}

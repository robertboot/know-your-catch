/* Which verified regulation rows go in public, and what each says today.
 *
 * ONE copy of this, used by everything that tells the public whether a
 * season is open: the snapshot the pages are built from
 * (scripts/reg-snapshot.mjs) and the live answer the pages ask for when
 * they are opened (supabase/functions/reg-status, through the bundle
 * scripts/build-season-logic.mjs writes). Two copies would drift, and a
 * page would say one thing while the server said another.
 *
 * `logic` is the app's own { SPECIES, JURISDICTIONS, seasonState }.
 * `today` is a Date whose LOCAL calendar day is the day on the Gulf
 * coast - see dayOf in src/helpers.js.
 */
export function publicRows(live, logic, today) {
  const { SPECIES, JURISDICTIONS, seasonState } = logic;
  const speciesIds = new Set(SPECIES.map((s) => s.id));
  const jurIds = new Set(JURISDICTIONS.map((j) => j.id));

  /* Two guards, both learned from pages that went out wrong on 2026-11-30.

     WRONG FISH. A batch entered on 2026-07-14 had slipped by one: Alabama
     goliath grouper - a prohibited species - carried gray snapper's rule
     and its page told anglers they could keep ten. Eleven rows were like
     it. The tell is in the note, which opens by naming a different
     species and never names its own. Such a row is left out of the public
     snapshot and reported, rather than printed under the wrong fish.

     ZERO MEANS CLOSED. A bag limit of 0 with a season of "Year-round"
     produced a page headed Open that then said none may be kept. Whatever
     the season sentence says, a fish nobody may keep is closed. */
  const nameOf = new Map(SPECIES.map((s) => [s.id, String(s.commonName || '').toLowerCase()]));
  const otherNames = [...nameOf.entries()].filter(([, n]) => n.length > 6);
  function namesAnotherFish(r) {
    const own = nameOf.get(r.species_id) || '';
    const note = String(r.notes || '').toLowerCase();
    if (!note || !own) return null;
    const ownWords = own.split(/\s+/).filter((w) => w.length > 3);
    if (ownWords.some((w) => note.includes(w))) return null;
    const head = note.slice(0, 80);
    const hit = otherNames.find(([id, n]) => id !== r.species_id && head.includes(n));
    return hit ? hit[1] : null;
  }
  const suspect = [];

  const rows = live
    .filter((r) => speciesIds.has(r.species_id) && jurIds.has(r.jurisdiction_id) && r.season_text)
    .filter((r) => { const other = namesAnotherFish(r); if (other) suspect.push(`${r.species_id}/${r.jurisdiction_id} (note is about ${other})`); return !other; })
    .map((r) => {
      let st = seasonState(r.season_text, today);
      if (Number(r.bag_limit) === 0 && r.bag_limit != null && st.status !== 'closed') st = { status: 'closed' };
      return {
        s: r.species_id, j: r.jurisdiction_id, sector: r.sector || 'all',
        season: r.season_text,
        min: r.min_size_in, max: r.max_size_in, bag: r.bag_limit, boat: r.boat_limit,
        notes: r.notes || null,
        verified: r.verified_at ? String(r.verified_at).slice(0, 10) : null,
        source: r.source_url || null,
        status: st.status,
        opens: st.opensOn ? String(st.opensOn).slice(0, 10) : null,
      };
    })
    .sort((a, b) => a.j.localeCompare(b.j) || a.s.localeCompare(b.s) || a.sector.localeCompare(b.sector));
  return { rows, suspect };
}

import { SPECIES, JURISDICTIONS, COMPARISONS, DATA_BUILD_DATE } from './data.js';
import photoManifest from '../photos/manifest.json';
import { speciesPhotoOverride } from './species-store.js';

// Proprietary images are served from the repo via GitHub raw (same
// public source the feeds use); licensed fallbacks come from their URL.
const PHOTO_RAW = 'https://raw.githubusercontent.com/robertboot/know-your-catch/claude/upload-app-assets-NUxRr/';

// Best available photo for a species, or null (caller draws the
// FishMark illustration). Preference order:
//   1. Admin-uploaded Supabase override (species_photos primary row)
//   2. Bundled manifest — proprietary file in the repo
//   3. Bundled manifest — external fallback URL
//   4. null → FishMark placeholder illustration
export function speciesPhoto(id) {
  const override = speciesPhotoOverride(id);
  if (override) return override;
  const e = photoManifest.species && photoManifest.species[id];
  if (!e) return null;
  if (e.primary === 'proprietary' && e.proprietary) {
    return { url: PHOTO_RAW + e.proprietary, proprietary: true };
  }
  if (e.primary === 'fallback' && e.fallback && e.fallback.url) {
    return { url: e.fallback.url, credit: e.fallback.credit, license: e.fallback.license };
  }
  return null;
}

export const speciesById = (id) => SPECIES.find(s => s.id === id);
export const jurisdictionById = (id) => JURISDICTIONS.find(j => j.id === id);

/* Single gate for "should an angler ever see this species?" — use it on
   EVERY user-facing list, picker, search, and quiz pool.

   Three ways a row is admin-only:
     - active === false          deactivated by the admin
     - id starts with '_'        the _unassigned "needs species" bucket
     - category starts with '_'  the _admin "needs category" bucket

   The category check is the one that bites: species-store assigns
   '_admin' to any cloud row whose category isn't recognised, so a LIVE
   species with a typo'd category silently becomes angler-visible under
   a "Misc" header. Each surface used to inline its own subset of these
   rules, which is how the misc bucket leaked into Search and the
   species list while Regulations correctly hid it. */
export function isAnglerVisible(s) {
  if (!s) return false;
  if (s.active === false) return false;
  if (String(s.id || '').startsWith('_')) return false;
  if (String(s.category || '').startsWith('_')) return false;
  return true;
}

// The federal jurisdiction that governs a given jurisdiction's coast.
// Atlantic-coast waters answer to Federal South Atlantic (SAFMC); all
// others to Federal Gulf (GMFMC). Accepts an id or a jurisdiction object.
export const federalJurisdictionFor = (jur) => {
  const coast = (typeof jur === 'string' ? jurisdictionById(jur) : jur)?.coast;
  return coast === 'atlantic' ? 'fed_satlantic' : 'fed_gulf';
};

export function getComparison(idA, idB) {
  const k1 = `${idA}:${idB}`;
  const k2 = `${idB}:${idA}`;
  if (COMPARISONS[k1]) return { features: COMPARISONS[k1], reversed: false };
  if (COMPARISONS[k2]) return { features: COMPARISONS[k2], reversed: true };
  return null;
}

export function formatSize(inches, units) {
  if (inches == null) return '—';
  return units === 'metric' ? `${Math.round(inches * 2.54)} cm` : `${inches} in`;
}

export function formatWeight(lb, units) {
  if (lb == null) return '—';
  return units === 'metric' ? `${(lb * 0.4536).toFixed(1)} kg` : `${lb} lb`;
}

export function daysSince(iso) {
  if (!iso) return 9999;
  return Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
}

export function isStale(meta) {
  // v1 ships bundled seed data and has no sync. Until a real sync writes a
  // fresh lastSyncDate, the baseline is the build date — that's not "stale,"
  // it's just the shipped data. Staleness only applies post-sync.
  if (!meta?.lastSyncDate || meta.lastSyncDate === DATA_BUILD_DATE) return false;
  return daysSince(meta.lastSyncDate) > 7;
}

// The displayed answer: strip the hedge wording so a season reads as an
// answer, not a punt. Freshness/uncertainty is signalled separately (the
// "as of <date>, unofficial" asterisk + official-source link).
export function cleanSeason(open) {
  if (!open) return null;
  let s = String(open)
    .replace(/\s*\(verify\)/ig, '')
    .replace(/\s*[—-]\s*verify\b.*$/i, '')
    .replace(/\btypical\b/ig, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (/^check current season$/i.test(s) || /^verify/i.test(s) || s === '') {
    return 'Set in-season — see official source';
  }
  return s;
}

/* ------------------------------------------------------------------
   Date-aware season evaluation.
   Parses the human "open" string against a given date and returns a
   precise state. Conservative by design: if it can't confidently parse
   dates it falls back to the coarse keyword status and never flips a
   stated closure to "open".
   ------------------------------------------------------------------ */
const MONTHS = { jan:0, feb:1, mar:2, apr:3, may:4, jun:5, jul:6, aug:7, sep:8, oct:9, nov:10, dec:11 };
const MONTH_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';

function mkDate(monthStr, day, year) {
  const m = MONTHS[monthStr.slice(0, 3).toLowerCase()];
  if (m == null) return null;
  return new Date(Date.UTC(year, m, day, 12, 0, 0));
}

/* The calendar day it is where the angler is, as the same kind of value
   mkDate makes for a date in a rule.

   A season date is a day, not an instant. mkDate pins each one to noon
   UTC, and `today` used to be compared to that as a clock time - so
   every boundary moved at noon UTC, which is 6 a.m. Central. On the last
   day of a closure the fish read OPEN from 6 a.m. (ten flounder pages
   said so on Nov 30, the closure's last day), and a season opening on
   Dec 1 read "upcoming" until 6 a.m. The app made the same mistake on
   the phone, at the same hour.

   Pinning today to noon UTC of ITS OWN calendar day - read off the
   device's clock, which is the angler's - makes every comparison in
   this file a comparison of days. Scripts that run on a server set TZ
   to the fishing coast's zone first, so their "today" is the coast's. */
function dayOf(d) {
  const t = d instanceof Date ? d : new Date(d);
  return new Date(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate(), 12, 0, 0));
}

// Pull every "Mon D[, YYYY] – Mon D[, YYYY]" range out of a string
// with its character offset. Separators cover what both humans and
// the AI-draft pipeline write: en/em dash, hyphen, and the words
// to / through / thru / until. ("June 1 through August 31" was
// previously unparseable, which sent perfectly good verified seasons
// into the 'unknown' bucket.)
//
// Year resolution, in order:
//   - explicit year on a date binds to THAT date ("Nov 1, 2025 -
//     Feb 28, 2026" is a real split-year window, not an inverted one)
//   - a lone trailing year fills the start date too
//   - no years at all: fallbackYear for both, and an inverted result
//     (Nov 1 – Feb 28) is a calendar wrap → end rolls into next year
const RANGE_SEP = `(?:\\s*[–—-]\\s*|\\s+(?:to|through|thru|until)\\s+)`;
// The second month is optional - "April 1-30, 2026" is a range inside one
// month, and reading it as no range at all left an April spawning closure
// invisible. A bare second number is only a day when it is not a measure:
// "Jan 1 - 2 fish" and "Sept 1 - 15 in" are limits, not dates.
const NOT_A_MEASURE = `(?!\\d)(?!\\s*(?:in\\b|inch|fish|per\\b|ft\\b|lb|"|\u201d))`;
const RANGE_RE_SRC = `${MONTH_RE}\\s+(\\d{1,2})(?:,?\\s*(\\d{4}))?${RANGE_SEP}(?:${MONTH_RE}\\s+(\\d{1,2})|(\\d{1,2})${NOT_A_MEASURE})(?:,?\\s*(\\d{4}))?`;
function parseRanges(text, fallbackYear) {
  const re = new RegExp(RANGE_RE_SRC, 'ig');
  const out = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    // Groups: 1 month, 2 day, 3 year | 4 month, 5 day (two-month form)
    // or 6 day (same-month form) | 7 year.
    const monB = m[4] || m[1];
    const dayB = +(m[5] || m[6]);
    const yearA = m[3] ? +m[3] : (m[7] ? +m[7] : fallbackYear);
    const yearB = m[7] ? +m[7] : (m[4] ? fallbackYear : yearA);
    let a = mkDate(m[1], +m[2], yearA);
    let b = mkDate(monB, dayB, yearB);
    // Calendar wrap without explicit years: "Nov 1 – Feb 28" means
    // the end lands in the following year, not eleven months before
    // the start.
    const wrapped = !!(a && b && b < a && !m[3] && !m[7]);
    if (wrapped) {
      b = mkDate(monB, dayB, yearB + 1);
    }
    // Explicitly-dated inverted ranges are data errors — drop them
    // rather than evaluate a window that can never be active.
    if (a && b && b >= a) out.push({ a, b, idx: m.index, end: m.index + m[0].length, yearless: !m[3] && !m[7] });
    // "Nov 1 – Feb 28" with no years, read in January, is the window that
    // began LAST November. Only the coming one was produced, so a winter
    // closure read as not-yet-started for its whole second half.
    if (a && b && wrapped) {
      const a0 = mkDate(m[1], +m[2], yearA - 1), b0 = mkDate(monB, dayB, yearB);
      if (a0 && b0 && b0 >= a0) out.push({ a: a0, b: b0, idx: m.index, end: m.index + m[0].length });
    }
  }
  return out;
}

/* Which ranges are CLOSURES and which are the season itself.

   The rule used to be position alone: every range after the first
   closure word is a closure. That is right for "Closed Jan 1 – Feb 28"
   and wrong for the sentence the regulation updater writes once a season
   is over:

     "Closed — 2026 season was September 1, 2026 - October 14, 2026 …"
     "Closed — 2026 Gulf state waters season (Sept 1 – Oct 13, 2026) has ended …"

   There the range is the season that RAN. Read as a closure it becomes a
   closure that finished in October, and "outside the stated closure" is
   open - so Alabama and Florida greater amberjack both showed Season
   Open six weeks after they shut. A past-tense marker beside the range
   says which it is: before it ("ran", "was", "were", "opened"), or after
   it ("has ended", "concluded"). The clause is judged on its own, so
   "Open Aug 1 – Dec 31; closed Jan 1 – Feb 28" still splits correctly. */
const RAN_BEFORE_RE = /\b(?:ran|was|were|opened)\b/;
const ENDED_AFTER_RE = /^[\s)]*(?:has|have|had)?\s*(?:ended|concluded)\b/;
function splitRanges(raw, ranges) {
  const o = String(raw).toLowerCase();
  const closedAt = o.search(CLOSURE_VOCAB_RE);
  const closedRanges = [];
  const openRanges = [];
  for (const r of ranges) {
    const before = o.slice(0, r.idx).split(/[;.]/).pop();
    const after = o.slice(r.end ?? r.idx).split(/[;.]/)[0];
    const ranPast = RAN_BEFORE_RE.test(before) || ENDED_AFTER_RE.test(after);
    // "Closed Oct 15 - Nov 30; open Dec 1 - Oct 14 otherwise": the second
    // range sits after the word "closed" but its own clause says open.
    // ...or says it straight after: "May 1 - Dec 31, 2026 open, next
    // closure begins Jan 1".
    const saysOpen = (/\bopen\b/.test(before) && !CLOSURE_VOCAB_RE.test(before))
      || /^[\s,]*open\b/.test(after);
    if (closedAt >= 0 && r.idx >= closedAt && !ranPast && !saysOpen) closedRanges.push(r);
    else openRanges.push(r);
  }
  return { closedAt, closedRanges, openRanges };
}

/* The sentence to judge, with commentary set aside.

   Parentheses in these rows are asides, and they are full of dates that
   are not the season: "Year-round (Sep 1, 2025 - Aug 31, 2026 regulation
   cycle)" is open all year, but its aside is a date range that ended, so
   it read as a season that had ended - Texas snook showed Closed. And
   "Open year-round except closed April 1-30, 2026 (Jan 1 - Mar 31 and
   May 1 - Dec 31)" lists its OPEN months after the word "closed", so they
   read as closures and Florida Atlantic amberjack showed closed in
   November.

   So the text outside the parentheses is read first, and used alone when
   it says enough to decide: a date range, "year-round", or a stated
   closure. Only when it says nothing of the kind - "Open (June 1 - Aug
   31)" - are the parentheses the season, and then they are kept. */
function seasonCore(full) {
  // An aside that itself states a closure or a prohibition is not
  // commentary - "Year-round (closed November 1 - November 30)" - and
  // stays in the sentence.
  const outside = full
    .replace(/\([^)]*\)/g, (p) => (CLOSURE_VOCAB_RE.test(p.toLowerCase()) || PROHIBITED_RE.test(p) ? p : ' '))
    .replace(/\s{2,}/g, ' ').trim();
  if (!outside || outside === full) return full;
  const lo = outside.toLowerCase();
  const decisive = parseRanges(outside, 2000).length > 0
    || /\byear[- ]round\b/.test(lo)
    || /^closed\b/.test(lo)
    || PROHIBITED_RE.test(lo);
  return decisive ? outside : full;
}

/* "Closed — …", "Closed. …", "Closed; …": the row opens by stating its
   status. Not "Closed Jan 1 – Feb 28", where the word begins a window. */
const STATED_CLOSED_RE = /^closed\s*(?:[—–.;]|-\s)/;

// Words that mean "you cannot keep this fish" — shared by the season
// parser and the catch-legality logic so a prohibition never renders
// as an open season no matter which path evaluates it.
export const PROHIBITED_RE = /\bprohibit(?:ed|ion)?\b|\bno\s+(?:retention|harvest|take)\b|\bcatch[\s-]+and[\s-]+release\s+only\b|\bmay\s+not\s+be\s+(?:retained|harvested|kept)\b/i;

const inRange = (d, r) => d >= r.a && d <= r.b;

// status: 'open' | 'closed' | 'upcoming' | 'unknown'
export function seasonState(open, now = new Date()) {
  const today = dayOf(now);   // days, not instants - see dayOf
  const fallback = (status) => ({ status, reason: cleanSeason(open) || 'See official source' });
  if (!open) return { status: 'unknown', reason: 'No season on file' };
  const raw = seasonCore(String(open).trim());
  const o = raw.toLowerCase();
  const year = today.getUTCFullYear();

  if (/not federally managed|not managed in gulf/.test(o))
    return { status: 'unknown', reason: 'Not federally managed — follow state rules' };
  if (/^check current season$/i.test(raw) || /^verify/i.test(o))
    return { status: 'unknown', reason: 'Set in-season — confirm with the agency' };

  // Parse dashed/worded ranges first — "Open Jun 1 – Aug 31" must be
  // treated as a window, not as a bare "Opens Jun 1" start date.
  const ranges = parseRanges(raw, year);

  // Split ranges into closures vs open windows by the position of the
  // FIRST closure word — 'closed', 'closure', 'prohibited', 'no
  // retention/harvest/take' all count, so "Harvest prohibited May 1 –
  // Jul 15" reads as a closure, not an open window. Ranges at/after
  // the closure word are closures.
  const { closedAt, closedRanges, openRanges } = splitRanges(raw, ranges);

  /* A row that begins by saying it is closed, and gives no closure window
     to be outside of, is closed - whatever dates it goes on to mention.
     Those dates are the season that ran, or the next opener; neither can
     make a stated closure read as open. */
  if (STATED_CLOSED_RE.test(o) && closedRanges.length === 0) {
    const next = openRanges.filter(r => today < r.a).sort((x, y) => x.a - y.a)[0];
    if (next && next.a - today <= OPENS_SOON_DAYS * DAY_MS)
      return { status: 'upcoming', reason: `Opens ${fmtDate(next.a)}`, opensOn: next.a.toISOString() };
    return { status: 'closed', reason: openRanges.length ? 'Season has ended for this year' : (cleanSeason(open) || 'Closed') };
  }

  const activeClosure = closedRanges.find(r => inRange(today, r));
  if (activeClosure) {
    // A closure whose reopening is only a few weeks out reads as an
    // upcoming season ("Opens soon"), not a flat "Closed" — anglers
    // plan trips around imminent openers (gag grouper, greater
    // amberjack reopening Sept 1). Farther-off reopenings stay closed.
    const reopen = addDay(activeClosure.b);
    /* The day a closure ends is only the day the season opens if the
       sentence has no open window of its own. "Open May 1 - June 30
       (currently CLOSED July 1 - December 31)" does not open on Jan 1;
       it opens on the next May 1.
       Only a window written WITHOUT a year can be carried forward like
       that - it is a standing annual season. One written with its year,
       "Open Dec 1, 2025 - Oct 14, 2026; closed Oct 15 - Nov 30", is last
       season's dates, and there the end of the closure is the opener. */
    const annual = openRanges.filter(r => r.yearless);
    if (annual.length && !openRanges.some(r => inRange(reopen, r))) {
      const nextStart = annual.map((r) => {
        const d = new Date(r.a);
        while (d <= today) d.setUTCFullYear(d.getUTCFullYear() + 1);
        return d;
      }).sort((x, y) => x - y)[0];
      if (nextStart - reopen > DAY_MS) {
        if (nextStart - today <= OPENS_SOON_DAYS * DAY_MS)
          return { status: 'upcoming', reason: `Opens ${fmtDate(nextStart)}`, opensOn: nextStart.toISOString() };
        return { status: 'closed', reason: `Closed until ${fmtDate(nextStart)}`, opensOn: nextStart.toISOString() };
      }
    }
    if (reopen - today <= OPENS_SOON_DAYS * DAY_MS)
      return { status: 'upcoming', reason: `Opens ${fmtDate(reopen)}`, opensOn: reopen.toISOString() };
    return { status: 'closed', reason: `Closed until ${fmtDate(reopen)}`, opensOn: reopen.toISOString() };
  }

  // "Year-round" is the answer. Any other date range in the sentence is
  // a detail of it - a regulation cycle, a licence year - not a season
  // that can end. Only an active closure, handled above, overrides it.
  //
  // Unless the sentence forbids keeping the fish. "Year-round (harvest
  // prohibited)", "Year-round closure", "Year-round closed to retention"
  // are how a protected species is written, and the prohibition is as
  // often inside the parentheses as outside them - so it is looked for
  // in the whole sentence, not the trimmed one.
  const fullLo = String(open).toLowerCase();
  // "Year-round closure" and "closed year-round" forbid; "subject to
  // closure if the quota is met" and "no seasonal closure" do not.
  const forbids = PROHIBITED_RE.test(fullLo)
    || /\byear[- ]round\s+(?:clos|harvest\s+prohib)/.test(fullLo)
    || /\bclosed\s+year[- ]round\b/.test(fullLo);
  if (/^(open\s+)?year[- ]round\b/.test(o) && !forbids)
    return { status: 'open', reason: closedRanges.length ? 'Open (outside the stated closure)' : 'Open year-round' };
  if (/^(open\s+)?year[- ]round\b/.test(o) && forbids && !ranges.length)
    return { status: 'closed', reason: cleanSeason(open) || 'Retention prohibited' };

  if (openRanges.length) {
    if (openRanges.some(r => inRange(today, r)))
      return { status: 'open', reason: cleanSeason(open) };
    const next = openRanges.filter(r => today < r.a).sort((x, y) => x.a - y.a)[0];
    if (next) return { status: 'upcoming', reason: `Opens ${fmtDate(next.a)}`, opensOn: next.a.toISOString() };
    // "Open Dec 1, 2025 - Oct 14, 2026; closed Oct 15 - Nov 30, 2026",
    // read in December: last season's window is over, but so is the
    // closure that followed it, and the fish is open again.
    const lastOpenEnd = openRanges.reduce((m, r) => (r.b > m ? r.b : m), openRanges[0].b);
    if (closedRanges.some(r => r.a > lastOpenEnd && r.b < today))
      return { status: 'open', reason: 'Open (the stated closure has ended)' };
    return { status: 'closed', reason: 'Season has ended for this year' };
  }

  // Bare "Mon D[, YYYY]" dates with their offsets — prose parsing for
  // strings with no dashed range, e.g. "June 1, 2026 and will close
  // at 12:01 a.m. on October 26, 2026".
  const bareDates = [];
  if (ranges.length === 0) {
    BARE_DATE_RE.lastIndex = 0;
    let dm;
    while ((dm = BARE_DATE_RE.exec(raw)) !== null) {
      const d = mkDate(dm[1], +dm[2], dm[3] ? +dm[3] : year);
      if (d) bareDates.push({ d, idx: dm.index });
    }
  }

  // Prose window: two or more dates in chronological order. Polarity
  // depends on whether closure vocabulary precedes the first date:
  //   "closed June 15, 2026; reopens January 1, 2027" → CLOSED window
  //   "June 1, 2026 and will close on October 26, 2026" → OPEN window
  if (bareDates.length >= 2 && bareDates[0].d < bareDates[bareDates.length - 1].d) {
    const a = bareDates[0].d, b = bareDates[bareDates.length - 1].d;
    const isClosureWindow = closedAt >= 0 && closedAt < bareDates[0].idx;
    if (isClosureWindow) {
      // Inside the stated closure → closed until the reopen date (or
      // "Opens soon" when the reopening is only weeks away); outside
      // it → open.
      if (today >= a && today < b) {
        if (b - today <= OPENS_SOON_DAYS * DAY_MS)
          return { status: 'upcoming', reason: `Opens ${fmtDate(b)}`, opensOn: b.toISOString() };
        return { status: 'closed', reason: `Closed — reopens ${fmtDate(b)}`, opensOn: b.toISOString() };
      }
      return { status: 'open', reason: 'Open (outside the stated closure)' };
    }
    if (today < a)  return { status: 'upcoming', reason: `Opens ${fmtDate(a)}`, opensOn: a.toISOString() };
    if (today <= b) return { status: 'open', reason: cleanSeason(open) };
    return { status: 'closed', reason: 'Season has ended for this year' };
  }

  // An explicit (re)open date — "Opens/Reopens <Mon D>[, YYYY]" with
  // no other window information. Runs whenever no OPEN window parsed,
  // which covers both plain strings and closure-only strings like
  // "Opens May 22, 2026; closed Jul 4 – Jul 6" (evaluated in April,
  // the May 22 open date must yield 'upcoming', not 'open'). Year
  // optional: assume the year that puts the date closest to today.
  {
    const opensM = raw.match(OPENS_RE);
    if (opensM) {
      let d = mkDate(opensM[1], +opensM[2], opensM[3] ? +opensM[3] : year);
      if (d && !opensM[3]) {
        const half = 182 * 86400000;
        if (d - today > half)      d = mkDate(opensM[1], +opensM[2], year - 1);
        else if (today - d > half) d = mkDate(opensM[1], +opensM[2], year + 1);
      }
      if (d) return today < d
        ? { status: 'upcoming', reason: `Opens ${fmtDate(d)}`, opensOn: d.toISOString() }
        : { status: 'open', reason: `Open since ${fmtDate(d)}` };
    }
  }

  // Retention prohibitions with no dates at all — "Retention
  // prohibited (Atlantic)", "Catch and release only" — are closed
  // seasons for keep-or-release purposes, full stop.
  if (PROHIBITED_RE.test(o) || PROHIBITED_RE.test(String(open).toLowerCase()))
    return { status: 'closed', reason: cleanSeason(open) || 'Retention prohibited' };

  // No open windows: a leading Open/Year-round (or a string that only
  // states closures) is open whenever no closure is active right now.
  if (/^(open|year-round|year round)\b/.test(o) || closedRanges.length)
    return { status: 'open', reason: closedRanges.length ? 'Open (outside the stated closure)' : 'Open' };

  return fallback(regStatus({ open }));
}

// Hoisted patterns — seasonState runs per species in list renders
// (~95 calls per rebuild); compiling these per call was measurable
// jank on low-end phones. BARE_DATE_RE is 'g'-flagged: reset
// lastIndex before each use.
const CLOSURE_VOCAB_RE = /closed|closure|prohibit|no\s+(?:retention|harvest|take)/;
const BARE_DATE_RE = new RegExp(`${MONTH_RE}\\s+(\\d{1,2})(?:,?\\s*(\\d{4}))?`, 'ig');
const OPENS_RE = new RegExp(`opens?\\s+${MONTH_RE}\\s+(\\d{1,2})(?:,?\\s*(\\d{4}))?`, 'i');

// Season-transition windows. A closure reopening within OPENS_SOON_DAYS
// reads as "Opens soon" (upcoming) instead of a flat closure; an open
// window whose last legal day falls within CLOSES_SOON_DAYS is
// "closing soon". Both feed the badges and the season-change alerts.
export const OPENS_SOON_DAYS = 45;
export const CLOSES_SOON_DAYS = 30;
const DAY_MS = 86400000;

// Last legal day of the current open period, or null when the species
// is open with no dated close ahead (year-round / no scheduled
// closure). Considers the end of an active open window AND the start of
// the next scheduled closure, whichever comes first.
function nextCloseDate(full, now) {
  const today = dayOf(now);
  const raw = seasonCore(String(full).trim());
  const year = today.getUTCFullYear();
  const ranges = parseRanges(raw, year);
  if (!ranges.length) return null;
  const { closedRanges, openRanges } = splitRanges(raw, ranges);
  // A stated closure has no "last legal day" ahead of it.
  if (STATED_CLOSED_RE.test(String(raw).trim().toLowerCase()) && closedRanges.length === 0) return null;
  const cands = [];
  const activeOpen = openRanges.find(r => today >= r.a && today <= r.b);
  if (activeOpen) cands.push(activeOpen.b);
  for (const r of closedRanges) {
    // Last open day is the day before the closure starts.
    if (r.a > today) cands.push(new Date(r.a.getTime() - DAY_MS));
  }
  if (!cands.length) return null;
  cands.sort((x, y) => x - y);
  return cands[0];
}

/* Near-term season change for badges + season-change alerts:
     { kind: 'opening', date, days }  — closed now, reopens within OPENS_SOON_DAYS
     { kind: 'closing', date, days }  — open now, closes within CLOSES_SOON_DAYS
     null                             — no imminent change
   `date` is ISO; `days` is whole days from `today` (>= 0). */
export function seasonTransition(open, now = new Date(), opts = {}) {
  const today = dayOf(now);
  const opensSoon = opts.opensSoonDays ?? OPENS_SOON_DAYS;
  const closesSoon = opts.closesSoonDays ?? CLOSES_SOON_DAYS;
  const st = seasonState(open, today);
  if (st.status === 'upcoming' && st.opensOn) {
    const d = new Date(st.opensOn);
    const days = Math.ceil((d - today) / DAY_MS);
    if (days >= 0 && days <= opensSoon) return { kind: 'opening', date: st.opensOn, days };
    return null;
  }
  if (st.status === 'open') {
    const d = nextCloseDate(String(open), today);
    if (d) {
      const days = Math.ceil((d - today) / DAY_MS);
      if (days >= 0 && days <= closesSoon) return { kind: 'closing', date: d.toISOString(), days };
    }
    return null;
  }
  return null;
}

function addDay(d) { return new Date(d.getTime() + 86400000); }
function fmtDate(d) {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

// Definitive answer where the data supports one: Open / Closed.
// 'unknown' only when there is genuinely no season on file (then the UI
// shows the best-known info plus the official source to confirm).
export function regStatus(r) {
  if (!r || !r.open) return 'unknown';
  const raw = r.open.trim();
  const o = raw.toLowerCase();
  if (/not federally managed|not managed|see state|follow state/.test(o)) return 'unknown';
  if (/^check current season$/i.test(raw)) return 'unknown';
  // Retention prohibitions are closed for keep/release purposes,
  // regardless of phrasing ("Retention prohibited", "no harvest",
  // "catch and release only").
  if (PROHIBITED_RE.test(o)) return 'closed';
  // A leading "Open"/"Year-round" governs even if a later clause notes a
  // closed window; an entry that *starts* closed is closed.
  if (/^(open|year-round|year round)\b/.test(o)) return 'open';
  if (o.startsWith('closed')) return 'closed';
  if (o.includes('closed')) return 'closed';
  // Unrecognized text is UNKNOWN, not open. This was `return 'open'`
  // — which meant any season phrasing the parser didn't recognize
  // rendered as an open season in a compliance app. Honest beats
  // optimistic.
  return 'unknown';
}

/* Time-ago formatter — "just now", "5m ago", "3h ago", "2d ago",
   or the locale date past 30 days. Shared by the admin dashboard +
   Legal tab (was two byte-identical private copies). */
export function relativeTime(iso) {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - t) / 1000));
  if (diffSec < 45)          return 'just now';
  if (diffSec < 90)          return '1m ago';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60)          return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24)           return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30)          return `${diffDay}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function differs(a, b) {
  if (!a || !b) return false;
  return a.open !== b.open
    || a.minSize !== b.minSize
    || a.maxSize !== b.maxSize
    || a.bagLimit !== b.bagLimit
    || a.vesselLimit !== b.vesselLimit;
}

/* ------------------------------------------------------------------
   Sun + moon position (offline, pure math).
   sunPosition(date, lat, lon)  -> { altitudeDeg, azimuthDeg }
     altitude: -90..+90; azimuth: 0=N, 90=E, 180=S, 270=W
   moonPhase(date)              -> { phase, illumination, name }
     phase 0..1 (0=new); illumination 0..1; name e.g. "Waxing Gibbous"
   ------------------------------------------------------------------ */
const _RAD = Math.PI / 180;
function _daysJ2000(d) { return d.getTime() / 86400000 - 0.5 + 2440588 - 2451545; }
function _sunRaDec(d) {
  const n = _daysJ2000(d);
  const M = (357.5291 + 0.98560028 * n) * _RAD;
  const L = (280.4665 + 0.98564736 * n) * _RAD;
  const C = (1.9148 * Math.sin(M) + 0.0200 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) * _RAD;
  const lambda = L + C, eps = 23.4397 * _RAD;
  return {
    dec: Math.asin(Math.sin(eps) * Math.sin(lambda)),
    ra: Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda)),
  };
}
export function sunPosition(date, lat, lon) {
  const n = _daysJ2000(date);
  const { dec, ra } = _sunRaDec(date);
  const lst = (280.16 + 360.9856235 * n) * _RAD + lon * _RAD;
  const H = lst - ra;
  const phi = lat * _RAD;
  const alt = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
  return { altitudeDeg: alt / _RAD, azimuthDeg: ((az / _RAD + 180) % 360 + 360) % 360 };
}

export function moonPhase(date) {
  // Synodic month from a known new moon (2000-01-06 18:14 UTC).
  const ref = Date.UTC(2000, 0, 6, 18, 14, 0);
  const SYN = 29.530588853;
  const days = (date.getTime() - ref) / 86400000;
  const phase = ((days / SYN) % 1 + 1) % 1;
  const illumination = (1 - Math.cos(2 * Math.PI * phase)) / 2;
  const name = phase < 0.03 ? 'New Moon'
    : phase < 0.22 ? 'Waxing Crescent'
    : phase < 0.28 ? 'First Quarter'
    : phase < 0.47 ? 'Waxing Gibbous'
    : phase < 0.53 ? 'Full Moon'
    : phase < 0.72 ? 'Waning Gibbous'
    : phase < 0.78 ? 'Last Quarter'
    : phase < 0.97 ? 'Waning Crescent'
    : 'New Moon';
  return { phase, illumination, name };
}

/* Normalize a PB's photos into an array (max 3). Honours the legacy
   single `photo` field so old records keep displaying after the upgrade. */
export function pbPhotos(pb) {
  if (!pb) return [];
  if (Array.isArray(pb.photos)) return pb.photos.filter(Boolean).slice(0, 3);
  if (pb.photo) return [pb.photo];
  return [];
}

/* Same idea for a catch log entry. */
export function catchPhotos(c) {
  if (!c) return [];
  if (Array.isArray(c.photos)) return c.photos.filter(Boolean).slice(0, 3);
  if (c.photo) return [c.photo];
  return [];
}

/* Build a maps.apple.com universal link for a pair of coordinates.
   Opens Apple Maps natively on iOS / macOS and maps.apple.com in the
   browser elsewhere. Falls back to null for non-finite inputs. */
export function appleMapsLink(lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  const q = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  return `https://maps.apple.com/?ll=${q}&q=${encodeURIComponent(q)}`;
}

/* ------------------------------------------------------------------
   Share / quick report
   ------------------------------------------------------------------ */

/* Fetch weather for a specific moment in time and location. Branches
   by age so backdated uploads (photo taken last week) get correct
   historical weather instead of today's:

     age < 2h  → open-meteo /v1/forecast?current=…  (weather.source: 'live')
     age >= 2h → open-meteo /v1/archive with start_date=end_date=YYYY-MM-DD,
                 pick hourly index closest to the target time
                 (weather.source: 'archive')
     archive returns empty hourly array (recent-lag 2h–5d gap) →
                 /v1/forecast?past_days=7 + hourly + start/end_date filter
                 (weather.source: 'forecast_past_days')

   AbortController budget: 5s. On failure returns null; catch still
   saves. Future timestamps (broken camera clocks) clamp to now.

   Weather shape: { tempF, windMph, windDir, cloudPct, precipMm,
                    pressureMb, source }. Consumers key on source to
   badge archived rows in the UI. */
export async function fetchWeatherForTime({ lat, lon, when }) {
  if (lat == null || lon == null) return null;
  const now = Date.now();
  let ts = when instanceof Date ? when.getTime() : new Date(when).getTime();
  if (!Number.isFinite(ts)) return null;
  if (ts > now) {
    console.warn('fetchWeatherForTime: future timestamp clamped to now', new Date(ts).toISOString());
    ts = now;
  }
  const ageMs = now - ts;

  const wxUnits = 'temperature_unit=fahrenheit&wind_speed_unit=mph&timezone=auto';
  const hourly  = 'hourly=temperature_2m,wind_speed_10m,wind_direction_10m,cloud_cover,precipitation,pressure_msl';
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 5000);

  const runFetch = async (url) => {
    const r = await fetch(url, { signal: ac.signal });
    if (!r.ok) throw new Error(`open-meteo ${r.status}`);
    return await r.json();
  };
  const closestHourlyIdx = (times, target) => {
    let best = -1, bestDiff = Infinity;
    for (let i = 0; i < times.length; i++) {
      const t = new Date(times[i]).getTime();
      if (!Number.isFinite(t)) continue;
      const diff = Math.abs(t - target);
      if (diff < bestDiff) { bestDiff = diff; best = i; }
    }
    return best;
  };

  try {
    // Live branch: <2h old.
    if (ageMs < 2 * 60 * 60 * 1000) {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,wind_speed_10m,wind_direction_10m,cloud_cover,precipitation,pressure_msl&${wxUnits}`;
      const j = await runFetch(url);
      const c = j.current || {};
      clearTimeout(timer);
      return {
        tempF: c.temperature_2m, windMph: c.wind_speed_10m, windDir: c.wind_direction_10m,
        cloudPct: c.cloud_cover, precipMm: c.precipitation, pressureMb: c.pressure_msl,
        source: 'live',
      };
    }

    // Archive branch: >=2h old.
    const day = new Date(ts).toISOString().slice(0, 10);
    const archiveUrl = `https://archive-api.open-meteo.com/v1/archive?latitude=${lat}&longitude=${lon}&start_date=${day}&end_date=${day}&${hourly}&${wxUnits}`;
    let j = await runFetch(archiveUrl);
    const hoursA = j.hourly?.time || [];
    if (hoursA.length > 0) {
      const idx = closestHourlyIdx(hoursA, ts);
      clearTimeout(timer);
      if (idx < 0) return null;
      const h = j.hourly;
      return {
        tempF:     h.temperature_2m?.[idx] ?? null,
        windMph:   h.wind_speed_10m?.[idx] ?? null,
        windDir:   h.wind_direction_10m?.[idx] ?? null,
        cloudPct:  h.cloud_cover?.[idx] ?? null,
        precipMm:  h.precipitation?.[idx] ?? null,
        pressureMb: h.pressure_msl?.[idx] ?? null,
        source: 'archive',
      };
    }

    // Recent-lag fallback: archive doesn't cover the past ~5 days yet.
    // The forecast endpoint's past_days window fills that gap.
    const fallbackUrl = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&past_days=7&start_date=${day}&end_date=${day}&${hourly}&${wxUnits}`;
    j = await runFetch(fallbackUrl);
    const hoursB = j.hourly?.time || [];
    clearTimeout(timer);
    if (hoursB.length === 0) return null;
    const idx = closestHourlyIdx(hoursB, ts);
    if (idx < 0) return null;
    const h = j.hourly;
    return {
      tempF:     h.temperature_2m?.[idx] ?? null,
      windMph:   h.wind_speed_10m?.[idx] ?? null,
      windDir:   h.wind_direction_10m?.[idx] ?? null,
      cloudPct:  h.cloud_cover?.[idx] ?? null,
      precipMm:  h.precipitation?.[idx] ?? null,
      pressureMb: h.pressure_msl?.[idx] ?? null,
      source: 'forecast_past_days',
    };
  } catch (e) {
    clearTimeout(timer);
    return null;
  }
}

/* Guard: catch strings if a conditions/coordinate line accidentally
   slips into a share payload. This is user privacy — we never share
   catch location, weather, or celestial data. Warns loudly in dev so
   a regression shows up during smoke testing. */
function _assertNoLeak(lines) {
  const bad = lines.find(l => typeof l === 'string' && /\b(lat|lon|°|coord|wind|cloud|pressure|moon|sun)\b/i.test(l));
  if (bad) console.warn('Share leaked conditions — bug:', bad);
}

const _fmtDate = (iso) => {
  if (!iso) return null;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', { dateStyle: 'medium' });
};

/* The public marketing link that rides on every share. Point it at the
   reelintel.ai landing page (not the raw App Store URL): the site routes
   iOS to the App Store, works on any platform the share lands on, and
   most messengers render it as a rich preview card. Single source of
   truth — every share footer + the shareReport safety net use this. */
export const SHARE_URL = 'https://reelintel.ai/?ref=share';   // ?ref: see referral.js
const _SHARE_CTA = `📲 Get ReelIntel → ${SHARE_URL}`;

/* PB report. Format is fixed per Section 6 spec:

     🏆 Personal Best Catch

     {name} landed a {size} {species}

     📍 Waters: {jur.name}
     📅 Date: {formatted}

     Shared with ReelIntel
     Fish smarter. Catch more.

   Size line prefers weight, falls back to length; if neither, the
   size descriptor drops and it reads "landed a {species}". */
export function buildPBReport({ anglerName, species, pb, units }) {
  const name = (anglerName || '').trim() || 'Angler';
  const speciesName = species ? species.commonName : 'a fish';
  const sizeStr = pb?.weight != null ? formatWeight(pb.weight, units)
                : pb?.length != null ? formatSize(pb.length, units)
                : null;
  const jur = jurisdictionById(pb?.jurisdiction);
  const dateStr = _fmtDate(pb?.date || pb?.dateIso);

  const lines = [
    '🏆 Personal Best Catch',
    '',
    sizeStr
      ? `${name} landed a ${sizeStr} ${speciesName}`
      : `${name} landed a ${speciesName}`,
    '',
  ];
  if (jur)      lines.push(`📍 Waters: ${jur.name}`);
  if (dateStr)  lines.push(`📅 Date: ${dateStr}`);
  lines.push('');
  lines.push('Shared with ReelIntel · Fish smarter. Catch more.');
  lines.push(_SHARE_CTA);
  _assertNoLeak(lines);
  return lines.join('\n');
}

/* Regular catch report. Format:

     {name} landed a {species}

     🐟 Size: {size} {unit}
     📍 Waters: {jur.name}
     📅 Date: {formatted}

     Shared with ReelIntel
     Fish smarter. Catch more.

   Size line drops entirely if neither weight nor length is set. */
export function buildCatchReport({ anglerName, species, c, units }) {
  const name = (anglerName || '').trim() || 'Angler';
  const speciesName = species ? species.commonName : 'a fish';
  const sizeStr = c?.weight != null ? formatWeight(c.weight, units)
                : c?.length != null ? formatSize(c.length, units)
                : null;
  const jur = jurisdictionById(c?.jurisdiction);
  const dateStr = _fmtDate(c?.dateIso);

  const lines = [
    `${name} landed a ${speciesName}`,
    '',
  ];
  if (sizeStr) lines.push(`🐟 Size: ${sizeStr}`);
  if (jur)     lines.push(`📍 Waters: ${jur.name}`);
  if (dateStr) lines.push(`📅 Date: ${dateStr}`);
  lines.push('');
  lines.push('Shared with ReelIntel · Fish smarter. Catch more.');
  lines.push(_SHARE_CTA);
  _assertNoLeak(lines);
  return lines.join('\n');
}

/* Species search ranker — extracted so IdentifyScreen and the
   SpeciesPickerModal behave the same when a user types.
   Rank order: startsWith(commonName) > contains(commonName) >
   contains(altNames) > contains(scientific). Returns an array of
   { s, rank, matchedAlt } sorted by rank then alphabetical.
   Empty query returns [] — callers should render their full list
   themselves in that case. */
export function rankSpeciesSearch(query, list) {
  const lower = (query || '').trim().toLowerCase();
  if (!lower) return [];
  const rows = [];
  for (const s of list) {
    const cn  = (s.commonName || '').toLowerCase();
    const sci = (s.scientific || '').toLowerCase();
    const alt = (s.altNames || []).map(a => a.toLowerCase());
    let rank = -1;
    let matchedAlt = null;
    if      (cn.startsWith(lower)) rank = 0;
    else if (cn.includes(lower))   rank = 1;
    else if (alt.some(a => a.includes(lower))) {
      rank = 2;
      matchedAlt = (s.altNames || []).find(a => a.toLowerCase().includes(lower));
    }
    else if (sci.includes(lower))  rank = 3;
    if (rank >= 0) rows.push({ s, rank, matchedAlt });
  }
  return rows.sort((a, b) =>
    a.rank - b.rank || (a.s.commonName || '').localeCompare(b.s.commonName || '')
  );
}

export async function dataUrlToFile(dataUrl, name) {
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    return new File([blob], name, { type: blob.type || 'image/jpeg' });
  } catch {
    return null;
  }
}

/* Share via Web Share API with up to 3 photos attached. Preference
   order: files+text via navigator.share → text-only navigator.share
   → clipboard fallback. Returns 'shared' | 'copied' | 'cancelled' |
   'failed'.

   photoDataUrls: array of resolved data URLs (nulls filtered out
   by the caller). fileName is the stem — index appended per photo. */
export async function shareReport({ title, text, photoDataUrls = [], fileName = 'catch' }) {
  const urls = (Array.isArray(photoDataUrls) ? photoDataUrls : []).filter(Boolean).slice(0, 3);
  // Marketing safety net: every share must carry the app link. The
  // report builders already append it; this covers any caller (species,
  // forecast) whose text doesn't. Kept IN the text — not a separate
  // navigator.share `url` — so it survives image shares and the
  // clipboard fallback alike, and messengers still auto-preview it.
  const shareText = /reelintel\.ai/i.test(text || '')
    ? text
    : `${(text || '').trimEnd()}\n\n${_SHARE_CTA}`;

  // NATIVE (iOS/Android) FIRST — via the Capacitor Share plugin.
  // navigator.share() in WKWebView requires a live user-activation, but
  // the caller does async work (resolving photo data URLs) BEFORE we get
  // here, so by now the gesture has lapsed and iOS aborts the sheet — the
  // "flickers but never opens" bug. The bridge plugin has no such
  // constraint, so it opens reliably. Photos are written to the cache dir
  // and shared as file:// URIs.
  try {
    const { Capacitor } = await import('@capacitor/core');
    if (Capacitor?.isNativePlatform?.()) {
      let files;
      if (urls.length) {
        const { Filesystem, Directory } = await import('@capacitor/filesystem');
        files = [];
        for (let i = 0; i < urls.length; i++) {
          const comma = urls[i].indexOf(',');
          const base64 = comma >= 0 ? urls[i].slice(comma + 1) : urls[i];
          const path = `share/${fileName}-${i + 1}.jpg`;
          try {
            await Filesystem.writeFile({ path, data: base64, directory: Directory.Cache, recursive: true });
            const { uri } = await Filesystem.getUri({ path, directory: Directory.Cache });
            files.push(uri);
          } catch { /* skip a photo that won't write; still share the text */ }
        }
      }
      const { Share } = await import('@capacitor/share');
      await Share.share({
        title,
        text: shareText,
        ...(files && files.length ? { files } : {}),
        dialogTitle: title,
      });
      return 'shared';
    }
  } catch (e) {
    // A user cancel is a normal outcome; anything else falls through to
    // the web navigator.share / clipboard paths below.
    if (e && /cancel|abort/i.test(String(e.message || e))) return 'cancelled';
  }

  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      if (urls.length && navigator.canShare) {
        const files = (await Promise.all(urls.map((u, i) => dataUrlToFile(u, `${fileName}-${i + 1}.jpg`))))
          .filter(Boolean);
        if (files.length && navigator.canShare({ files, text: shareText, title })) {
          await navigator.share({ files, text: shareText, title });
          return 'shared';
        }
      }
      await navigator.share({ text: shareText, title });
      return 'shared';
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
    }
  }
  try {
    await navigator.clipboard.writeText(shareText);
    return 'copied';
  } catch {
    return 'failed';
  }
}

/* weekly-report-generate — builds one edition of the Weekly Waters Report
   and STORES IT AS A DRAFT. It never sends. Sending is weekly-report-send,
   which only runs on an edition an admin has approved in the console.

   That split is the whole design. The payload of this email is fishing
   regulations, and a wrong season mailed to everyone at once is the one
   mistake this product cannot take back. A human looks at the rendered
   email first, every week.

   Deploy:
     supabase functions deploy weekly-report-generate
   Secrets: CRON_SECRET (same one the other cron jobs use).
*/
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
// deno-lint-ignore no-explicit-any
import * as seasonLogic from '../_shared/season-logic.js';
import { forecastModelsParam, mergeModelHourly } from '../../../src/forecast-models.js';

// Each edition's forecast comes from ONE point, and the email has to say
// which — the app names its source on every screen and a weekly email
// that quietly averages a whole state is worse, not better. The points
// are the same places the app's tide stations sit, so a reader who
// checks both sees the same name.
const JURISDICTIONS: Record<string, {
  name: string; agency: string; federal: string;
  lat: number; lon: number; place: string;
}> = {
  al_state:    { name: 'Alabama State Waters',          agency: 'Alabama DCNR', federal: 'fed_gulf',      lat: 30.250, lon: -88.075, place: 'Dauphin Island, AL' },
  ms_state:    { name: 'Mississippi State Waters',      agency: 'MDMR',         federal: 'fed_gulf',      lat: 30.250, lon: -88.900, place: 'Biloxi, MS' },
  la_state:    { name: 'Louisiana State Waters',        agency: 'LDWF',         federal: 'fed_gulf',      lat: 29.263, lon: -89.957, place: 'Grand Isle, LA' },
  tx_state:    { name: 'Texas State Waters',            agency: 'TPWD',         federal: 'fed_gulf',      lat: 29.310, lon: -94.793, place: 'Galveston, TX' },
  fl_state:    { name: 'Florida Gulf State Waters',     agency: 'FWC',          federal: 'fed_gulf',      lat: 27.760, lon: -82.627, place: 'St. Petersburg, FL' },
  fl_atlantic: { name: 'Florida Atlantic State Waters', agency: 'FWC',          federal: 'fed_satlantic', lat: 27.200, lon: -80.100, place: 'Fort Pierce, FL' },
};

// Who may call this from the admin console. The cron uses the shared
// secret instead; both paths are checked below.
const ADMINS = ['robertb1023@me.com', 'annelies@reelintel.ai', 'harper@reelintel.ai'];

const FEDERAL_NAME: Record<string, string> = {
  fed_gulf:      'Federal Gulf',
  fed_satlantic: 'Federal South Atlantic',
};

// A regulation older than this has not been re-checked recently enough to
// mail to a few hundred people. Matches the health API's own threshold.
const STALE_DAYS = 30;
// How far ahead a season change is worth warning about. The email's own
// copy says 'this month' and 'in the next 30 days' — change both together.
const HORIZON_DAYS = 30;
// How many printed regulations a single generate may re-research.
// This is the whole marginal AI cost of the weekly email.
const MAX_REFRESH = 8;
// How far back a season change is still worth mentioning.
const LOOKBACK_DAYS = 14;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, x-cron-secret, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b, null, 2), { status: s, headers: { 'Content-Type': 'application/json', ...cors } });

const esc = (s: string) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const daysBetween = (a: number, b: number) => Math.round((a - b) / 86400000);

/* The edition's label: the Thursday on or before the build. Editions are
   built Sunday 6 PM CT and rebuilt Monday 5:45 AM until Rob approves
   them; approved editions send Monday 6 AM. The Thursday key is only a
   label - the forecast window runs from the day it is built. */
function weekStart(now = new Date()): string {
  const d = new Date(now);
  const back = (d.getUTCDay() - 4 + 7) % 7;   // 4 = Thursday
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

/* ---- fishability, kept in step with src/forecast-extras.js ----------
   These are the same curves the app scores with. If they drift, the
   email says B+ for an hour the app calls C, and the one claim this
   email makes — that it comes from the app in your pocket — breaks. */
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const FISH_STOPS: Array<[number, string]> = [
  [30, '#8f2417'], [55, '#c0392b'], [66, '#e07b2f'], [76, '#d9b038'],
  [84, '#9bb03a'], [92, '#4fa64a'], [98, '#63e08a'],
];
function fishColor(v: number | null): string {
  if (v == null) return '#7d8ca0';
  if (v <= FISH_STOPS[0][0]) return FISH_STOPS[0][1];
  const last = FISH_STOPS[FISH_STOPS.length - 1];
  if (v >= last[0]) return last[1];
  for (let i = 0; i < FISH_STOPS.length - 1; i++) {
    const [v0, c0] = FISH_STOPS[i], [v1, c1] = FISH_STOPS[i + 1];
    if (v >= v0 && v <= v1) {
      const t = (v - v0) / (v1 - v0);
      const h = (c: string) => [1, 3, 5].map(k => parseInt(c.slice(k, k + 2), 16));
      const a = h(c0), b = h(c1);
      return '#' + a.map((n, j) => Math.round(n + (b[j] - n) * t).toString(16).padStart(2, '0')).join('');
    }
  }
  return '#7d8ca0';
}
function grade(s: number | null): string {
  if (s == null) return '—';
  const v = Math.max(0, Math.min(100, s));
  if (v >= 97) return 'A+'; if (v >= 93) return 'A';  if (v >= 90) return 'A-';
  if (v >= 87) return 'B+'; if (v >= 83) return 'B';  if (v >= 80) return 'B-';
  if (v >= 77) return 'C+'; if (v >= 73) return 'C';  if (v >= 70) return 'C-';
  if (v >= 67) return 'D+'; if (v >= 63) return 'D';  if (v >= 60) return 'D-';
  return 'F';
}
function weatherCap(code: number | null | undefined): { cap: number; reason: string } | null {
  if (code == null) return null;
  if ([95, 96, 99].includes(code))         return { cap: 35, reason: 'Thunderstorms' };
  if ([82, 65, 67].includes(code))         return { cap: 62, reason: 'Heavy rain' };
  if ([81, 63, 55, 57].includes(code))     return { cap: 74, reason: 'Rain' };
  return null;
}
function scoreHour(h: { wind?: number|null; gust?: number|null; waveFt?: number|null; periodS?: number|null; weatherCode?: number|null }): number {
  const terms: Array<[number, number]> = [];
  if (h.wind != null) {
    const eff = h.gust != null ? h.wind * 0.65 + h.gust * 0.35 : h.wind;
    terms.push([Math.round(clamp01((28 - eff) / 22) * 100), 0.42]);
  }
  if (h.waveFt != null) {
    let effH = h.waveFt;
    if (h.periodS != null && h.periodS > 0) {
      const steep = h.waveFt / (5.12 * h.periodS * h.periodS);
      effH = h.waveFt * Math.max(0.8, Math.min(1.8, Math.pow(steep / 0.018, 0.4)));
    }
    terms.push([Math.round(clamp01((6 - effH) / 5) * 100), 0.36]);
  }
  if (h.periodS != null) {
    const p = (h.waveFt ?? 0) <= 2.5
      ? Math.round(60 + clamp01((h.periodS - 1) / 5) * 35)
      : Math.round(clamp01((h.periodS - 3) / 5) * 100);
    terms.push([Math.max(0, Math.min(100, p)), 0.22]);
  }
  let s = terms.length
    ? terms.reduce((a, [v, w]) => a + v * w, 0) / terms.reduce((a, [, w]) => a + w, 0)
    : 50;
  const cap = weatherCap(h.weatherCode);
  if (cap) s = Math.min(s, cap.cap);
  return Math.round(Math.max(0, Math.min(100, s)));
}

Deno.serve(async (req: Request) => {
  // Everything below runs inside one catch. An unhandled throw returns a
  // platform 500 that carries no CORS headers, so a browser sees a bare
  // network failure and the operator learns nothing — which is exactly
  // how this went undiagnosed for several rounds.
  try {
    return await handle(req);
  } catch (e) {
    console.error('weekly-report-generate threw', e);
    return json({ error: 'unhandled', detail: String(e?.stack || e).slice(0, 1500) }, 500);
  }
});

async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  const SECRET = Deno.env.get('CRON_SECRET');
  const URL_   = Deno.env.get('SUPABASE_URL');
  const SR     = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!SECRET || !URL_ || !SR) return json({ error: 'server_misconfigured' }, 500);
  // Two callers, two credentials. The cron holds the shared secret. The
  // admin console holds a person's session — and must NOT hold the
  // secret, which would put it in the web bundle for anyone to read.
  const db0 = createClient(URL_, SR, { auth: { persistSession: false } });
  const presented = req.headers.get('x-cron-secret') || '';
  let authed = presented.length === SECRET.length && presented === SECRET;
  if (!authed) {
    const hdr = req.headers.get('Authorization') || '';
    const token = hdr.startsWith('Bearer ') ? hdr.slice(7) : '';
    if (token) {
      const { data: who } = await db0.auth.getUser(token);
      const email = (who?.user?.email || '').toLowerCase();
      authed = ADMINS.includes(email);
    }
  }
  if (!authed) return json({ error: 'unauthorized' }, 401);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* generate with defaults */ }
  const jid = String(body.jurisdiction || 'al_state');
  const force = body.force === true;
  // Regulations the operator has chosen to leave out of THIS edition,
  // as "species_id|jurisdiction_id". A row that cannot be verified has
  // three possible fates and only two of them are acceptable: print it
  // unverified (never), block the edition forever (what happens today
  // when a row is stuck), or leave it out and say so. This is the third.
  const exclude = new Set(
    Array.isArray(body.exclude) ? body.exclude.map((x: unknown) => String(x)) : []);
  const jur = JURISDICTIONS[jid];
  if (!jur) return json({ error: 'unknown_jurisdiction', jurisdiction: jid }, 400);

  const db = db0;
  const week = weekStart();
  // The email's chlorophyll picture: the flat 12-day stack when it exists,
  // else the 8-day picture it replaced (2026-12-08).
  let chlEmailUrl = `${URL_}/storage/v1/object/public/ocean-maps/chl-latest.png`;
  try {
    /* Copied fresh from the composite workflow's output each build, so the
       email does not wait on refresh-ocean-maps (which NOAA can stall past
       its time limit, as on 2026-12-08). */
    const raw = await fetch(`https://raw.githubusercontent.com/robertboot/know-your-catch/ocean-data/chl-composite-email.jpg?t=${Date.now()}`);
    if (raw.ok) {
      const b = new Uint8Array(await raw.arrayBuffer());
      if (b.byteLength > 20_000 && b[0] === 0xff && b[1] === 0xd8) {
        const sdb = createClient(URL_!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
        await sdb.storage.from('ocean-maps').upload('chl-email.jpg', b, { contentType: 'image/jpeg', upsert: true, cacheControl: '3600' });
      }
    }
  } catch { /* use what storage already has */ }
  try {
    const u = `${URL_}/storage/v1/object/public/ocean-maps/chl-email.jpg`;
    const h = await fetch(u, { method: 'HEAD' });
    if (h.ok) chlEmailUrl = `${u}?w=${week}`;
  } catch { /* keep the fallback */ }

  // Already built this week? Regenerating a SENT edition is never right —
  // the mail is out, and a new draft under the same key would suggest it
  // is not. force only re-opens a draft or a blocked one.
  const { data: existing } = await db.from('weekly_emails')
    .select('id, status').eq('jurisdiction_id', jid).eq('week_start', week).maybeSingle();
  if (existing && (existing.status === 'sent' || existing.status === 'approved')) {
    return json({ skipped: 'already_' + existing.status, id: existing.id, week_start: week });
  }
  if (existing && !force) {
    return json({ skipped: 'draft_exists', id: existing.id, status: existing.status, week_start: week });
  }

  // ---- audience ------------------------------------------------------
  // Build nothing for an edition nobody receives. Five of six editions
  // have no subscribers; rendering them weekly to throw them away burns
  // a forecast fetch and an AI call for no one.
  const { data: audience, error: audErr } = await db.rpc('weekly_email_audience', { p_jurisdiction: jid });
  if (audErr) return json({ error: 'audience_failed', detail: audErr.message }, 500);
  const recipients = (audience || []) as Array<{ user_id: string; email: string }>;
  if (recipients.length === 0) {
    return json({ skipped: 'no_subscribers', jurisdiction: jid, week_start: week });
  }

  // ---- regulations + the freshness gate -------------------------------
  const { data: regsInitial, error: regErr } = await db.from('regulations')
    .select('species_id, jurisdiction_id, sector, status, season_text, min_size_in, max_size_in, bag_limit, boat_limit, notes, updated_at, verified_at, last_checked_at')
    .in('jurisdiction_id', [jid, jur.federal]);
  if (regErr) return json({ error: 'regulations_failed', detail: regErr.message }, 500);
  // Reassignable: the pre-send refresh below re-reads these rows, and the
  // gate must judge them as they are after that, not before.
  let regs = regsInitial;

  const now = Date.now();

  // ---- species names ---------------------------------------------------
  const ids = [...new Set((regs || []).map(r => r.species_id))];
  const { data: sp } = await db.from('species').select('id, common_name').in('id', ids);
  const nameOf = new Map((sp || []).map(s => [s.id, s.common_name as string]));

  // ---- what changed ----------------------------------------------------
  // Openings and closings only. Nothing else earns a line.
  //
  // This used to also report any row the updater had TOUCHED in the last
  // week, as a stand-in for "a limit moved". It was a bad stand-in: the
  // updater touches rows on its own rotation, so the section filled with
  // species that have no season at all — jack crevalle, tarpon — whose
  // only news was that a robot had looked at them. A reader learns
  // nothing from that, and every one of those rows still had to clear the
  // freshness gate, so noise could block a real send.
  //
  // Detecting a genuine bag- or size-limit change needs a history of what
  // the limit WAS, which this schema does not keep. Rather than guess at
  // it, the section reports the one kind of change the data can actually
  // prove: a season edge inside the horizon.
  const changes = (regs || []).map(r => {
    const edge = notableEdge(r.season_text, HORIZON_DAYS, LOOKBACK_DAYS, new Date(now));
    if (!edge) return null;
    // A species with no season text, no bag limit and no size limit is not
    // regulated in any way this email can report on. It has no place here
    // even if a date string happens to parse out of a note.
    const regulated = !!r.season_text || r.bag_limit != null
      || r.min_size_in != null || r.max_size_in != null;
    if (!regulated) return null;
    return {
      species_id: r.species_id,
      species: nameOf.get(r.species_id) || r.species_id,
      jurisdiction_id: r.jurisdiction_id,
      is_federal: r.jurisdiction_id !== jid,
      jurisdiction_label: r.jurisdiction_id === jid ? jur.name : FEDERAL_NAME[jur.federal],
      season_text: r.season_text,
      // Who the change applies to. Red snapper closes for federally
      // permitted for-hire boats while the private season runs on; an
      // email that does not say which one is telling most of its readers
      // something untrue.
      sector: r.sector && r.sector !== 'all' ? r.sector : null,
      bag_limit: r.bag_limit,
      min_size_in: r.min_size_in,
      notes: r.notes,
      kind: edge.kind,
      days_away: edge.days,
      // The calendar date of the change, for draft-season-posts.
      on: new Date(coastDay(new Date(now)) + edge.days * 86400000).toISOString().slice(0, 10),
    };
  }).filter(Boolean) as Array<Record<string, unknown>>;

  // Soonest first — a season closing in three days outranks one closing
  // in three weeks, and the reader's attention is finite.
  // Soonest first, and anything still ahead before anything already past.
  const excluded = changes.filter((c: any) => exclude.has(`${c.species_id}|${c.jurisdiction_id}`));
  for (const c of excluded) {
    const i = changes.indexOf(c);
    if (i >= 0) changes.splice(i, 1);
  }

  changes.sort((a: any, b: any) => {
    const ax = a.days_away < 0 ? 1 : 0, bx = b.days_away < 0 ? 1 : 0;
    return ax - bx || Math.abs(a.days_away) - Math.abs(b.days_away);
  });

  // ---- refresh what we are about to print, before judging it ---------
  // The rows this email names may sit anywhere in the updater's ~90-day
  // rotation, so waiting for the cron to reach them is not a plan. Ask
  // the updater for exactly these pairs first. Bounded on purpose: at
  // most MAX_REFRESH pairs, once a week, which is the entire AI cost this
  // feature adds. Anything still unverified after this blocks the send,
  // which is the correct outcome — it is better to mail nothing than to
  // announce a season change from data nobody has confirmed.
  const printedPairs = changes.map((c: any) => ({
    species_id: c.species_id as string, jurisdiction_id: c.jurisdiction_id as string,
  }));
  const needsRefresh = printedPairs.filter(pp => {
    const r = (regs || []).find(x => x.species_id === pp.species_id && x.jurisdiction_id === pp.jurisdiction_id);
    if (!r) return false;
    if (r.status === 'draft' || r.status === 'disputed') return true;
    const checked = r.verified_at || r.last_checked_at || r.updated_at;
    const age = checked ? daysBetween(now, Date.parse(checked)) : null;
    return age == null || age > STALE_DAYS;
  }).slice(0, MAX_REFRESH);

  // Kick the re-check off and DO NOT wait for it. One pair takes the
  // researcher longer than any budget a browser will sit through — the
  // 25-second cap timed out on a single row — so waiting bought nothing
  // but a slow failure. The request is handed to waitUntil so the
  // runtime keeps it alive after this response returns, and the operator
  // regenerates in a minute to pick up the result.
  let refreshStarted = 0;
  if (needsRefresh.length && !body.skip_refresh) {
    const job = fetch(`${URL_}/functions/v1/auto-update-regulations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${SR}`,
        'x-cron-secret': SECRET,
      },
      body: JSON.stringify({ pairs: needsRefresh }),
    }).catch((e) => { console.error('background re-check failed', e); });

    // Supabase's runtime cancels in-flight work when the handler returns
    // unless it is registered. Without this the research request dies
    // mid-flight and the next generate finds the rows exactly as stale.
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(job);
    refreshStarted = needsRefresh.length;
  }

  // ---- the freshness gate, scoped to what the email actually prints ----
  // Vetting every row for these waters blocks every edition forever: the
  // auto-updater cycles the whole grid in about 90 days by design, so a
  // 30-day rule over ~215 rows can never come back clean. What matters is
  // the handful of regulations this email puts in front of people — if we
  // are going to print it, it has to be fresh.
  /* Automatic mode — the scheduled pass, with nobody watching.
     A block is the right answer when a human is about to look at it: it
     says "do not print this change, it is not confirmed". It is the
     wrong answer on a Sunday evening or Monday morning with no operator, because the
     block does not just withhold the unconfirmed line, it withholds the
     whole email - forecast, satellite maps and all - from everyone, and
     it stays that way until somebody notices. Four waters sat blocked
     for days this way.

     So on the scheduled pass the unconfirmed CHANGE is dropped and the
     rest of the email goes out, with the line it already prints saying
     what was left out. The record is still kept in block_reasons, so
     admin shows exactly what needs verifying - it is a to-do list
     instead of a dead newsletter. An operator pressing Generate by hand
     still gets the block, because then there IS somebody to act on it. */
  const autoMode = body.auto === true;

  const printed = new Set(changes.map(c => `${c.species_id}|${c.jurisdiction_id}`));
  const blockers: Array<Record<string, unknown>> = [];
  let staleCoverage = 0;
  for (const r of regs || []) {
    const checked = r.verified_at || r.last_checked_at || r.updated_at;
    const age = checked ? daysBetween(now, Date.parse(checked)) : null;
    const old = age == null || age > STALE_DAYS;
    const unsure = r.status === 'draft' || r.status === 'disputed';
    if (old || unsure) staleCoverage++;
    if (!printed.has(`${r.species_id}|${r.jurisdiction_id}`)) continue;
    if (unsure) {
      blockers.push({ species_id: r.species_id, jurisdiction_id: r.jurisdiction_id, reason: r.status });
    } else if (old) {
      blockers.push({ species_id: r.species_id, jurisdiction_id: r.jurisdiction_id, reason: 'stale', days: age });
    }
  }

  /* Auto mode: move every blocker out of the printed changes and into
     the excluded list, which the email already discloses. */
  const autoDropped: Array<Record<string, unknown>> = [];
  if (autoMode && blockers.length) {
    for (const b of blockers) {
      const i = changes.findIndex((c: any) =>
        c.species_id === b.species_id && c.jurisdiction_id === b.jurisdiction_id);
      if (i >= 0) autoDropped.push(...changes.splice(i, 1));
    }
  }

  /* Does each line agree with what the app shows today?
     This email reads seasons with its own code (seasonEdges); the app
     and the public pages read them with another (seasonState). The week
     of 2026-11-30 they disagreed three times - Texas flounder "closes in
     14 days" while already closed was one - and a person caught it. From
     2026-12-07 nobody reads these before they send, so the comparison is
     made here: a line that says a season is about to close must be about
     a season the app calls open, and so on. The app's answer comes from
     the app's own season reader, run here on these same rows.

     A line that disagrees is NOT printed. On
     the automatic pass the line moves to the "left out" list the email
     already prints; by hand it blocks, because then somebody is there. */
  const appSays = appSeasonStates(regs || []);
  const disagreed: Array<Record<string, unknown>> = [];
  if (appSays) {
    for (const c of [...changes] as any[]) {
      const want = c.days_away === 0 ? null
        : c.kind === 'closes' ? (c.days_away > 0 ? 'open' : 'closed')
        : (c.days_away > 0 ? 'closed' : 'open');
      const got = appSays.get(`${c.species_id}|${c.jurisdiction_id}|${c.sector || 'all'}`);
      if (!want || !got || got === 'unknown' || got === want) continue;
      blockers.push({ species_id: c.species_id, jurisdiction_id: c.jurisdiction_id,
        reason: 'app_disagrees', email_says: `${c.kind} in ${c.days_away} d`, app_says: got });
      if (autoMode) {
        const i = changes.indexOf(c);
        if (i >= 0) disagreed.push(...changes.splice(i, 1));
      }
    }
    autoDropped.push(...disagreed);
  }

  // ---- forecast --------------------------------------------------------
  const days = await weekForecast(jur.lat, jur.lon);

  // One sentence over the week's real numbers. Written from the data
  // rather than by a model: it is a statement of fact about wind and
  // seas, it costs nothing, and it cannot invent a day that is not there.
  const goodDays = days.filter(d => d.score >= 80);
  const badDays  = days.filter(d => d.score < 63);
  const bestDay  = days.reduce((a, b) => (b.score > (a?.score ?? -1) ? b : a), days[0]);
  let summary = '';
  if (bestDay) {
    const names = goodDays.slice(0, 2).map(d => d.dayLabel.split(',')[0]);
    summary = names.length >= 2
      ? `${names[0]} and ${names[1]} are the standout weather windows`
      : `${bestDay.dayLabel.split(',')[0]} is the standout weather window`;
    if (badDays.length >= 2) {
      const firstBad = badDays[0].dayLabel.split(',')[0];
      summary += `; it turns choppier from ${firstBad}.`;
    } else {
      summary += `, with ${bestDay.windKt != null ? bestDay.windDir + ' ' + bestDay.windKt + ' kt' : 'light wind'}`
        + `${bestDay.waveFt != null ? ' and ' + bestDay.waveFt + ' ft seas' : ''}.`;
    }
  }

  // Human date range for the masthead — "Week of 2026-09-10" is a
  // database value, not something anyone says.
  //
  // Measured from the day this was GENERATED, not from week_start.
  // week_start snaps back to the most recent Thursday because it is the
  // dedupe key — one edition per waters per week — and on the scheduled
  // Thursday run the two are the same day. Regenerated on a Tuesday they
  // are not: the masthead read "October 1-7" above a forecast whose best
  // window was Monday the 12th, which is a newsletter arguing with
  // itself. The range has to describe the forecast the email actually
  // contains.
  const genDay = new Date(now);
  const ws = new Date(Date.UTC(genDay.getUTCFullYear(), genDay.getUTCMonth(), genDay.getUTCDate(), 12));
  const we = new Date(ws.getTime() + 6 * 86400000);
  const MONTHS_LONG = ['January','February','March','April','May','June',
    'July','August','September','October','November','December'];
  const md = (d: Date) => `${MONTHS_LONG[d.getUTCMonth()]} ${d.getUTCDate()}`;
  const dateRange = ws.getUTCMonth() === we.getUTCMonth()
    ? `${md(ws)}\u2013${we.getUTCDate()}, ${we.getUTCFullYear()}`
    : `${md(ws)} \u2013 ${md(we)}, ${we.getUTCFullYear()}`;

  const payload = {
    jurisdiction_id: jid, federal_id: jur.federal, week_start: week,
    jurisdiction_name: jur.name, federal_name: FEDERAL_NAME[jur.federal], agency: jur.agency,
    place: jur.place, lat: jur.lat, lon: jur.lon,
    fetched_at: new Date().toISOString(),
    days, changes, blockers, recipient_count: recipients.length,
    summary, date_range: dateRange, spotlight: await weekSpotlight(db, week), desktop_ad: DESKTOP_AD,
    app_check: appSays ? { compared: true, left_out: disagreed.length } : { compared: false },
    excluded: [...excluded, ...autoDropped].map((c: any) => ({ species: c.species, species_id: c.species_id,
      jurisdiction_id: c.jurisdiction_id, jurisdiction_label: c.jurisdiction_label })),
    // Not a blocker — the updater's own backlog, surfaced so it is
    // visible in admin rather than invisible until it matters.
    stale_coverage: staleCoverage, total_rows: (regs || []).length,
    refresh_started: refreshStarted,
    satellite: {
      // The 12-day VIIRS stack, flattened for email (chl_composite.py ->
      // refresh-ocean-maps). ?w= makes each week a new address so mail
      // clients do not show last week's cached picture.
      chl: chlEmailUrl,
      sst: `${URL_}/storage/v1/object/public/ocean-maps/sst-latest.png`,
    },
  };

  const best = days.reduce((a, b) => (b.score > (a?.score ?? -1) ? b : a), days[0]);
  const held = autoMode ? 0 : blockers.length;
  const subject = held
    ? `[BLOCKED] ${jur.name} — week of ${week}`
    : `${jur.name}: ${best ? grade(best.score) + ' on ' + best.dayLabel : 'your week ahead'}`;

  const html = renderHtml(payload, best);
  const text = renderText(payload, best);

  const row = {
    jurisdiction_id: jid, federal_id: jur.federal, week_start: week,
    status: held ? 'blocked' : 'draft',
    subject, html, text_body: text, payload,
    block_reasons: blockers, recipient_count: recipients.length,
    generated_at: new Date().toISOString(),
    approved_by: null, approved_at: null, sent_at: null, send_error: null,
  };
  const { data: saved, error: saveErr } = await db.from('weekly_emails')
    .upsert(row, { onConflict: 'jurisdiction_id,week_start' })
    .select('id, status').single();
  if (saveErr) return json({ error: 'save_failed', detail: saveErr.message }, 500);

  /* Nothing auto-approves. Rob approves every edition in admin > Weekly
     ("Not without me approving it", 2026-12-05). The auto_approve flag
     the Monday scheduler once sent is ignored. */
  const autoApproved = false;

  return json({
    ok: true, id: saved.id, status: autoApproved ? 'approved' : saved.status, week_start: week,
    auto_approved: autoApproved, has_spotlight: !!payload.spotlight,
    recipients: recipients.length, changes: changes.length, blocked: blockers.length,
    refresh_started: refreshStarted, excluded: excluded.length + autoDropped.length,
    auto_dropped: autoDropped.length,
  });
}

/* Season text is free-form prose written by the auto-updater from an
   agency page, and it is the only place an opening or closing lives.
   Real examples from the live table:

     "September 1 - October 1, 2026 (Alabama state waters open concurrently…)"
     "Open August 1 – December 31, 2026 (or until the federal quota is met); closed annually in January/February"
     "March 1 - May 31, 2026 and August 1 - December 31, 2026 (subject to early closure…)"
     "September 1 - October 14, 2026 (currently closed as of Aug 3, 2026; reopens Sept 1, 2026)"

   Two things this has to get right, and an earlier version got both
   wrong — it looked for a keyword immediately before a date, so it saw
   the open date and never the close, and it read the parentheses.

   1. A season is a RANGE. The closing date sits after a dash with no
      keyword in front of it. Parse the range, not the keyword.
   2. Parentheses are commentary and are full of dates that are not the
      season — a restatement of the end date, or a narration of what the
      status was last month. They are dropped before anything is read. */
const MONTH_RE = '(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*';
const MONTHS = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const monthIndex = (w: string) => MONTHS.indexOf(w.toLowerCase().slice(0, 3));

type Edge = { kind: 'opens' | 'closes'; at: number };

function seasonEdges(seasonText: string | null, now: Date): Edge[] {
  if (!seasonText) return [];
  const body = String(seasonText).replace(/\([^)]*\)/g, ' ');
  const range = new RegExp(
    `(${MONTH_RE})\\s+(\\d{1,2})(?:\\s*,\\s*(\\d{4}))?` +
    `\\s*(?:-|–|—|to|through|thru)\\s*` +
    `(?:(${MONTH_RE})\\s+)?(\\d{1,2})(?:\\s*,\\s*(\\d{4}))?`, 'ig');
  const yearNow = now.getUTCFullYear();
  const out: Edge[] = [];
  let m: RegExpExecArray | null;
  while ((m = range.exec(body)) !== null) {
    const m1 = monthIndex(m[1]);
    const d1 = parseInt(m[2], 10);
    const y1 = m[3] ? parseInt(m[3], 10) : yearNow;
    const m2 = m[4] ? monthIndex(m[4]) : m1;
    const d2 = parseInt(m[5], 10);
    const y2 = m[6] ? parseInt(m[6], 10) : (m2 < m1 ? y1 + 1 : y1);
    if (m1 < 0 || m2 < 0) continue;
    // Open season or closure? Judge from this clause only — "Open Aug 1 –
    // Dec 31; closed annually in January" must not read the later word.
    const clause = body.slice(0, m.index).split(/[;.]/).pop()!.toLowerCase();
    /* "Closed — ran Jun 1 – Oct 26" is a season that RAN between those
       dates and has since ended. Reading the word "closed" as if the
       range itself were the closure window flipped the edges and the
       email announced that red snapper OPENED YESTERDAY, on the day the
       for-hire season shut. A past-tense marker says the range is the
       open window whatever state the sentence opens with. */
    /* Whichever word sits NEAREST the dates decides. "Closed — ran Jun 1
       – Oct 26" ends on "ran", so the range is the open window. "Open
       year-round except closed November 1 - December 14" ends on
       "closed", so it is a closure - and reading it by "open" alone had
       the Texas issue announce that flounder "closes in 14 days" in the
       middle of its closure. */
    const lastOf = (re: RegExp) => { let i = -1; for (const m of clause.matchAll(re)) i = m.index ?? i; return i; };
    const closAt = lastOf(/clos/g);
    const ranAt = lastOf(/\b(?:ran|was open|reopened|open)\b/g);
    const isClosure = closAt >= 0 && closAt > ranAt;
    const start = Date.UTC(y1, m1, d1), end = Date.UTC(y2, m2, d2);
    // A closure's second date is its LAST CLOSED day; the fish opens the
    // day after. Using the date itself had the email say flounder "opened
    // yesterday" on Dec 1, the morning it actually reopened.
    if (isClosure) out.push({ kind: 'closes', at: start }, { kind: 'opens', at: end + 86400000 });
    // An open window's second date is its LAST OPEN day; the fish closes
    // the day after. Using the date itself had the same Jan 1 triggerfish
    // closure read "closes Dec 31" for Alabama and "closes Jan 1" for
    // federal waters in one email (Rob, 2026-12-22).
    else           out.push({ kind: 'opens', at: start }, { kind: 'closes', at: end + 86400000 });
  }
  return out;
}

/* The edge worth printing. A date still ahead always beats one already
   past: an angler needs to know the gag season shuts in seventeen days
   more than that it opened a fortnight ago. Recent edges are kept as a
   fallback so a season that just opened is still news to someone who has
   not been out since. */
/** UTC-midnight of the calendar date it is on the Gulf coast right now. */
function coastDay(now: Date): number {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now).reduce((m: Record<string, string>, x) => (m[x.type] = x.value, m), {});
  return Date.UTC(+p.year, +p.month - 1, +p.day);
}

/** "opens Tue, Dec 1", "closed Mon, Nov 16" - one wording for the HTML and
    the plain text.

    A date, not "tomorrow" or "in 3 days". An issue is generated one day
    and approved and sent on another, and a relative phrase is right only
    on the day it was written: generated Monday evening, "opens tomorrow"
    reaches inboxes on Tuesday morning saying the wrong day. `base` is the
    coast's calendar day at generation and `d` the whole days from it. */
function edgePhrase(kind: string, d: number, base: number): string {
  const closing = kind === 'closes';
  const when = new Date(base + d * 86400000).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  return `${d < 0 ? (closing ? 'closed' : 'opened') : (closing ? 'closes' : 'opens')} ${when}`;
}

function notableEdge(seasonText: string | null, horizonDays: number, lookbackDays: number, now: Date):
    { kind: 'opens' | 'closes'; days: number } | null {
  let future: { kind: 'opens' | 'closes'; days: number } | null = null;
  let past:   { kind: 'opens' | 'closes'; days: number } | null = null;
  // Whole days between calendar dates on the coast, not between a date
  // and whatever hour this happens to run at in UTC. Generated at 8 pm
  // Central, the old arithmetic was already counting from tomorrow.
  const today = coastDay(now);
  for (const e of seasonEdges(seasonText, now)) {
    const days = Math.round((e.at - today) / 86400000);
    if (days >= 0 && days <= horizonDays) {
      if (!future || days < future.days) future = { kind: e.kind, days };
    } else if (days < 0 && days >= -lookbackDays) {
      if (!past || days > past.days) past = { kind: e.kind, days };
    }
  }
  return future ?? past;
}

/* Who a season belongs to, said so it cannot be read as who is allowed
   to fish. "Federally permitted for-hire boats only" was read as "only
   those boats may fish" — the opposite of the truth, which is that they
   are the ones who have stopped. Naming the OTHER sector in the same
   breath removes the ambiguity entirely. */
const SECTOR_LINE: Record<string, string> = {
  private: 'Applies to private boats and state-licensed charters. '
         + 'Federally permitted for-hire boats fish a separate season.',
  state_charter: 'Applies to state-licensed charter boats. '
               + 'Federally permitted for-hire boats fish a separate season.',
  for_hire_federal: 'Applies to federally permitted for-hire boats. '
                  + 'Private boats and state-licensed charters fish a separate season.',
};

const WD = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const MO = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fmtDayLabel = (d: Date) =>
  `${WD[d.getUTCDay()]}, ${MO[d.getUTCMonth()]} ${d.getUTCDate()}`;

type Day = { date: string; dayLabel: string; score: number; grade: string; color: string;
             windKt: number | null; windDir: string; waveFt: number | null; periodS: number | null };

async function weekForecast(lat: number, lon: number): Promise<Day[]> {
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}`
    + `&hourly=wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code`
    + `&forecast_days=8&wind_speed_unit=kn&timezone=auto`
    // RRFS 3 km for the first ~84 hours, best_match for the rest of the week.
    + forecastModelsParam(lat, lon);
  const marineUrl = `https://marine-api.open-meteo.com/v1/marine?latitude=${lat}&longitude=${lon}`
    + `&hourly=wave_height,wave_period&forecast_days=8&timezone=auto`;
  const [r, mr] = await Promise.all([fetch(url), fetch(marineUrl).catch(() => null)]);
  if (!r.ok) return [];
  const j = mergeModelHourly(await r.json());
  let mh: Record<string, number[]> | null = null;
  try { const mj = mr && mr.ok ? await mr.json() : null; mh = mj?.hourly ?? null; } catch { /* marine is optional */ }

  const H = j.hourly || {};
  const byDay = new Map<string, { s: number[]; wind: number[]; dir: number[]; wave: number[]; per: number[] }>();
  (H.time || []).forEach((iso: string, i: number) => {
    const hour = Number(iso.slice(11, 13));
    if (hour < 5 || hour > 19) return;            // daylight hours only
    const date = iso.slice(0, 10);
    if (!byDay.has(date)) byDay.set(date, { s: [], wind: [], dir: [], wave: [], per: [] });
    const b = byDay.get(date)!;
    const waveFt = mh?.wave_height?.[i] != null ? mh.wave_height[i] * 3.28084 : null;
    const periodS = mh?.wave_period?.[i] ?? null;
    b.s.push(scoreHour({
      wind: H.wind_speed_10m?.[i], gust: H.wind_gusts_10m?.[i],
      waveFt, periodS, weatherCode: H.weather_code?.[i],
    }));
    if (H.wind_speed_10m?.[i] != null) b.wind.push(H.wind_speed_10m[i]);
    if (H.wind_direction_10m?.[i] != null) b.dir.push(H.wind_direction_10m[i]);
    if (waveFt != null) b.wave.push(waveFt);
    if (periodS != null) b.per.push(periodS);
  });
  const avg = (a: number[]) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const dirName = (d: number | null) => d == null ? ''
    : ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'][Math.round(d / 22.5) % 16];

  return [...byDay.entries()].slice(0, 7).map(([date, b]) => {
    // A day is judged by its mean and pulled down by its worst hour —
    // the same 0.6/0.4 reduction the 10-day grid uses, so a blown-out
    // afternoon cannot average away into a good-looking day.
    const mean = avg(b.s) ?? 50;
    const worst = b.s.length ? Math.min(...b.s) : mean;
    const score = Math.round(mean * 0.6 + worst * 0.4);
    const d = new Date(date + 'T12:00:00Z');
    return {
      date, dayLabel: fmtDayLabel(d),
      score, grade: grade(score), color: fishColor(score),
      windKt: avg(b.wind) != null ? Math.round(avg(b.wind)!) : null,
      windDir: dirName(avg(b.dir)),
      waveFt: avg(b.wave) != null ? Number(avg(b.wave)!.toFixed(1)) : null,
      periodS: avg(b.per) != null ? Number(avg(b.per)!.toFixed(1)) : null,
    };
  });
}

/* Email HTML, not app HTML. Tables and inline styles only — Outlook has
   no flex, Gmail strips <style>, and a design that relies on either
   arrives as a column of unstyled text.

   Images are absolute URLs on reelintel.ai, not attachments and not
   inline SVG: an email client will not render an <svg>, and a data: URI
   is stripped by Gmail. Anything that must be seen has to be a PNG or
   JPEG the client can fetch. That is also why every section still reads
   correctly with images turned off — a third of recipients will never
   load them. */
const SITE = 'https://www.reelintel.ai';

/* The PB ask is a pre-written email rather than a form. There is no
   submission page yet, so a button pointing at one was a dead end —
   and a mail client is where the photo already lives. The body
   carries the consent as a line the angler KEEPS or DELETES, which
   is a choice they make rather than one made for them by having
   pressed a button, and it says plainly that the shirt does not
   depend on it. */
/* What the app says each season is doing today: "species|waters|sector"
   -> 'open' | 'closed'. Worked out here, now, by the app's own season
   reader (the generated _shared/season-logic.js) from the rows about to
   be printed. It first read a snapshot file that a GitHub timer rebuilt;
   on 2026-12-01 that timer did not run, and a stale answer here would
   have dropped true lines from Monday's email. */
function appSeasonStates(regs: any[]): Map<string, string> | null {
  try {
    const verified = (regs || []).filter((r) => r.status === 'verified');
    const { rows } = (seasonLogic as any).statusRows(verified, (seasonLogic as any).coastNow());
    const out = new Map<string, string>();
    for (const x of rows) {
      // 'upcoming' is the app's word for closed with an opening date set.
      out.set(`${x.s}|${x.j}|${x.sector || 'all'}`, x.status === 'upcoming' ? 'closed' : String(x.status || 'unknown'));
    }
    return out;
  } catch { return null; }
}

/* The featured catch, from the newsletter_spotlight table.
   It used to be the constant below, changed by hand and deployed every
   week. Now Rob drops a photo in a folder on his Mac and Robbie files it
   here (spotlight-upload). The newest photo not already used in an
   EARLIER week is this week's; it is stamped with the week so all six
   waters carry the same one and next week does not repeat it. No photo
   means no spotlight block, and the email goes out without it - a late
   photo must never hold the newsletter. */
async function weekSpotlight(db: any, week: string):
    Promise<{ image: string; alt: string; headline: string; body: string; label?: string; cta_text?: string; cta_href?: string } | null> {
  try {
    const { data } = await db.from('newsletter_spotlight')
      .select('id, image_url, alt, headline, body, used_week, label, cta_text, cta_href')
      .or(`used_week.is.null,used_week.eq.${week}`)
      .order('created_at', { ascending: false }).limit(1);
    const row = data?.[0];
    if (!row) return null;
    if (!row.used_week) await db.from('newsletter_spotlight').update({ used_week: week }).eq('id', row.id);
    return { image: row.image_url, alt: row.alt, headline: row.headline, body: row.body || '',
             label: row.label || undefined, cta_text: row.cta_text || undefined, cta_href: row.cta_href || undefined };
  } catch { return null; }
}

/* This week's featured personal best. One block to change each week:
   swap the image in public/brand, the three lines here, and the
   spotlight is done. Set to null and the section falls back to the ask
   alone, which is the right state when nobody has submitted.

   Featured with the angler's permission — the submission email asks for
   it explicitly, and a catch goes in here only if that line was kept. */
const PB_SPOTLIGHT: { image: string; alt: string; headline: string; body: string } | null = {
  // A new file name every issue, never a reused one: mail clients cache
  // images by address, and the last PB went out as pb-spotlight.jpg.
  image: 'pb-spotlight-2026-11-30.jpg',
  alt: 'Harper on the dock holding a 59-inch wahoo, a new personal best',
  headline: 'Harper\u2019s 59-inch wahoo \u2014 a new PB',
  body: '59 inches, caught trolling a DTX Minnow 220 in Alabama waters on November 23. '
      + 'Congratulations Harper, and thank you for sending it in.',
};

/* The browser version, in the slot the spotlight usually holds.
   One image and one link, because a newsletter ad that needs three
   paragraphs is an article. The alt text carries the whole offer: a
   third of recipients never load images, and for them this block is the
   alt line and the link under it, which is why both say the same thing
   the artwork says. Set to null to give the slot back to a PB. */
const DESKTOP_AD: { image: string; alt: string; line: string; cta: string; href: string } | null = {
  image: 'newsletter-desktop-ad.jpg',
  alt: 'Plan your next trip on a bigger screen \u2014 ReelIntel in your browser, '
     + 'with satellite maps, marine forecasts and your past catches. Free account, no app download.',
  line: 'The planning tools you know, on a full-size screen: satellite maps, marine '
      + 'forecasts and your own catches on one map. Free, and nothing to download.',
  cta: 'Start planning free',
  href: 'https://www.reelintel.ai/app?signup&next=plan&ref=newsletter',
};

const PB_MAILTO = "mailto:harper@reelintel.ai?subject=My%20personal%20best&body=Hi%20Harper%2C%0A%0AHere%27s%20my%20personal%20best%20%E2%80%94%20photo%20attached.%0A%0ASpecies%3A%0ALength%20/%20weight%3A%0AGeneral%20area%20%28no%20exact%20numbers%20needed%29%3A%0ADate%20caught%3A%0A%0AShirt%20size%3A%0AMailing%20address%3A%0A%0A%0A---%20Permission%20---%0AKeep%20the%20line%20below%20if%20you%27re%20happy%20for%20us%20to%20run%20this%20catch%20in%20the%0Aweekly%20newsletter.%20Delete%20it%20if%20you%27d%20rather%20we%20didn%27t%20%E2%80%94%20either%20way%20the%0Ashirt%20is%20yours.%0A%0AI%20give%20ReelIntel%20permission%20to%20feature%20this%20catch%2C%20my%20first%20name%20and%20this%0Aphoto%20in%20the%20ReelIntel%20weekly%20email.%20My%20exact%20location%20will%20not%20be%20shared.%0A%0AThanks%2C%0A";

const fmtCoord = (lat: number, lon: number) =>
  `${Math.abs(lat).toFixed(2)}\u00B0${lat >= 0 ? 'N' : 'S'}, ${Math.abs(lon).toFixed(2)}\u00B0${lon >= 0 ? 'E' : 'W'}`;

const fmtWhen = (iso: string) => {
  // Formatted by hand in UTC rather than with a named time zone: the edge
  // runtime does not reliably carry zone data, and an unsupported zone
  // throws rather than falling back.
  try {
    const d = new Date(iso);
    const M = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][d.getUTCMonth()];
    const hh = String(d.getUTCHours()).padStart(2, '0');
    const mm = String(d.getUTCMinutes()).padStart(2, '0');
    return `${M} ${d.getUTCDate()}, ${hh}:${mm} UTC`;
  } catch { return iso; }
};

function renderHtml(p: any, best: Day | undefined): string {
  // The approved palette, not the app's: #081321 outer, #061F33 content,
  // #0C2D43 cards, #18C5DF accent.
  const OUT = '#081321', BG = '#061F33', CARD = '#0C2D43',
        EDGE = 'rgba(24,197,223,0.18)', INK = '#FFFFFF', SOFT = '#B8C8D8',
        CYAN = '#18C5DF', GOOD = '#54C96B', BAD = '#D65245', GOLD = '#FFC343';
  const F = 'Arial, Helvetica, sans-serif';
  const wrap = (inner: string) => `<tr><td style="padding:0 32px;">${inner}</td></tr>`;
  const sec = (s: string) =>
    `<div style="font-family:${F};font-size:14px;font-weight:bold;letter-spacing:2px;color:${CYAN};text-transform:uppercase;padding-bottom:12px;">${esc(s)}</div>`;

  const dayRows = (p.days as Day[]).map(d => {
    const good = d.score >= 80;
    return `
    <tr>
      <td style="padding:8px 10px 8px 0;font-family:${F};font-size:14px;color:${good ? INK : SOFT};font-weight:${good ? 'bold' : 'normal'};white-space:nowrap;">${esc(d.dayLabel)}</td>
      <td style="padding:8px 10px 8px 0;" width="58">
        <div style="background:${d.color};color:#06212f;font-family:${F};font-size:14px;font-weight:bold;text-align:center;border-radius:6px;padding:5px 0;">${esc(d.grade)}</div>
      </td>
      <td style="padding:8px 10px 8px 0;font-family:${F};font-size:14px;color:${SOFT};white-space:nowrap;">${d.windKt != null ? esc(d.windDir + ' ' + d.windKt + ' kt') : '—'}</td>
      <td style="padding:8px 0;font-family:${F};font-size:14px;color:${SOFT};white-space:nowrap;">${d.waveFt != null ? esc(d.waveFt + ' ft') : '—'}${d.periodS != null ? esc(' / ' + d.periodS + ' sec') : ''}</td>
    </tr>`;
  }).join('');

  const changeCards = (p.changes as any[]).length ? (p.changes as any[]).map(c => {
    const closing = c.kind === 'closes';
    const tone = closing ? BAD : GOOD;
    const d = Number(c.days_away);
    const head = edgePhrase(c.kind, d, coastDay(new Date(p.fetched_at || Date.now()))).toUpperCase();
    return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CARD};border:1px solid ${EDGE};border-radius:12px;margin-bottom:12px;">
      <tr><td style="padding:9px 15px;border-bottom:1px solid ${EDGE};font-family:${F};font-size:12px;font-weight:bold;letter-spacing:1.2px;color:${tone};">
        ${esc(String(c.jurisdiction_label).toUpperCase())} &middot; ${esc(head)}
      </td></tr>
      <tr><td style="padding:14px 15px;font-family:${F};">
        <div style="font-size:18px;font-weight:bold;color:${INK};">${esc(c.species)}</div>
        <div style="font-size:14px;color:${SOFT};line-height:1.55;padding-top:5px;">${esc(c.season_text || '')}</div>
        ${c.sector ? `<div style="font-size:13px;font-weight:bold;color:${GOLD};padding-top:5px;">${
          esc(SECTOR_LINE[c.sector] || c.sector)
        }</div>` : ''}
      </td></tr>
    </table>`;
  }).join('') : `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CARD};border:1px solid ${EDGE};border-radius:12px;">
      <tr><td style="padding:20px;font-family:${F};">
        <div style="font-size:17px;font-weight:bold;color:${INK};">No upcoming season changes identified</div>
        <div style="font-size:14px;color:${SOFT};line-height:1.55;padding-top:6px;">Nothing opens or closes in ${esc(p.jurisdiction_name)} or ${esc(p.federal_name)} in the next 30 days, as of ${esc(p.date_range || p.week_start)}.</div>
      </td></tr>
    </table>`;

  return `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${esc(p.jurisdiction_name)}</title></head>
<body style="margin:0;padding:0;background:${OUT};">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${OUT};">
<tr><td align="center" style="padding:0;">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="width:640px;max-width:640px;background:${BG};">

  <!-- masthead: Rob's "Monday morning - your offshore brief" picture
       (2026-12-02), the same one that heads the sign-up page, so the
       email looks like the thing people signed up for. The picture has
       no ReelIntel name in it, so the logo sits above it; the alt text
       carries both for anyone with images off. A new file name, because
       mail clients keep images by address. -->
  <tr><td align="center" style="padding:18px 0 14px;background:${OUT};">
    <img src="${SITE}/brand/icon-horz.png" height="34" alt="ReelIntel" style="display:inline-block;height:34px;width:auto;border:0;">
  </td></tr>
  <tr><td style="padding:0;">
    <img src="${SITE}/brand/newsletter-hero.jpg" width="640" alt="Monday morning: your offshore brief. Season openings and closures, and this week's offshore forecast."
         style="display:block;width:100%;max-width:640px;height:auto;border:0;">
  </td></tr>
  <tr><td style="padding:16px 32px 22px;background:${OUT};font-family:${F};">
    <div style="font-size:16px;font-weight:bold;color:${INK};">${esc(p.jurisdiction_name)} &amp; ${esc(p.federal_name)}</div>
    <div style="font-size:14px;color:${SOFT};padding-top:3px;">${esc(p.date_range || p.week_start)}</div>
    <div style="font-size:13px;color:${SOFT};padding-top:6px;">Forecast for <b style="color:${INK};">${esc(p.place)}</b> &middot; ${esc(fmtCoord(p.lat, p.lon))}</div>
  </td></tr>

  <!-- A named human opens the email and is the person to reply to. The
       copy is fixed rather than generated: a greeting that changes every
       week reads as machinery, and this one is the only part of the email
       that is not a measurement. -->
  ${wrap(`<div style="padding:26px 0 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CARD};border:1px solid ${EDGE};border-radius:12px;">
      <tr><td style="padding:18px 20px;font-family:${F};">
        <div style="font-size:15px;color:${INK};line-height:1.6;">
          Morning &mdash; here&rsquo;s your week on the water, pulled fresh this morning
          from ${esc(p.place)}.
        </div>
        <div style="font-size:14px;color:${SOFT};line-height:1.6;padding-top:8px;">
          Questions about anything in here, or a season date that looks wrong to you?
          Just hit reply &mdash; it comes straight to me.
        </div>
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:12px;">
          <tr>
            <td width="48" valign="middle" style="padding-right:12px;">
              <img src="${SITE}/brand/newsletter-harper.jpg" width="48" height="48" alt=""
                   style="display:block;width:48px;height:48px;border-radius:24px;border:0;">
            </td>
            <td valign="middle" style="font-family:${F};">
              <div style="font-size:14px;color:${INK};font-weight:bold;">Harper Wells</div>
              <div style="font-size:13px;color:${SOFT};">Marketing Manager, ReelIntel</div>
            </td>
          </tr>
        </table>
      </td></tr>
    </table></div>`)}

  ${wrap(`<div style="padding:26px 0 0;">${sec("This Week's Outlook")}
    <div style="font-family:${F};font-size:19px;line-height:1.45;color:${INK};font-weight:bold;">${esc(p.summary || '')}</div></div>`)}

  ${best ? wrap(`<div style="padding:20px 0 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CARD};border:1px solid ${GOOD};border-radius:12px;">
      <tr><td style="padding:20px;font-family:${F};">
        <div style="font-size:13px;font-weight:bold;letter-spacing:1.4px;color:${GOOD};text-transform:uppercase;">Best Weather Window</div>
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:10px;"><tr>
          <td width="66" valign="middle">
            <div style="width:66px;height:66px;background:${GOOD};border-radius:12px;text-align:center;">
              <div style="font-family:${F};font-size:26px;font-weight:bold;color:#06212f;padding-top:16px;line-height:1;">${esc(best.grade)}</div>
              <div style="font-family:${F};font-size:9px;font-weight:bold;letter-spacing:0.8px;color:#06212f;padding-top:3px;">CALMEST</div>
            </div>
          </td>
          <td style="padding-left:16px;" valign="middle">
            <div style="font-family:${F};font-size:22px;font-weight:bold;color:${INK};">${esc(best.dayLabel)}</div>
            <div style="font-family:${F};font-size:14px;color:${SOFT};padding-top:5px;">${best.windKt != null ? esc('Wind ' + best.windDir + ' ' + best.windKt + ' kt') : ''}${best.waveFt != null ? esc(' · Seas ' + best.waveFt + ' ft') : ''}${best.periodS != null ? esc(' · Period ' + best.periodS + ' sec') : ''}</div>
          </td>
        </tr></table>
      </td></tr>
    </table></div>`) : ''}

  ${wrap(`<div style="padding:30px 0 0;">${sec('The Week Ahead')}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
      <tr>
        <td style="font-family:${F};font-size:12px;font-weight:bold;letter-spacing:1.3px;color:${SOFT};text-transform:uppercase;padding-bottom:6px;">Day</td>
        <td style="font-family:${F};font-size:12px;font-weight:bold;letter-spacing:1.3px;color:${SOFT};text-transform:uppercase;padding-bottom:6px;">Grade</td>
        <td style="font-family:${F};font-size:12px;font-weight:bold;letter-spacing:1.3px;color:${SOFT};text-transform:uppercase;padding-bottom:6px;">Wind</td>
        <td style="font-family:${F};font-size:12px;font-weight:bold;letter-spacing:1.3px;color:${SOFT};text-transform:uppercase;padding-bottom:6px;">Seas / Period</td>
      </tr>${dayRows}
    </table>
    <div style="font-family:${F};font-size:13px;color:${SOFT};line-height:1.55;padding-top:14px;">
      Open-Meteo marine and weather models for ${esc(p.place)}, pulled ${esc(fmtWhen(p.fetched_at))}.
      Conditions vary across a state &mdash; check your own spot before you run.
      <br><br>
      Grades rate <b style="color:${INK};">boat comfort only</b> &mdash; wind and gusts, sea height judged against
      wave period, with thunderstorms capping the grade. They say nothing about whether fish are biting, and
      they are not a safety clearance.
    </div></div>`)}

  ${wrap(`<div style="padding:30px 0 0;">${sec('Satellite Watch')}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td width="50%" valign="top" style="padding-right:7px;">
        <img src="${esc(p.satellite.chl)}" width="278" alt="Chlorophyll, northern Gulf" style="display:block;width:100%;height:auto;border-radius:12px;border:1px solid ${EDGE};">
        <div style="font-family:${F};font-size:15px;font-weight:bold;color:${INK};padding-top:8px;">Chlorophyll</div>
        <div style="font-family:${F};font-size:12px;color:${SOFT};padding-top:2px;">${/chl-email/.test(p.satellite.chl) ? 'NOAA-20 and NOAA-21 satellites, 12-day composite' : 'NOAA CoastWatch, 8-day composite'}</div>
      </td>
      <td width="50%" valign="top" style="padding-left:7px;">
        <img src="${esc(p.satellite.sst)}" width="278" alt="Sea surface temperature, northern Gulf" style="display:block;width:100%;height:auto;border-radius:12px;border:1px solid ${EDGE};">
        <div style="font-family:${F};font-size:15px;font-weight:bold;color:${INK};padding-top:8px;">Sea Surface Temperature</div>
        <div style="font-family:${F};font-size:12px;color:${SOFT};padding-top:2px;">NASA MUR, daily field</div>
      </td>
    </tr></table></div>`)}

  ${wrap(`<div style="padding:32px 0 0;">${sec('Season & Regulation Watch')}${changeCards}
    <div style="font-family:${F};font-size:13px;color:${SOFT};line-height:1.55;padding-top:12px;">
      Season dates only &mdash; bag, size and gear rules can change without a season change.
      Verified against ${esc(p.agency)} and NOAA Fisheries before this went out.${
        (p.excluded || []).length
          ? ` One regulation could not be re-verified in time and has been left out of this issue: ${
              (p.excluded as any[]).map((x) => esc(`${x.species} (${x.jurisdiction_label})`)).join(', ')
            }. Check it with the agency directly.`
          : ''}
    </div></div>`)}

  ${wrap(`<div style="padding:34px 0 0;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${CARD};border:1px solid ${GOLD};border-radius:12px;">
      ${p.desktop_ad ? `<tr><td style="padding:22px 22px 0;font-family:${F};">
        <div style="font-size:12px;font-weight:bold;letter-spacing:1.6px;color:${GOLD};text-transform:uppercase;">Now in your browser</div>
        <a href="${esc(p.desktop_ad.href)}" style="text-decoration:none;">
          <img src="${SITE}/brand/${esc(p.desktop_ad.image)}" width="560" alt="${esc(p.desktop_ad.alt)}"
               style="display:block;width:100%;max-width:560px;height:auto;border-radius:12px;border:0;margin:12px auto 0;">
        </a>
        <div style="font-size:14px;color:${SOFT};line-height:1.6;padding-top:12px;">${esc(p.desktop_ad.line)}</div>
        <a href="${esc(p.desktop_ad.href)}" style="display:inline-block;background:${GOLD};color:#06212f;font-size:15px;font-weight:bold;text-decoration:none;padding:13px 24px;border-radius:10px;margin-top:14px;">${esc(p.desktop_ad.cta)}</a>
        <div style="border-top:1px solid ${EDGE};margin-top:20px;"></div>
      </td></tr>` : ''}
      ${p.spotlight ? `<tr><td style="padding:22px 22px 0;font-family:${F};">
        <div style="font-size:12px;font-weight:bold;letter-spacing:1.6px;color:${GOLD};text-transform:uppercase;">${p.spotlight.label ? esc(p.spotlight.label) : 'This week&rsquo;s catch'}</div>
        <img src="${/^https:\/\//.test(p.spotlight.image) ? esc(p.spotlight.image) : `${SITE}/brand/${esc(p.spotlight.image)}`}" width="560" alt="${esc(p.spotlight.alt)}"
             style="display:block;width:100%;max-width:560px;height:auto;border-radius:12px;border:0;margin:12px auto 0;">
        <div style="font-size:19px;font-weight:bold;color:${INK};padding-top:14px;">${esc(p.spotlight.headline)}</div>
        <div style="font-size:14px;color:${SOFT};line-height:1.6;padding-top:6px;">${esc(p.spotlight.body)}</div>
        ${p.spotlight.cta_href ? `<a href="${esc(p.spotlight.cta_href)}" style="display:inline-block;background:${GOLD};color:#06212f;font-size:15px;font-weight:bold;text-decoration:none;padding:13px 24px;border-radius:10px;margin-top:14px;">${esc(p.spotlight.cta_text || 'Get the app')}</a>` : ''}
        <div style="border-top:1px solid ${EDGE};margin-top:20px;"></div>
      </td></tr>` : ''}
      <tr><td style="padding:22px;font-family:${F};">
        <!-- Artwork left of the copy in every client. A two-cell table
             rather than flex: Outlook has no flex, and a stacked version
             on mobile is what was asked NOT to happen. The left column is
             fixed so the lettering never squeezes to nothing. -->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
          <tr>
            <td width="150" valign="middle" style="padding-right:16px;">
              <img src="${SITE}/brand/reelintel-new-pb.png" width="150" alt="New PB!"
                   style="display:block;width:150px;height:auto;border:0;">
            </td>
            <td valign="middle" style="font-family:${F};">
              <div style="font-size:22px;font-weight:bold;color:${INK};line-height:1.2;">A New Personal Best? Let&rsquo;s See It.</div>
              <div style="font-size:14px;color:${SOFT};line-height:1.6;padding-top:8px;">Send Harper your personal-best catch and get a ReelIntel shirt. The email opens ready to fill in &mdash; you decide whether we feature it.</div>
              <a href="${PB_MAILTO}" style="display:inline-block;background:${GOLD};color:#06212f;font-size:15px;font-weight:bold;text-decoration:none;padding:13px 24px;border-radius:10px;margin-top:14px;">Email Harper your PB</a>
            </td>
          </tr>
        </table>
        <img src="${SITE}/brand/newsletter-shirt.jpg" width="560" alt="ReelIntel shirt, front and back"
             style="display:block;width:100%;max-width:560px;height:auto;border-radius:10px;border:0;margin:18px auto 0;">
        <div style="font-size:12px;color:${SOFT};padding-top:10px;text-align:center;">One per angler while supplies last.</div>
      </td></tr>
    </table></div>`)}

  ${wrap(`<div style="padding:26px 0 0;font-family:${F};">
    <!-- The pass-it-on line. A weekly email that is useful gets
         forwarded anyway; this gives the person it lands on somewhere to
         go, and ?ref=forward says afterwards that this is how they came. -->
    <div style="border:1px solid ${EDGE};border-radius:12px;padding:14px 16px;font-size:14px;color:${SOFT};line-height:1.6;">
      <strong style="color:${INK};">Fish with someone who should see this?</strong>
      Forward it to them. If this was forwarded to you, the app and this weekly email are free:
      <a href="${SITE}/?ref=forward" style="color:${CYAN};text-decoration:none;font-weight:bold;">get ReelIntel</a>.
    </div>
  </div>`)}

  ${wrap(`<div style="padding:30px 0 0;font-family:${F};">
    <div style="font-size:15px;color:${INK};line-height:1.6;">
      Tight lines this week. If something in here helped you pick a day &mdash; or if it got it wrong &mdash;
      I&rsquo;d genuinely like to hear about it.
    </div>
    <!-- Built as markup rather than dropped in as the white signature
         card: that card carries its own white ground and would sit on the
         navy as a bright rectangle. This keeps her name and address as
         live text, which is what a reader with images blocked needs, and
         the photo degrades to nothing rather than to a broken white box. -->
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin-top:16px;">
      <tr>
        <td width="72" valign="top" style="padding-right:14px;">
          <img src="${SITE}/brand/newsletter-harper.jpg" width="72" height="72" alt=""
               style="display:block;width:72px;height:72px;border-radius:36px;border:0;">
        </td>
        <td valign="middle" style="font-family:${F};">
          <div style="font-size:16px;font-weight:bold;color:${INK};">Harper Wells</div>
          <div style="font-size:13px;color:${SOFT};padding-top:2px;">Marketing Manager &middot; ReelIntel, LLC</div>
          <div style="font-size:13px;padding-top:6px;">
            <a href="mailto:harper@reelintel.ai" style="color:${CYAN};text-decoration:none;">harper@reelintel.ai</a>
            <span style="color:#4A6478;"> &middot; </span>
            <a href="${SITE}" style="color:${CYAN};text-decoration:none;">reelintel.ai</a>
          </div>
        </td>
      </tr>
    </table>
  </div>`)}

  ${wrap(`<div style="padding:32px 0 34px;border-top:1px solid ${EDGE};margin-top:32px;font-family:${F};">
    <div style="font-size:13px;color:${SOFT};line-height:1.65;">You&rsquo;re receiving this because you selected <b style="color:${INK};">${esc(p.jurisdiction_name)}</b> in the ReelIntel app.</div>
    <div style="font-size:13px;line-height:1.65;padding-top:8px;">
      <a href="mailto:harper@reelintel.ai?subject=Change%20my%20waters" style="color:${CYAN};text-decoration:none;">Change your waters</a>
      <span style="color:#4A6478;"> &middot; </span>
      <a href="mailto:harper@reelintel.ai?subject=Unsubscribe&body=Please%20stop%20sending%20me%20the%20weekly%20report." style="color:${CYAN};text-decoration:none;">Unsubscribe</a>
    </div>
    <div style="font-size:12px;color:#7C90A2;line-height:1.6;padding-top:12px;">
      Regulations change. Confirm current rules with ${esc(p.agency)} and NOAA Fisheries before you fish.
    </div>
  </div>`)}

</table></td></tr></table></body></html>`;
}

function renderText(p: any, best: Day | undefined): string {
  const lines: string[] = [];
  lines.push(`${p.jurisdiction_name} & ${p.federal_name} — ${p.date_range || p.week_start}`, '');
  lines.push('Morning — here\u2019s your week on the water, pulled fresh this morning.',
    'Questions, or a season date that looks wrong? Just hit reply — it comes straight to me.',
    'Harper Wells, Marketing Manager, ReelIntel — harper@reelintel.ai', '');
  if (p.summary) lines.push(p.summary, '');
  lines.push(`Forecast for ${p.place} — Open-Meteo, pulled ${p.fetched_at}`, '');
  if (best) lines.push(`BEST DAY: ${best.dayLabel} — ${best.grade}`,
    `  ${best.windKt != null ? best.windDir + ' ' + best.windKt + ' kt' : ''}${best.waveFt != null ? ' · ' + best.waveFt + ' ft' : ''}`, '');
  lines.push('THE WEEK AHEAD');
  for (const d of p.days as Day[]) {
    lines.push(`  ${d.dayLabel.padEnd(14)} ${d.grade.padEnd(3)} ${d.windKt != null ? d.windDir + ' ' + d.windKt + ' kt' : '—'}  ${d.waveFt != null ? d.waveFt + ' ft' : '—'}`);
  }
  lines.push('', 'CHANGES THIS MONTH');
  if ((p.changes as any[]).length === 0) {
    lines.push(`  Nothing opens or closes in ${p.jurisdiction_name} or ${p.federal_name} in the next 30 days.`);
  } else {
    for (const c of p.changes as any[]) {
      const dd = Number(c.days_away);
      lines.push(`  [${c.jurisdiction_label}] ${c.species} — ${edgePhrase(c.kind, dd, coastDay(new Date(p.fetched_at || Date.now())))}`);
      if (c.season_text) lines.push(`      ${c.season_text}`);
    }
  }
  lines.push('', 'Tight lines this week. — Harper Wells, harper@reelintel.ai', '');
  if (p.spotlight) lines.push('', (p.spotlight.label || 'THIS WEEK\u2019S CATCH').toUpperCase(), '  ' + p.spotlight.headline,
    '  ' + p.spotlight.body);
  if (p.spotlight?.cta_href) lines.push('  ' + (p.spotlight.cta_text || 'Get the app') + ': ' + p.spotlight.cta_href);
  lines.push('', 'Send Harper your personal best — every angler who submits one gets a ReelIntel shirt.',
    'Email harper@reelintel.ai with the species, size, where and when, plus your shirt size and address.',
    'Say whether we may feature the catch; the shirt is yours either way.', '',
    `Regulations change without notice. Confirm with ${p.agency} or NOAA before you fish.`,
    '',
    `To stop receiving this, reply with "unsubscribe" or email harper@reelintel.ai.`);
  lines.push('', 'Fish with someone who should see this? Forward it. Forwarded to you? The app and this email are free: ' + SITE + '/?ref=forward');
  return lines.join('\n');
}

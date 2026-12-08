/* draft-season-posts — Monday's "This week on the water" posts, drafted.

   Rob, 2026-12-08: automate the drafting; he still approves every post.
   Runs Sunday 7 PM Central, an hour after the six newsletter editions are
   built. It reads the season changes those editions found (verified
   regulation rows only - the newsletter builder drops anything else) and
   drafts, as DRAFTS in the content calendar:
     - ReelIntel, Monday: every opening and closing in the coming week
     - Harper, Tuesday: the same changes, in her voice
   Dates only, no bag or size numbers, so no qualifier can go missing; the
   link is the all-waters regulations page (CLAUDE.md: a post naming more
   than one state never links to one state's page). Skips a day that
   already has a season post on that Page, and skips a week with nothing
   changing.

   Auth: x-cron-secret = CRON_SECRET. Body: {} (or { dry_run: true }).
*/
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b, null, 1), { status: s, headers: { 'Content-Type': 'application/json' } });
const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const nice = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const TZ = 'America/Chicago';
const ymd = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const weekStart = (now: Date) => { const d = new Date(now); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - 4 + 7) % 7)); return d.toISOString().slice(0, 10); };

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const CRON = Deno.env.get('CRON_SECRET') || '';
  if (!CRON || req.headers.get('x-cron-secret') !== CRON) return json({ error: 'forbidden' }, 403);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty is fine */ }
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  const now = new Date();
  const todayCT = ymd(now);
  // The Monday this drafts for: the next Monday on or after tomorrow (Central).
  let monday = addDays(todayCT, 1);
  while (new Date(monday + 'T12:00:00Z').getUTCDay() !== 1) monday = addDays(monday, 1);
  const weekEnd = addDays(monday, 6);

  const { data: eds, error } = await db.from('weekly_emails').select('jurisdiction_id, payload').eq('week_start', weekStart(now));
  if (error) return json({ error: error.message }, 500);

  // species + kind + date -> the waters it happens in
  const groups = new Map<string, { species: string; kind: string; on: string; waters: Set<string> }>();
  for (const e of eds || []) {
    for (const c of (e.payload?.changes || []) as any[]) {
      if (!c.on || c.on < monday || c.on > weekEnd) continue;
      if (c.kind !== 'opens' && c.kind !== 'closes') continue;
      const key = `${c.species}|${c.kind}|${c.on}`;
      if (!groups.has(key)) groups.set(key, { species: c.species, kind: c.kind, on: c.on, waters: new Set() });
      groups.get(key)!.waters.add(String(c.jurisdiction_label || c.jurisdiction_id) + (c.sector ? ` (${c.sector})` : ''));
    }
  }
  const items = [...groups.values()].sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : a.species.localeCompare(b.species)));
  if (!items.length) return json({ ok: true, monday, drafted: [], note: 'nothing opens or closes that week' });

  const lines = items.map((g) => `• ${g.species} ${g.kind === 'opens' ? 'OPENS' : 'CLOSES'} ${nice(g.on)}: ${[...g.waters].sort().join(', ')}`);
  const reel = `This week on the water 🎣\n\n${lines.join('\n')}\n\nFull details for your water: https://www.reelintel.ai/regulations/?ref=fb\n\n📬 Want this for your water every Monday? Free regulation alerts by email, for the state you fish: https://reelintel.ai/alerts`;
  const harper = `Heads up for this week 🎣\n\n${lines.join('\n')}\n\nEvery Gulf state's rules in one place: https://www.reelintel.ai/regulations/`;
  const plan = [
    { page: 'reelintel', post_date: monday, channel: 'facebook_instagram', body: reel, link: 'https://www.reelintel.ai/regulations/?ref=fb' },
    { page: 'harper', post_date: addDays(monday, 1), channel: 'facebook', body: harper, link: 'https://www.reelintel.ai/regulations/?ref=harper' },
  ];
  if (body.dry_run) return json({ ok: true, monday, plan });

  const drafted: unknown[] = [];
  for (const p of plan) {
    const { data: exists } = await db.from('marketing_posts').select('id').eq('page', p.page).eq('post_date', p.post_date).eq('kind', 'season').limit(1);
    if ((exists || []).length) { drafted.push({ ...p, skipped: 'a season post already exists that day' }); continue; }
    const { error: insErr } = await db.from('marketing_posts').insert({
      ...p, kind: 'season', status: 'draft', title: `${p.page === 'harper' ? 'Harper: ' : ''}This week on the water (auto-drafted)`,
      notes: 'Drafted automatically from the newsletter\'s verified season changes. Check, edit if you like, then approve.',
    });
    drafted.push({ page: p.page, post_date: p.post_date, ok: !insErr, error: insErr?.message });
  }
  return json({ ok: true, monday, drafted });
});

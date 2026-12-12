/* daily-activity — what went out today, and what did not.
 *
 * Rob, 2026-12-08: "I want to be alerted to anything sent or not sent each
 * day via text." Facebook posts sat unposted for four days and a Monday
 * newsletter never went out, and nothing told him. Robbie calls this every
 * morning after the 8:03 AM posting run and texts `text` to Rob word for
 * word, so the judgement lives here, in one place, and Robbie only carries
 * it.
 *
 * Reports, for Central time today:
 *   - Facebook posts posted today, approved posts that are overdue, posts
 *     due soon that still need Rob's approval, and the posting job if off.
 *   - The weekly newsletter: editions sent in the last day, and editions
 *     not sent (waiting on approval, held, failed).
 *   - On Sat/Sun: no featured-catch photo for Monday yet.
 *
 * Auth: x-api-key = HEALTH_API_KEY (Robbie's read-only key, the same one
 * health-report takes). Read-only. GET only.
 */
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b, null, 1), { status: s, headers: { 'Content-Type': 'application/json' } });

const TZ = 'America/Chicago';
const ymd = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const hm = (d: Date) => new Intl.DateTimeFormat('en-US', { timeZone: TZ, hour: 'numeric', minute: '2-digit' }).format(d);
const short = (iso: string) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const addDays = (iso: string, n: number) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const PAGE = (p: string) => (p === 'harper' ? 'Harper' : 'ReelIntel');
const WATER: Record<string, string> = { al_state: 'AL', ms_state: 'MS', la_state: 'LA', tx_state: 'TX', fl_state: 'FL Gulf', fl_atlantic: 'FL Atlantic' };

// Same week key as weekly-report-generate: the most recent Thursday (UTC).
function weekStart(now = new Date()): string {
  const d = new Date(now);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - 4 + 7) % 7));
  return d.toISOString().slice(0, 10);
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
  const KEY = Deno.env.get('HEALTH_API_KEY') || '';
  const presented = req.headers.get('x-api-key') || '';
  if (!KEY || presented.length !== KEY.length || presented !== KEY) return json({ error: 'unauthorized' }, 401);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

  const now = new Date();
  const today = ymd(now);
  const dow = new Date(today + 'T12:00:00Z').getUTCDay();   // 0 Sun .. 6 Sat, Central date
  const pastPostingRun = now.getTime() > new Date(`${today}T14:10:00Z`).getTime(); // ~8:10 AM CST
  const sent: string[] = [], notSent: string[] = [], needs: string[] = [];

  // ---- Facebook posts
  const { data: posts } = await db.from('marketing_posts')
    .select('title, page, status, post_date, posted_at, posted_url, channel')
    .gte('post_date', addDays(today, -14)).lte('post_date', addDays(today, 2)).order('post_date');
  for (const p of posts || []) {
    const name = `"${p.title || 'Untitled'}" (${PAGE(p.page)})`;
    // A post Rob makes by hand (channel 'other', e.g. on Harper's personal
    // profile) is never published by the server: remind on its day, never
    // report it as missed.
    if ((p as any).channel && !['facebook', 'facebook_instagram'].includes((p as any).channel)) {
      if (p.post_date === today && p.status !== 'posted' && p.status !== 'skipped') needs.push(`Post by hand today: ${name}`);
      continue;
    }
    if (p.status === 'posted' && p.posted_at && ymd(new Date(p.posted_at)) === today) {
      sent.push(`Facebook: ${name} posted ${hm(new Date(p.posted_at))}`);
    } else if (p.status === 'approved' && (p.post_date < today || (p.post_date === today && pastPostingRun))) {
      notSent.push(`Facebook: ${name} was due ${short(p.post_date)}, NOT posted`);
    } else if (p.status === 'draft' && p.post_date >= today && p.post_date <= addDays(today, 2)) {
      needs.push(`Approve ${name} for ${short(p.post_date)} or it won't post`);
    } else if (p.status === 'draft' && p.post_date < today && p.post_date >= addDays(today, -2)) {
      notSent.push(`Facebook: ${name} for ${short(p.post_date)} was never approved, NOT posted`);
    }
  }
  try {
    const { data: job } = await db.rpc('cron_job_active', { job: 'publish-posts-daily' });
    if (job === false) notSent.unshift('Automatic Facebook posting is switched OFF');
  } catch { /* the helper is optional */ }

  // ---- weekly newsletter
  const week = weekStart(now);
  const since = new Date(now.getTime() - 26 * 3600_000).toISOString();
  const { data: eds } = await db.from('weekly_emails')
    .select('jurisdiction_id, week_start, status, sent_at, recipient_count, send_error, block_reasons')
    .or(`week_start.eq.${week},sent_at.gte.${since}`);
  const sentEds = (eds || []).filter((e) => e.sent_at && e.sent_at >= since);
  if (sentEds.length) {
    sent.push(`Newsletter sent: ${sentEds.map((e) => `${WATER[e.jurisdiction_id] || e.jurisdiction_id} (${e.recipient_count ?? '?'})`).join(', ')}`);
  }
  const thisWeek = (eds || []).filter((e) => e.week_start === week);
  const waiting = thisWeek.filter((e) => e.status === 'draft').map((e) => WATER[e.jurisdiction_id] || e.jurisdiction_id);
  const held = thisWeek.filter((e) => e.status === 'blocked' || e.send_error).map((e) => WATER[e.jurisdiction_id] || e.jurisdiction_id);
  const approvedUnsent = thisWeek.filter((e) => e.status === 'approved').map((e) => WATER[e.jurisdiction_id] || e.jurisdiction_id);
  // Monday 6 AM is send time; from Monday on, an unsent edition is a miss.
  const afterSend = dow >= 1 && dow <= 3;
  if (waiting.length) {
    if (afterSend) notSent.push(`Newsletter NOT sent: ${waiting.join(', ')} waiting on your approval (admin > Weekly)`);
    else if (dow === 0) needs.push(`Approve the newsletter (${waiting.join(', ')}) in admin > Weekly before 6 AM Monday`);
  }
  if (approvedUnsent.length && afterSend) notSent.push(`Newsletter approved but NOT sent: ${approvedUnsent.join(', ')}`);
  if (held.length) notSent.push(`Newsletter held or failed: ${held.join(', ')}`);

  // ---- Facebook comments with no reply (both Pages, last 7 days),
  // read through publish-posts' comments mode (Rob, 2026-12-08: "comments
  // must be watched and replied to daily").
  try {
    const r = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/publish-posts`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-cron-secret': Deno.env.get('CRON_SECRET') || '' },
      body: JSON.stringify({ comments: true }),
    });
    const j = await r.json();
    const weekAgo = new Date(now.getTime() - 7 * 86400_000).toISOString();
    for (const [page, list] of Object.entries(j.comments || {})) {
      if (!Array.isArray(list)) { notSent.push(`Could not read ${PAGE(page)} comments`); continue; }
      const open = (list as any[]).filter((c) => !c.replied && new Date(c.at).toISOString() >= weekAgo);
      if (open.length) {
        const ex = open.slice(0, 2).map((c) => `"${String(c.comment || 'photo').slice(0, 40)}"`).join(', ');
        needs.push(`${open.length} ${PAGE(page)} Facebook comment${open.length === 1 ? '' : 's'} with no reply: ${ex}`);
      }
    }
  } catch { notSent.push('Could not check Facebook comments'); }

  // ---- simple comments the server answered by itself today
  try {
    const { data: ar } = await db.from('fb_auto_replies').select('page').gte('created_at', new Date(`${today}T06:00:00Z`).toISOString());
    if ((ar || []).length) sent.push(`Facebook: auto-replied to ${ar!.length} simple comment${ar!.length === 1 ? '' : 's'}`);
  } catch { /* table optional */ }

  // ---- Monday's featured catch, on the weekend
  if (dow === 6 || dow === 0) {
    const { data: spot } = await db.from('newsletter_spotlight').select('id').is('used_week', null).limit(1);
    const { data: used } = await db.from('newsletter_spotlight').select('id').eq('used_week', dow === 0 ? week : addDays(week, 7)).limit(1);
    if (!(spot || []).length && !(used || []).length) needs.push("No PB photo for Monday's newsletter yet (it sends without one)");
  }

  const lines: string[] = [];
  lines.push(`ReelIntel ${short(today)}: ${notSent.length ? '🔴 something did not go out' : '🟢 nothing missed'}`);
  for (const s of notSent) lines.push(`❌ ${s}`);
  for (const s of needs) lines.push(`✋ ${s}`);
  for (const s of sent) lines.push(`✅ ${s}`);
  if (!sent.length && !notSent.length && !needs.length) lines.push('Nothing was due to go out today.');
  return json({ ok: true, day: today, sent, not_sent: notSent, needs_you: needs, text: lines.join('\n') });
});

/* ads-sync — every ReelIntel boost and ad, and how each published post did.

   ReelIntel's boosts are paid from two ad accounts: 2067656143962 (in the
   ReelIntel business; boosts go here from 2026-12-03) and 937259155739839
   (Rob's personal account, which paid every boost before that). Robbie's
   key only sees the first, so the dashboard showed none of them. This
   reads both with Rob's key (META_USER_TOKEN, with ads_read) and keeps
   only campaigns that promote the ReelIntel Page or name ReelIntel - the
   business account also holds years of other businesses' ads.

   Writes public.ad_campaigns (lifetime and last 7 days per campaign) and
   marketing_posts.stats for posts the calendar published (reactions,
   comments, shares, and views where Meta gives them).

   Auth: x-cron-secret = CRON_SECRET. Deploy with verify_jwt = false.
*/
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const GRAPH = 'https://graph.facebook.com/v26.0';
const ACCOUNTS = ['act_937259155739839', 'act_2067656143962'];
const PAGE_ID = '1205589299312394';
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

async function get(path: string, params: Record<string, string>) {
  const r = await fetch(`${GRAPH}/${path}?${new URLSearchParams(params)}`);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j?.error?.message || `HTTP ${r.status}`);
  return j;
}
async function all(path: string, params: Record<string, string>) {
  let page = await get(path, params);
  const out = [...(page.data || [])];
  for (let n = 0; page.paging?.next && n < 8; n++) {
    const r = await fetch(page.paging.next);
    page = await r.json();
    if (page.error) break;
    out.push(...(page.data || []));
  }
  return out;
}
const act = (rows: any[] | undefined, ...types: string[]) =>
  (rows || []).filter((a) => types.includes(a.action_type)).reduce((s, a) => s + Number(a.value || 0), 0);

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const CRON = Deno.env.get('CRON_SECRET') || '';
  if (!CRON || req.headers.get('x-cron-secret') !== CRON) return json({ error: 'forbidden' }, 403);
  const token = Deno.env.get('META_USER_TOKEN') || '';
  if (!token) return json({ error: 'META_USER_TOKEN is not set' }, 500);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } });

  const report: Record<string, unknown> = {};
  const rows: Record<string, unknown>[] = [];
  for (const acc of ACCOUNTS) {
    try {
      const camps = await all(`${acc}/campaigns`, { access_token: token, limit: '200',
        fields: 'id,name,effective_status,objective,start_time,stop_time,daily_budget,lifetime_budget' });
      const ads = await all(`${acc}/ads`, { access_token: token, limit: '300',
        fields: 'campaign_id,effective_status,creative{actor_id,effective_object_story_id,object_story_spec}' });
      const ours = new Set<string>();
      // A campaign Meta calls ACTIVE can still be delivering nothing: on
      // 2026-12-03 a wahoo boost stayed "active" after Rob deleted its post.
      const delivering = new Set<string>();
      for (const a of ads) if (a.effective_status === 'ACTIVE') delivering.add(a.campaign_id);
      for (const a of ads) {
        const c = a.creative || {};
        const page = c.actor_id || c.object_story_spec?.page_id || String(c.effective_object_story_id || '').split('_')[0];
        if (String(page) === PAGE_ID) ours.add(a.campaign_id);
      }
      const keep = camps.filter((c: any) => ours.has(c.id) || /reel\s?intel/i.test(c.name || ''));
      const life = await all(`${acc}/insights`, { access_token: token, level: 'campaign', date_preset: 'maximum', limit: '500',
        fields: 'campaign_id,spend,reach,impressions,actions' });
      const week = await all(`${acc}/insights`, { access_token: token, level: 'campaign', date_preset: 'last_7d', limit: '500',
        fields: 'campaign_id,spend,reach,actions' });
      const L = new Map(life.map((x: any) => [x.campaign_id, x]));
      const W = new Map(week.map((x: any) => [x.campaign_id, x]));
      for (const c of keep) {
        const l: any = L.get(c.id) || {}, w: any = W.get(c.id) || {};
        rows.push({
          id: c.id, ad_account: acc.replace('act_', ''), name: c.name, objective: c.objective,
          status: c.stop_time && Date.parse(c.stop_time) < Date.now() ? 'ENDED'
            : c.effective_status === 'ACTIVE' && !delivering.has(c.id) ? 'NOT_DELIVERING' : c.effective_status,
          start_time: c.start_time || null, stop_time: c.stop_time || null,
          daily_budget: c.daily_budget ? Number(c.daily_budget) / 100 : null,
          lifetime_budget: c.lifetime_budget ? Number(c.lifetime_budget) / 100 : null,
          spend: Number(l.spend || 0), reach: Number(l.reach || 0), impressions: Number(l.impressions || 0),
          link_clicks: act(l.actions, 'link_click'), landing_views: act(l.actions, 'landing_page_view'),
          engagements: act(l.actions, 'post_engagement'),
          spend_7d: Number(w.spend || 0), reach_7d: Number(w.reach || 0),
          link_clicks_7d: act(w.actions, 'link_click'), engagements_7d: act(w.actions, 'post_engagement'),
          synced_at: new Date().toISOString(),
        });
      }
      report[acc] = { ok: true, campaigns: camps.length, reelintel: keep.length };
    } catch (e) {
      report[acc] = { ok: false, error: (e as Error).message };
    }
  }
  if (rows.length) {
    const { error } = await db.from('ad_campaigns').upsert(rows);
    if (error) report.save = { ok: false, error: error.message };
  }

  // ---- how each published calendar post did on the Page
  try {
    // Each Page's own key: the ReelIntel key cannot read Harper's posts.
    const { data: toks } = await db.from('meta_tokens').select('name, token').in('name', ['page', 'page:harper']);
    const keyFor = (page: string) => (toks || []).find((t: any) => t.name === (page === 'harper' ? 'page:harper' : 'page'))?.token;
    const { data: posts } = await db.from('marketing_posts').select('id, posted_url, page').eq('status', 'posted').not('posted_url', 'is', null);
    let n = 0;
    for (const p of posts || []) {
      const postId = String(p.posted_url).split('/').pop();
      const tok = { token: keyFor(p.page || 'reelintel') };
      if (!postId || !tok.token) continue;
      const stats: Record<string, unknown> = {};
      try {
        const f = await get(postId, { access_token: tok.token,
          fields: 'reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),shares' });
        stats.reactions = f.reactions?.summary?.total_count ?? 0;
        stats.comments = f.comments?.summary?.total_count ?? 0;
        stats.shares = f.shares?.count ?? 0;
      } catch (e) { stats.error = (e as Error).message; }
      for (const metric of ['post_impressions_unique', 'post_clicks']) {
        try {
          const i = await get(`${postId}/insights`, { access_token: tok.token, metric });
          const v = i.data?.[0]?.values?.[0]?.value;
          if (v != null) stats[metric === 'post_clicks' ? 'clicks' : 'reach'] = v;
        } catch { /* Meta retires metrics; take what it gives */ }
      }
      await db.from('marketing_posts').update({ stats, stats_at: new Date().toISOString() }).eq('id', p.id);
      n++;
    }
    report.posts = { ok: true, updated: n };
  } catch (e) {
    report.posts = { ok: false, error: (e as Error).message };
  }
  return json({ ok: true, saved: rows.length, report });
});

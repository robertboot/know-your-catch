/* publish-posts — puts approved posts from the content calendar on the
   ReelIntel Facebook Page.

   Rob approves a post in admin -> Marketing -> Content Calendar
   (marketing_posts). This publishes every APPROVED post whose date has
   come (the coast's calendar day), exactly as written, with its graphic,
   and marks it posted with the link. It never touches a draft, never
   edits a word, and never posts the same row twice.

   Why here and not Harper: on 2026-12-02 the approved red snapper post
   never went out - Harper's browser was signed out of Facebook. This uses
   Meta's own API with a key, so nobody has to be signed in anywhere.

   The key: META_USER_TOKEN (Rob's, made in Graph API Explorer for the
   ReelIntel app, long-lived) is used once to fetch the Page's own key,
   which does not expire, and that is kept in public.meta_tokens (service
   role only). Facebook only for now; Instagram needs the
   instagram_content_publish permission on the key.

   Auth: x-cron-secret = CRON_SECRET.
   Body: {} publish what is due | { post_id } that one approved post now
         { dry_run: true } say what would go out, post nothing
   Deploy with verify_jwt = false.
*/
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const GRAPH = 'https://graph.facebook.com/v26.0';
const PAGE_ID = '1205589299312394';          // the ReelIntel Facebook Page
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
const coastDay = () => {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Chicago' }));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function graph(path: string, params: Record<string, string>, method = 'GET') {
  const body = new URLSearchParams(params);
  const r = method === 'GET'
    ? await fetch(`${GRAPH}/${path}?${body}`)
    : await fetch(`${GRAPH}/${path}`, { method, body });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j?.error?.message || `HTTP ${r.status}`);
  return j;
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const CRON = Deno.env.get('CRON_SECRET') || '';
  if (!CRON || req.headers.get('x-cron-secret') !== CRON) return json({ error: 'forbidden' }, 403);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty is fine */ }
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } });

  // ---- the Page's key: saved, or fetched once with Rob's key and saved
  let pageToken = '';
  const { data: saved } = await db.from('meta_tokens').select('token').eq('name', 'page').maybeSingle();
  if (saved?.token) pageToken = saved.token;
  if (!pageToken) {
    const user = Deno.env.get('META_USER_TOKEN') || '';
    if (!user) return json({ error: 'META_USER_TOKEN is not set' }, 500);
    try {
      const acc = await graph('me/accounts', { fields: 'id,name,access_token', access_token: user });
      let page = (acc.data || []).find((p: any) => p.id === PAGE_ID);
      // A Page Rob reaches through the business portfolio may not be listed
      // under his own Pages; ask for it by its ID instead.
      if (!page?.access_token) {
        try { page = await graph(PAGE_ID, { fields: 'id,name,access_token', access_token: user }); } catch (e) {
          return json({ error: `the key cannot reach the ReelIntel Page: ${(e as Error).message}`, listed: (acc.data || []).map((p: any) => p.name) }, 500);
        }
      }
      if (!page?.access_token) return json({ error: 'the key does not manage the ReelIntel Page', listed: (acc.data || []).map((p: any) => p.name) }, 500);
      pageToken = page.access_token;
      await db.from('meta_tokens').upsert({ name: 'page', token: pageToken, updated_at: new Date().toISOString() });
    } catch (e) {
      return json({ error: `could not get the Page key: ${(e as Error).message}` }, 500);
    }
  }

  // ---- what is due
  let q = db.from('marketing_posts').select('id, post_date, channel, body, image_url, title')
    .eq('status', 'approved').in('channel', ['facebook_instagram', 'facebook']);
  q = body.post_id ? q.eq('id', String(body.post_id)) : q.lte('post_date', coastDay());
  const { data: due, error } = await q.order('post_date');
  if (error) return json({ error: error.message }, 500);
  if (body.dry_run) return json({ ok: true, day: coastDay(), would_post: (due || []).map((p) => ({ id: p.id, date: p.post_date, title: p.title, graphic: !!p.image_url })) });

  const results = [];
  for (const p of due || []) {
    try {
      const r = p.image_url
        ? await graph(`${PAGE_ID}/photos`, { url: p.image_url, caption: p.body, access_token: pageToken }, 'POST')
        : await graph(`${PAGE_ID}/feed`, { message: p.body, access_token: pageToken }, 'POST');
      const postId = r.post_id || r.id;
      const url = `https://www.facebook.com/${postId}`;
      // Only an approved row becomes posted; a second run finds nothing to do.
      await db.from('marketing_posts').update({ status: 'posted', posted_url: url })
        .eq('id', p.id).eq('status', 'approved');
      results.push({ id: p.id, title: p.title, ok: true, url });
    } catch (e) {
      results.push({ id: p.id, title: p.title, ok: false, error: (e as Error).message });
    }
  }
  return json({ ok: results.every((r) => r.ok), day: coastDay(), results });
});

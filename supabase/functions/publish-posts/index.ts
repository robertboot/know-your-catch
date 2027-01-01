/* publish-posts — puts approved posts from the content calendar on the
   ReelIntel Facebook Page or the Harper Wells Page (each post's `page`).
   Runs every day at 8:03 AM Central (cron publish-posts-daily). Never
   switch that job off without Rob's OK (CLAUDE.md).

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
// Which Facebook Page a calendar post goes to (marketing_posts.page).
const PAGES: Record<string, string> = {
  reelintel: '1205589299312394',   // the ReelIntel Page
  // The Page's API ID. The 61596929321568 in its web address is a
  // different ID and the API refuses it (found 2026-12-03).
  harper: '1475631928964377',      // Harper Wells, public figure Page (2026-12-03)
};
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

  // ---- each Page's own key: saved, or fetched once with Rob's key and saved
  const tokens: Record<string, string> = {};
  const tokenFor = async (page: string): Promise<string> => {
    if (tokens[page]) return tokens[page];
    const name = page === 'reelintel' ? 'page' : `page:${page}`;
    const { data: saved } = await db.from('meta_tokens').select('token').eq('name', name).maybeSingle();
    if (saved?.token) return (tokens[page] = saved.token);
    const user = Deno.env.get('META_USER_TOKEN') || '';
    if (!user) throw new Error('META_USER_TOKEN is not set');
    const id = PAGES[page];
    let found: any = null;
    try {
      const acc = await graph('me/accounts', { fields: 'id,name,access_token', access_token: user, limit: '100' });
      found = (acc.data || []).find((p: any) => p.id === id);
    } catch { /* fall through to asking for the Page by ID */ }
    if (!found?.access_token) found = await graph(id, { fields: 'id,name,access_token', access_token: user });
    if (!found?.access_token) throw new Error(`the key cannot post to the ${page} Page`);
    await db.from('meta_tokens').upsert({ name, token: found.access_token, updated_at: new Date().toISOString() });
    return (tokens[page] = found.access_token);
  };
  // What Rob's key is actually allowed to touch, from Meta itself: which
  // Pages it lists, and which objects each permission was granted for.
  if (body.diagnose) {
    const user = Deno.env.get('META_USER_TOKEN') || '';
    const out: Record<string, unknown> = {};
    try { out.accounts = ((await graph('me/accounts', { fields: 'id,name,tasks', access_token: user, limit: '100' })).data || []).map((p: any) => ({ id: p.id, name: p.name, tasks: p.tasks })); } catch (e) { out.accounts = (e as Error).message; }
    try {
      const d = (await graph('debug_token', { input_token: user, access_token: user })).data || {};
      out.expires = d.expires_at; out.scopes = d.scopes;
      out.granular = (d.granular_scopes || []).map((g: any) => ({ scope: g.scope, targets: g.target_ids || 'all' }));
    } catch (e) { out.debug = (e as Error).message; }
    return json(out);
  }
  /* Comments to answer (Rob, 2026-12-08: "any comments to reply to?").
     Read-only: the last 25 posts on each Page and every comment on them,
     with whether the Page has already replied. Needs the
     pages_read_user_content permission on the key. */
  if (body.comments) {
    const out: Record<string, unknown> = {};
    for (const page of Object.keys(PAGES)) {
      try {
        const tok = await tokenFor(page);
        const feed = await graph(`${PAGES[page as keyof typeof PAGES]}/feed`, {
          access_token: tok, limit: '25',
          fields: 'id,created_time,message,permalink_url,comments.limit(50){id,created_time,message,from,comment_count,comments.limit(10){from}}',
        });
        const list: unknown[] = [];
        for (const post of feed.data || []) {
          for (const c of post.comments?.data || []) {
            const pageReplied = (c.comments?.data || []).some((r: any) => r.from?.id === PAGES[page as keyof typeof PAGES]);
            const byPage = c.from?.id === PAGES[page as keyof typeof PAGES];
            if (byPage) continue;
            list.push({ id: c.id, post: (post.message || '').slice(0, 60), post_url: post.permalink_url, at: c.created_time,
                        from: c.from?.name || '(name hidden by Facebook)', comment: c.message, replied: pageReplied });
          }
        }
        out[page] = list;
      } catch (e) { out[page] = { error: (e as Error).message }; }
    }
    return json({ ok: true, comments: out });
  }

  /* Auto-reply to SIMPLE comments only (Rob, 2026-12-08): congratulations,
     thanks, wow/nice, emojis, a sticker or photo with no words. Anything
     with a question mark, a link, a number, or more than 60 characters is
     left for Rob. Last 7 days only, never twice (fb_auto_replies), and the
     replies are fixed, plain thank-yous: nothing that claims a fact. */
  if (body.auto_reply) {
    const SIMPLE = /^(?:[\s!.❤️🔥🎣🙌👏💪👍😀-🙏🐟🎉✨⭐]*|(?:wow|nice|great|awesome|congrat\w*|congratulations|attagirl|attaboy|way to go|well done|beautiful|sweet|yay|amazing|good job|great catch|nice catch|nice fish|what a catch|beast|stud|monster|love it|thank\w*|lol|haha\w*|whahoo\w*|wahoo\w*)[\s\w!.,'’❤️🔥🎣🙌👏💪👍🎉✨⭐-]*)$/iu;
    const isSimple = (t: string) => {
      const m = (t || '').trim();
      if (m.length > 60 || /[?]|https?:|www\.|\d/.test(m)) return false;
      return m === '' || SIMPLE.test(m);
    };
    const REPLIES = ['Thank you! 🎣', 'Thanks so much!', 'Appreciate it! 🎣', '🙌🎣', 'Thank you!'];
    const weekAgo = Date.now() - 7 * 86400_000;
    const { data: done } = await db.from('fb_auto_replies').select('comment_id');
    const seen = new Set((done || []).map((d: any) => d.comment_id));
    const out: unknown[] = [];
    let k = 0;
    for (const page of Object.keys(PAGES)) {
      const pid = PAGES[page as keyof typeof PAGES];
      try {
        const tok = await tokenFor(page);
        const feed = await graph(`${pid}/feed`, { access_token: tok, limit: '25',
          fields: 'id,comments.limit(50){id,created_time,message,from,comments.limit(10){from}}' });
        for (const post of feed.data || []) {
          for (const c of post.comments?.data || []) {
            if (c.from?.id === pid || seen.has(c.id)) continue;
            if (new Date(c.created_time).getTime() < weekAgo) continue;
            if ((c.comments?.data || []).some((r: any) => r.from?.id === pid)) continue;
            if (!isSimple(c.message || '')) continue;
            const reply = c.message?.trim() ? REPLIES[k++ % REPLIES.length] : '🙌🎣';
            try {
              const j = await graph(`${c.id}/comments`, { access_token: tok, message: reply }, 'POST');
              await db.from('fb_auto_replies').insert({ page, comment_id: c.id, comment: c.message || '', reply, reply_id: j.id });
              out.push({ page, comment: c.message || '(photo)', reply, ok: true });
            } catch (e) { out.push({ page, comment: c.message, ok: false, error: (e as Error).message }); }
          }
        }
      } catch (e) { out.push({ page, ok: false, error: (e as Error).message }); }
    }
    return json({ ok: true, auto_replied: out });
  }

  /* Proves a multi-photo post works without anyone seeing it: builds it
     UNPUBLISHED on the ReelIntel Page, then deletes it. { test_multi: [urls] } */
  if (Array.isArray(body.test_multi)) {
    const tok = await tokenFor('reelintel');
    const ids: string[] = [];
    for (const u of body.test_multi as string[]) ids.push((await graph(`${PAGES.reelintel}/photos`, { url: u, published: 'false', access_token: tok }, 'POST')).id);
    const params: Record<string, string> = { message: 'test - not published', published: 'false', access_token: tok };
    ids.forEach((id, i) => { params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id }); });
    const post = await graph(`${PAGES.reelintel}/feed`, params, 'POST');
    let deleted = false;
    try { await graph(post.id, { access_token: tok }, 'DELETE'); deleted = true; } catch { /* reported below */ }
    for (const id of ids) { try { await graph(id, { access_token: tok }, 'DELETE'); } catch { /* fine */ } }
    return json({ ok: true, built: post.id, photos: ids.length, deleted });
  }

  /* Harper likes ReelIntel's posts (Rob, 2026-12-08). { harper_like: [post ids] } */
  if (Array.isArray(body.harper_like)) {
    const tok = await tokenFor('harper');
    const out: unknown[] = [];
    for (const id of body.harper_like as string[]) {
      try { await graph(`${id}/likes`, { access_token: tok }, 'POST'); out.push({ id, ok: true }); }
      catch (e) { out.push({ id, ok: false, error: (e as Error).message }); }
    }
    return json({ ok: true, liked: out });
  }

  /* Reply to comments as the Page. Only words Rob has OK'd go here:
     { reply: [{ page: 'reelintel'|'harper', comment_id, message }] }. */
  if (Array.isArray(body.reply)) {
    const done: unknown[] = [];
    for (const r of body.reply as any[]) {
      try {
        const tok = await tokenFor(String(r.page || 'reelintel'));
        const j = await graph(`${r.comment_id}/comments`, { access_token: tok, message: String(r.message || '').slice(0, 2000) }, 'POST');
        done.push({ comment_id: r.comment_id, ok: true, id: j.id });
      } catch (e) { done.push({ comment_id: r.comment_id, ok: false, error: (e as Error).message }); }
    }
    return json({ ok: true, replies: done });
  }

  if (body.check_pages) {
    const out: Record<string, string> = {};
    for (const page of Object.keys(PAGES)) {
      try { await tokenFor(page); out[page] = 'ok'; } catch (e) { out[page] = (e as Error).message; }
    }
    return json({ ok: true, pages: out });
  }

  // ---- what is due
  let q = db.from('marketing_posts').select('id, post_date, channel, body, image_url, image_urls, video_url, title, page')
    .eq('status', 'approved').in('channel', ['facebook_instagram', 'facebook']);
  q = body.post_id ? q.eq('id', String(body.post_id)) : q.lte('post_date', coastDay());
  const { data: due, error } = await q.order('post_date');
  if (error) return json({ error: error.message }, 500);
  if (body.dry_run) return json({ ok: true, day: coastDay(), would_post: (due || []).map((p) => ({ id: p.id, date: p.post_date, title: p.title, graphic: !!p.image_url })) });

  const results = [];
  for (const p of due || []) {
    try {
      const page = PAGES[p.page] ? p.page : 'reelintel';
      const pageToken = await tokenFor(page);
      const PAGE_ID = PAGES[page];
      /* Several photos (Rob, 2026-12-08): each is uploaded unpublished,
         then one feed post carries them all. One photo posts as before. */
      const photos: string[] = Array.isArray(p.image_urls) && p.image_urls.length ? p.image_urls : (p.image_url ? [p.image_url] : []);
      let r: any;
      if (p.video_url) {
        // A video post (Rob, 2026-12-09). Facebook fetches the file itself.
        r = await graph(`${PAGE_ID}/videos`, { file_url: p.video_url, description: p.body, access_token: pageToken }, 'POST');
      } else if (photos.length > 1) {
        const ids: string[] = [];
        for (const u of photos.slice(0, 10)) {
          const ph = await graph(`${PAGE_ID}/photos`, { url: u, published: 'false', access_token: pageToken }, 'POST');
          ids.push(ph.id);
        }
        const params: Record<string, string> = { message: p.body, access_token: pageToken };
        ids.forEach((id, i) => { params[`attached_media[${i}]`] = JSON.stringify({ media_fbid: id }); });
        r = await graph(`${PAGE_ID}/feed`, params, 'POST');
      } else if (photos.length === 1) {
        r = await graph(`${PAGE_ID}/photos`, { url: photos[0], caption: p.body, access_token: pageToken }, 'POST');
      } else {
        r = await graph(`${PAGE_ID}/feed`, { message: p.body, access_token: pageToken }, 'POST');
      }
      const postId = r.post_id || r.id;
      const url = `https://www.facebook.com/${postId}`;
      // Only an approved row becomes posted; a second run finds nothing to do.
      await db.from('marketing_posts').update({ status: 'posted', posted_url: url })
        .eq('id', p.id).eq('status', 'approved');
      // Harper likes every ReelIntel post (Rob, 2026-12-08). A failed like
      // never fails the post.
      let harperLiked: boolean | string = false;
      if (page === 'reelintel') {
        try { await graph(`${postId}/likes`, { access_token: await tokenFor('harper') }, 'POST'); harperLiked = true; }
        catch (e) { harperLiked = (e as Error).message; }
      }
      results.push({ id: p.id, title: p.title, page, ok: true, url, harper_liked: harperLiked });
    } catch (e) {
      results.push({ id: p.id, title: p.title, ok: false, error: (e as Error).message });
    }
  }
  return json({ ok: results.every((r) => r.ok), day: coastDay(), results });
});

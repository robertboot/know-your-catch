/* spotlight-upload — files the newsletter's featured catch.

   Rob drops a photo into a folder on his Mac; Robbie (docs/robbie.md)
   shrinks it and posts it here. This stores the picture in the public
   `newsletter` bucket and adds a row to newsletter_spotlight, which
   weekly-report-generate reads on Sunday evening and Monday morning.

   Nothing here sends anything. It only makes a photo available to the
   next edition.

   Auth: x-cron-secret must be ROBBIE_SECRET (Robbie's own key) or
   CRON_SECRET. No user session.

   Body, to file a photo:
     { image_b64, content_type: 'image/jpeg'|'image/png',
       headline, alt, body? }
   Body, to ask what the next edition has:
     { action: 'status' }  ->  { waiting: n, this_week: bool }

   Deploy: supabase functions deploy spotlight-upload --no-verify-jwt
*/
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const BUCKET = 'newsletter';
const MAX_BYTES = 1_500_000;   // an email image; Robbie shrinks to well under this
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

// The same Thursday-anchored week key the generator uses.
function weekStart(now = new Date()): string {
  const d = new Date(now);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - 4 + 7) % 7));
  return d.toISOString().slice(0, 10);
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const URL_ = Deno.env.get('SUPABASE_URL');
  const SR = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!URL_ || !SR) return json({ error: 'server_misconfigured' }, 500);
  const given = req.headers.get('x-cron-secret') || '';
  const robbie = Deno.env.get('ROBBIE_SECRET') || '';
  const cron = Deno.env.get('CRON_SECRET') || '';
  const ok = given.length >= 32 && (given === robbie || given === cron);
  if (!ok) return json({ error: 'forbidden' }, 403);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: 'bad_json' }, 400); }
  const db = createClient(URL_, SR, { auth: { persistSession: false } });
  const week = weekStart();

  if (body.action === 'status') {
    const { data, error } = await db.from('newsletter_spotlight')
      .select('id, used_week').or(`used_week.is.null,used_week.eq.${week}`);
    if (error) return json({ error: 'query_failed', detail: error.message }, 500);
    return json({ ok: true, week_start: week,
      waiting: (data || []).filter((r) => !r.used_week).length,
      this_week: (data || []).some((r) => r.used_week === week) });
  }

  const type = String(body.content_type || '');
  const headline = String(body.headline || '').trim().slice(0, 120);
  const alt = String(body.alt || headline).trim().slice(0, 200);
  const text = String(body.body || '').trim().slice(0, 400);
  if (!['image/jpeg', 'image/png'].includes(type)) return json({ error: 'bad_type', detail: type }, 400);
  if (!headline) return json({ error: 'missing_headline' }, 400);
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(String(body.image_b64 || '')), (c) => c.charCodeAt(0));
  } catch { return json({ error: 'bad_image' }, 400); }
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
  if (bytes.byteLength < 5_000 || bytes.byteLength > MAX_BYTES || !(isJpeg || isPng)) {
    return json({ error: 'bad_image', detail: `${bytes.byteLength} bytes` }, 400);
  }

  // "pb-spotlight" stays in the name: the health report looks for it to
  // say whether an edition carries its photo. A new name every time,
  // because mail clients cache images by address.
  const name = `pb-spotlight-${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}.${isJpeg ? 'jpg' : 'png'}`;
  const { error: upErr } = await db.storage.from(BUCKET).upload(name, bytes, {
    contentType: isJpeg ? 'image/jpeg' : 'image/png', upsert: false, cacheControl: '31536000',
  });
  if (upErr) return json({ error: 'upload_failed', detail: upErr.message }, 500);
  const image_url = `${URL_}/storage/v1/object/public/${BUCKET}/${name}`;
  const { data: row, error: insErr } = await db.from('newsletter_spotlight')
    .insert({ image_url, alt, headline, body: text }).select('id').single();
  if (insErr) return json({ error: 'insert_failed', detail: insErr.message }, 500);
  return json({ ok: true, id: row.id, image_url });
});

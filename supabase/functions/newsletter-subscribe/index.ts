/* newsletter-subscribe — sign up for the weekly email without an account.

   A Facebook post links to reelintel.ai/newsletter. The reader picks
   their water and leaves an address; they then get the Monday email for
   that water - the season openings and closings, the forecast - and
   nothing else. This function does the three things that page needs:

     POST { email, jurisdiction, ref }   ask to subscribe
     GET  ?confirm=<token>               the link in the confirmation email
     GET/POST ?unsubscribe=<token>       the link at the foot of every issue

   Nobody is subscribed by typing an address. They are mailed a link and
   are subscribed when they press it, so an address cannot be signed up
   by somebody else, and so mail providers see a list people asked to be
   on. The POST always answers the same way whether or not the address
   was already known: the form must not be a way to find out who reads
   ReelIntel.

   Public by design (verify_jwt = false). Writes with the service role.
   Secrets: RESEND_API_KEY.
*/
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const SITE = 'https://www.reelintel.ai';
const LINK = `${SITE}/api/newsletter`;           // vercel.json forwards this here
const FROM_ADDRESS = 'Harper Wells, ReelIntel <harper@reelintel.ai>';
const REPLY_TO = 'harper@reelintel.ai';
const WATERS: Record<string, string> = {
  al_state: 'Alabama', ms_state: 'Mississippi', la_state: 'Louisiana',
  tx_state: 'Texas', fl_state: 'Florida Gulf', fl_atlantic: 'Florida Atlantic',
};
const RESEND_AFTER_MS = 5 * 60 * 1000;   // one confirmation mail per address per five minutes

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json', ...cors } });
const go = (to: string) => new Response(null, { status: 302, headers: { Location: to, ...cors } });
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } });
  const url = new URL(req.url);

  const confirm = url.searchParams.get('confirm') || '';
  if (confirm) {
    if (!isUuid(confirm)) return go(`${SITE}/newsletter?done=badlink`);
    const { data: row } = await db.from('newsletter_subscribers')
      .select('id, jurisdiction_id, confirmed_at').eq('token', confirm).maybeSingle();
    if (!row) return go(`${SITE}/newsletter?done=badlink`);
    await db.from('newsletter_subscribers')
      .update({ confirmed_at: row.confirmed_at ?? new Date().toISOString(), unsubscribed_at: null })
      .eq('id', row.id);
    return go(`${SITE}/newsletter?done=confirmed&water=${row.jurisdiction_id}`);
  }

  const unsub = url.searchParams.get('unsubscribe') || '';
  if (unsub) {
    if (isUuid(unsub)) {
      await db.from('newsletter_subscribers')
        .update({ unsubscribed_at: new Date().toISOString() }).eq('token', unsub).is('unsubscribed_at', null);
    }
    // Mail apps press this themselves with a POST and want a plain yes.
    return req.method === 'POST' ? json({ ok: true }) : go(`${SITE}/newsletter?done=unsubscribed`);
  }

  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: 'bad_json' }, 400); }
  // A field no person can see. Something filled it in: say yes, do nothing.
  if (String(body.company || '')) return json({ ok: true });
  const email = String(body.email || '').trim().toLowerCase();
  const jid = String(body.jurisdiction || '');
  const ref = String(body.ref || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 40) || null;
  if (!/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 200) return json({ error: 'bad_email' }, 400);
  if (!WATERS[jid]) return json({ error: 'bad_water' }, 400);

  const { data: existing } = await db.from('newsletter_subscribers')
    .select('id, token, confirmed_at, unsubscribed_at, last_mail_at').ilike('email', email).maybeSingle();

  // Already on the list and happy: just move them to the water they picked.
  if (existing && existing.confirmed_at && !existing.unsubscribed_at) {
    await db.from('newsletter_subscribers').update({ jurisdiction_id: jid }).eq('id', existing.id);
    return json({ ok: true });
  }
  let token = existing?.token as string | undefined;
  if (existing) {
    const recent = existing.last_mail_at && Date.now() - Date.parse(existing.last_mail_at) < RESEND_AFTER_MS;
    await db.from('newsletter_subscribers')
      .update({ jurisdiction_id: jid, ref: ref ?? undefined, confirmed_at: null, unsubscribed_at: null }).eq('id', existing.id);
    if (recent) return json({ ok: true });
  } else {
    const { data: made, error } = await db.from('newsletter_subscribers')
      .insert({ email, jurisdiction_id: jid, ref }).select('token').single();
    if (error) return json({ ok: true });   // a race on the same address; the other request mails them
    token = made.token;
  }

  const KEY = Deno.env.get('RESEND_API_KEY');
  if (!KEY || !token) return json({ error: 'mail_not_configured' }, 500);
  const water = WATERS[jid];
  const link = `${LINK}?confirm=${token}`;
  const html = `<div style="font-family:-apple-system,Helvetica,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;color:#0b2233;">
    <h2 style="margin:0 0 12px;">One tap to confirm</h2>
    <p style="font-size:16px;line-height:1.5;">You asked for ReelIntel's weekly email for <b>${water}</b> waters: what opened, what closed, and the week's forecast, every Monday morning.</p>
    <p style="margin:24px 0;"><a href="${link}" style="background:#19d4f2;color:#06212f;font-weight:bold;text-decoration:none;padding:14px 24px;border-radius:10px;display:inline-block;">Yes, send me the ${water} alerts</a></p>
    <p style="font-size:13px;color:#5b6b78;line-height:1.5;">If you did not ask for this, do nothing and you will not hear from us again.</p>
  </div>`;
  const text = `You asked for ReelIntel's weekly email for ${water} waters.\n\nConfirm here:\n${link}\n\nIf you did not ask for this, do nothing and you will not hear from us again.`;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM_ADDRESS, reply_to: REPLY_TO, to: [email],
      subject: `Confirm your ${water} fishing alerts`, html, text }),
  });
  if (!res.ok) return json({ error: 'mail_failed' }, 502);
  await db.from('newsletter_subscribers').update({ last_mail_at: new Date().toISOString() }).eq('token', token);
  return json({ ok: true });
});

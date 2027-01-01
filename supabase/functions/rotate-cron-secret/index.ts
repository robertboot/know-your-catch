/* rotate-cron-secret — puts a new scheduler key into every pg_cron job.

   The scheduler's key (CRON_SECRET) lives in two places that must match:
   the functions' environment and the text of each cron job. Changing it
   by hand means reading it, and a key that has been read has been
   copied. This lets a script on Rob's Mac make a new key, hand it here
   and to `supabase secrets set`, and never show it to anyone:

       zsh ~/.robbie/reelintel/rotate-cron-secret.sh

   Auth: x-cron-secret must be ROBBIE_SECRET. Body: { new_secret } - 64
   hex characters. Returns how many jobs were rewritten.
*/
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';

const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const robbie = Deno.env.get('ROBBIE_SECRET') || '';
  const given = req.headers.get('x-cron-secret') || '';
  if (robbie.length < 32 || given !== robbie) return json({ error: 'forbidden' }, 403);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: 'bad_json' }, 400); }
  const next = String(body.new_secret || '');
  if (!/^[0-9a-f]{64}$/.test(next)) return json({ error: 'bad_secret_shape' }, 400);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } });
  const { data, error } = await db.rpc('rotate_cron_secret', { p_new: next });
  if (error) return json({ error: 'rotate_failed', detail: error.message }, 500);
  return json({ ok: true, jobs_rewritten: data });
});

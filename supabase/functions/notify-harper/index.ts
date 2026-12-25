/* notify-harper — wakes Harper with an instruction.

   Harper (the ReelIntel public face, a Grok Bot on Cursor) reads her
   assignments from issues in the private repo robertboot/reelintel-ops.
   Until 2026-12-03 she only looked at them once a weekday and passed them
   to her Chief of Staff, and an approved post sat unpublished for a day.
   She now has a routine, "ReelIntel instructions from Claude", started by
   a webhook: this function calls it, naming the issue, and she acts on it
   at once and comments on the issue with what she did.

   Harper no longer publishes Facebook posts: since 2026-12-03 the server
   does (publish-posts). Nothing sent through here is permission to
   publish anything.

   Auth: x-cron-secret = CRON_SECRET. Body: { issue: number, note?: string }
   Secret: HARPER_WEBHOOK_KEY (entered by Rob in the Supabase dashboard).
   Deploy with verify_jwt = false.
*/
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';

const WEBHOOK = 'https://api2.cursor.sh/automations/webhook/295cd9d8-3693-51f4-ac9e-37ff8489f2a8';
const REPO = 'robertboot/reelintel-ops';
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const CRON = Deno.env.get('CRON_SECRET') || '';
  if (!CRON || req.headers.get('x-cron-secret') !== CRON) return json({ error: 'forbidden' }, 403);
  const KEY = Deno.env.get('HARPER_WEBHOOK_KEY') || '';
  if (!KEY) return json({ error: 'HARPER_WEBHOOK_KEY is not set' }, 500);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: 'bad_json' }, 400); }
  const issue = Number(body.issue);
  if (!Number.isInteger(issue) || issue < 1) return json({ error: 'issue number required' }, 400);
  const note = String(body.note || '').slice(0, 1000);
  const message = `Open issue #${issue} in ${REPO} (https://github.com/${REPO}/issues/${issue}) and do what it says.`
    + (note ? ` ${note}` : '')
    + ' When done, comment on the issue with what you did and add the label harper:done.';
  const r = await fetch(WEBHOOK, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ message, repo: REPO, issue, url: `https://github.com/${REPO}/issues/${issue}` }),
  });
  const text = (await r.text()).slice(0, 500);
  return json({ ok: r.ok, status: r.status, reply: text }, r.ok ? 200 : 502);
});

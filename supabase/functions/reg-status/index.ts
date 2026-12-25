/* reg-status — is each season open TODAY, answered when it is asked.

   The public regulation pages are built ahead of time, so the "Open" or
   "Closed" printed in them is as old as the last build. On 2026-12-01
   the scheduled rebuild never ran and the Florida red snapper page said
   "Closed · opens December 1" on December 1. A rules page that is a day
   behind on opening day is the one thing this product cannot get wrong.

   So every page asks this function when it is opened and shows what it
   answers. The answer is worked out here, now, for the calendar day on
   the Gulf coast, by the app's own season reader (the generated
   _shared/season-logic.js) and the same row rules the pages are built
   with. Nothing here is cached longer than five minutes.

   Public and read-only (verify_jwt = false):
     GET ?j=fl_state            one water
     GET ?s=red_snapper         one fish, every water
     GET                        everything
   ->  { day: '2026-12-01', rows: [{ s, j, sector, status, opens }] }
*/
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
// deno-lint-ignore no-explicit-any
import * as logic from '../_shared/season-logic.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS' };

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const url = new URL(req.url);
  const j = (url.searchParams.get('j') || '').replace(/[^a-z_]/g, '');
  const s = (url.searchParams.get('s') || '').replace(/[^a-z0-9_]/g, '');
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    { auth: { persistSession: false } });
  let q = db.from('regulations')
    .select('species_id, jurisdiction_id, sector, season_text, bag_limit, notes')
    .eq('status', 'verified').limit(5000);
  if (j) q = q.eq('jurisdiction_id', j);
  if (s) q = q.eq('species_id', s);
  const { data, error } = await q;
  if (error) return new Response(JSON.stringify({ error: 'query_failed' }), { status: 500, headers: { 'Content-Type': 'application/json', ...cors } });
  const today = (logic as any).coastNow();
  const { rows } = (logic as any).statusRows(data || [], today);
  const pad = (n: number) => String(n).padStart(2, '0');
  const day = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
  return new Response(JSON.stringify({
    day, rows: rows.map((r: any) => ({ s: r.s, j: r.j, sector: r.sector, status: r.status, opens: r.opens })),
  }), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=300', ...cors } });
});

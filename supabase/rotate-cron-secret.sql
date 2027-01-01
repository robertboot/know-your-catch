-- Applied 2026-12-01. See supabase/functions/rotate-cron-secret/index.ts.
create or replace function public.rotate_cron_secret(p_new text)
returns integer
language plpgsql
security definer
set search_path = public, cron, pg_temp
as $$
declare r record; v_old text; n integer := 0;
begin
  if p_new !~ '^[0-9a-f]{64}$' then raise exception 'new key must be 64 hex characters'; end if;
  select (regexp_match(command, '[0-9a-f]{64}'))[1] into v_old
    from cron.job where command ilike '%x-cron-secret%' limit 1;
  if v_old is null then raise exception 'no current key found in cron.job'; end if;
  for r in select jobid, command from cron.job where position(v_old in command) > 0 loop
    perform cron.alter_job(r.jobid, command := replace(r.command, v_old, p_new));
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.rotate_cron_secret(text) from public, anon, authenticated;
grant execute on function public.rotate_cron_secret(text) to service_role;

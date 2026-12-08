-- Scheduled jobs that are switched off, for health-report and Robbie.
create or replace function public.health_jobs_off() returns table(jobname text, schedule text)
language sql security definer set search_path = '' stable as $$
  select j.jobname::text, j.schedule::text from cron.job j where not j.active order by 1
$$;
revoke all on function public.health_jobs_off() from public, anon, authenticated;
grant execute on function public.health_jobs_off() to service_role;

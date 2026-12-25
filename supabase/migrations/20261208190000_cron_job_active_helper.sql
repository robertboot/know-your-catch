-- Lets the daily-activity function say whether a scheduled job is switched on.
create or replace function public.cron_job_active(job text) returns boolean
language sql security definer set search_path = '' stable as $$
  select j.active from cron.job j where j.jobname = cron_job_active.job
$$;
revoke all on function public.cron_job_active(text) from public, anon, authenticated;
grant execute on function public.cron_job_active(text) to service_role;

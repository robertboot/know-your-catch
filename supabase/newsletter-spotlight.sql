-- The newsletter's featured catch, one row per photo.
-- Filed by the spotlight-upload function (Robbie, from Rob's Mac) and
-- read by weekly-report-generate. used_week is stamped the first time an
-- edition uses the photo, so it is not repeated the week after.
create table if not exists public.newsletter_spotlight (
  id         uuid primary key default gen_random_uuid(),
  image_url  text not null,
  alt        text not null,
  headline   text not null,
  body       text not null default '',
  used_week  date,
  created_at timestamptz not null default now()
);
alter table public.newsletter_spotlight enable row level security;
-- No policies: only the service role (the two functions) reads or writes.

insert into storage.buckets (id, name, public)
values ('newsletter', 'newsletter', true)
on conflict (id) do nothing;

-- A post can carry a video (Rob, 2026-12-09).
alter table public.marketing_posts add column if not exists video_url text;

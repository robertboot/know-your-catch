-- App-feature promotion posts (Rob, 2026-12-08).
alter table public.marketing_posts drop constraint marketing_posts_kind_check;
alter table public.marketing_posts add constraint marketing_posts_kind_check check (kind = any (array['season','keep','catch','app','other']));

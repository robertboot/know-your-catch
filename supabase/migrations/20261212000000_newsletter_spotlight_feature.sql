-- The newsletter's featured slot can carry an app feature instead of a PB (Rob, 2026-12-12).
alter table public.newsletter_spotlight add column if not exists label text, add column if not exists cta_text text, add column if not exists cta_href text;

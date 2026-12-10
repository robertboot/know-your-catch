-- Posts can carry several photos (Rob, 2026-12-08). image_url stays as the
-- first one for anything that still reads it.
alter table public.marketing_posts add column if not exists image_urls jsonb not null default '[]'::jsonb;
update public.marketing_posts set image_urls = jsonb_build_array(image_url) where image_url is not null and image_url <> '' and image_urls = '[]'::jsonb;

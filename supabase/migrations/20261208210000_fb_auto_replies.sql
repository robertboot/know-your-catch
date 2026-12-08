-- Replies the server posted by itself to simple Facebook comments
-- (congratulations, thanks, emojis). Rob, 2026-12-08: "auto-reply to the simple ones".
create table if not exists public.fb_auto_replies (
  id bigserial primary key,
  page text not null,
  comment_id text not null unique,
  comment text,
  reply text not null,
  reply_id text,
  created_at timestamptz not null default now()
);
alter table public.fb_auto_replies enable row level security;
create policy fb_auto_replies_admin_read on public.fb_auto_replies for select using (public.is_admin());

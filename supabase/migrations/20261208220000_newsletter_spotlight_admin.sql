-- The content calendar's yellow newsletter card adds the week's PB photo.
create policy newsletter_spotlight_admin_all on public.newsletter_spotlight for all using (public.is_admin()) with check (public.is_admin());

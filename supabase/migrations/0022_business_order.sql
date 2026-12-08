-- Migration 0022 (2026-11-12): a business's place among its organization's businesses.
--
-- Each business has a color in the app. It was first worked out from the id by chance, which gave two of
-- The owner's three businesses the same blue; then from the order of the businesses the signed-in person belongs
-- to, which would show two teammates different colors for the same business. A color has to be a fact about
-- the business, not about who is looking.
--
-- workspace_order answers, for each business asked about, how many businesses in its organization were
-- made before it (0 for the first). The app turns that number into a color. It is the same for everyone,
-- and adding a business never changes an older one's number. Like the other app functions, it is closed
-- to the browser: the web app calls it with the service role, and only for businesses it has already
-- checked the signed-in person belongs to.
create function workspace_order(p_ids uuid[]) returns table (id uuid, place integer)
language sql stable security definer set search_path = public as $$
  select w.id,
         (select count(*)::integer from workspaces o
           where o.org_id = w.org_id and (o.created_at, o.id) < (w.created_at, w.id)) as place
    from workspaces w
   where w.id = any(p_ids)
$$;

revoke all on function workspace_order(uuid[]) from public, anon, authenticated;
grant execute on function workspace_order(uuid[]) to service_role;

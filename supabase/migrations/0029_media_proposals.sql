-- Migration 0029 (2026-11-13): a photo or video proposed for posts, waiting for a person's yes.
--
-- The owner asked for a button that puts his uploaded videos on their scheduled posts. Putting a photo or video
-- on a post in a business that requires it records that a parent said yes for any child in it, which only
-- a person may confirm. So the desk (or Claude) records a proposal here: this video belongs on these
-- posts. The Library shows each proposed item with its posts, the consent box, and one button that applies
-- them all (apply_media_proposals), or one that drops them (dismiss_media_proposals).

create table media_proposals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  asset_id uuid not null references media_assets(id),
  post_id uuid not null references posts(id),
  proposed_by text not null default 'desk',
  created_at timestamptz not null default now(),
  unique (asset_id, post_id)
);
create index media_proposals_workspace on media_proposals (workspace_id, asset_id);
alter table media_proposals enable row level security;
alter table media_proposals force row level security;
create policy member_read on media_proposals for select to authenticated using (is_member(workspace_id));
grant select on media_proposals to authenticated;

-- Applies the proposals for one item on the posts the person was shown (p_post_ids): each gets it through
-- set_post_media, with the consent the person gave. A post that already has a photo or video keeps it and
-- is skipped. A post that can no longer take it (deleted, went out, posts itself) is skipped. Both drop
-- their proposal, since it will never apply. Any other error stops everything and changes nothing. Returns
-- how many posts got it and how many did not.
create function apply_media_proposals(p_actor uuid, p_workspace_id uuid, p_asset_id uuid, p_post_ids uuid[], p_child_ok boolean default false)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  r record;
  v_done integer := 0;
  v_skipped integer := 0;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  for r in select id, post_id from media_proposals
            where workspace_id = p_workspace_id and asset_id = p_asset_id and post_id = any(coalesce(p_post_ids, '{}'))
            order by created_at for update loop
    -- Lock the post first, so nothing can add a photo or video between this check and the change.
    perform 1 from posts where id = r.post_id for update;
    if exists (select 1 from post_media where post_id = r.post_id) then
      v_skipped := v_skipped + 1;
    else
      begin
        perform set_post_media(p_actor, p_workspace_id, r.post_id, array[p_asset_id], p_child_ok);
        v_done := v_done + 1;
      exception when others then
        -- Only a post that can no longer take it is skipped. Consent missing, or anything unexpected,
        -- stops everything, so nothing is half done and no proposal is lost.
        if sqlerrm not similar to '%(post_in_flight|unknown_post|posts_itself)%' then raise; end if;
        v_skipped := v_skipped + 1;
      end;
    end if;
    delete from media_proposals where id = r.id;
  end loop;
  return jsonb_build_object('applied', v_done, 'skipped', v_skipped);
end $$;

create function dismiss_media_proposals(p_actor uuid, p_workspace_id uuid, p_asset_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  n integer;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  delete from media_proposals where workspace_id = p_workspace_id and asset_id = p_asset_id;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function apply_media_proposals(uuid, uuid, uuid, uuid[], boolean) from public, anon, authenticated;
grant execute on function apply_media_proposals(uuid, uuid, uuid, uuid[], boolean) to service_role;
revoke all on function dismiss_media_proposals(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function dismiss_media_proposals(uuid, uuid, uuid) to service_role;

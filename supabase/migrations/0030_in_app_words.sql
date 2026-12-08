-- Migration 0030 (2026-11-13): change the words SentStamp shows for a post scheduled inside another app.
--
-- The owner changes captions in Instagram and the other apps, and wants SentStamp to show the same words. A post
-- scheduled in an app cannot be edited in SentStamp (migration 0026), and its accounts are cancelled here,
-- so update_post and revise_post refuse it. On 2026-11-13 the Pine Hill session had to write the new words
-- straight into the tables, which left no record. set_in_app_words is the supported way, for one account:
--
--   * if nothing else on the post is still going out from SentStamp, the post's own words change (so the
--     calendar and lists show them), and any other in-app account keeps the words it had;
--   * otherwise only that account's own wording changes, so the accounts SentStamp still reminds about
--     keep theirs.
--
-- It changes only what SentStamp shows; nothing is sent anywhere. Every change is in the audit log.
create function set_in_app_words(p_actor uuid, p_workspace_id uuid, p_target_id uuid, p_caption text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_caption text := trim(coalesce(p_caption, ''));
  v_post posts;
  t post_targets;
  o post_targets;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if v_caption = '' then raise exception 'empty_caption'; end if;
  if length(v_caption) > 10000 then raise exception 'caption_too_long'; end if;
  select p.* into v_post from posts p join post_targets pt on pt.post_id = p.id
   where pt.id = p_target_id and p.workspace_id = p_workspace_id and p.deleted_at is null for update of p;
  if not found then raise exception 'unknown_target'; end if;
  select * into t from post_targets where id = p_target_id for update;
  if t.status <> 'cancelled' or t.scheduled_in_app is null then raise exception 'not_in_app'; end if;

  if not exists (select 1 from post_targets where post_id = v_post.id and status <> 'cancelled') then
    -- Other in-app accounts that used the post's words keep them as their own.
    for o in select * from post_targets where post_id = v_post.id and id <> t.id and status = 'cancelled'
               and scheduled_in_app is not null and coalesce(overrides ->> 'caption', '') = '' for update loop
      update post_targets set overrides = coalesce(overrides, '{}'::jsonb) || jsonb_build_object('caption', v_post.base_caption) where id = o.id;
    end loop;
    update posts set base_caption = v_caption, content_version = content_version + 1, updated_at = engine_now() where id = v_post.id;
    update post_targets set overrides = coalesce(overrides, '{}'::jsonb) - 'caption' where id = t.id;
  else
    update post_targets set overrides = coalesce(overrides, '{}'::jsonb) || jsonb_build_object('caption', v_caption) where id = t.id;
    update posts set updated_at = engine_now() where id = v_post.id;
  end if;

  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, before, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.in_app_words', 'post_target', t.id,
      jsonb_build_object('caption_chars', length(coalesce(t.overrides ->> 'caption', v_post.base_caption))),
      jsonb_build_object('caption_chars', length(v_caption), 'app', t.scheduled_in_app)
    from workspaces w where w.id = p_workspace_id;
end $$;

revoke all on function set_in_app_words(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function set_in_app_words(uuid, uuid, uuid, text) to service_role;

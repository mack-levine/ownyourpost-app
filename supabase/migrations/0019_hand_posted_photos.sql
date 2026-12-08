-- Migration 0019 (2026-11-12): a hand-posted post with a photo no longer trips "needs a photo".
--
-- Found by clicking through the live site. The composer marks a post with photos as a photo post
-- (post_type feed_image or carousel) for every account, but create_post and revise_post wrote the photos'
-- details into post_targets.media only for accounts SentStamp posts to itself. The pre-flight check, half an
-- hour before the time, reads post_targets.media, saw none, and moved the post to "needs a look" with
-- "needs a photo or video" although the photo was there.
--
-- Now the photos' details are written for a hand-posted account too, whenever the row is a photo post, so
-- pre-flight checks the real photos (the same check the composer runs when the post is saved). A row left as
-- a plain text post, which is what the daily desk creates, keeps an empty list and is checked as text.
--
-- Done as a text replacement of the stored definitions so the rest of each function stays exactly as
-- migration 0017 wrote it.
do $do$
declare
  fn text;
  d text;
  n integer;
  a constant text := 'case when v_n > 0 and a.publish_mode <> ''assisted'' then v_renditions else ''[]''::jsonb end';
  b constant text := 'case when v_n > 0 and (a.publish_mode <> ''assisted'' or v_type <> ''text'') then v_renditions else ''[]''::jsonb end';
begin
  foreach fn in array array[
    'public.create_post(uuid,uuid,text,timestamptz,text,jsonb,uuid[],boolean,boolean)',
    'public.revise_post(uuid,uuid,uuid,text,timestamptz,jsonb,uuid[],boolean)'
  ] loop
    d := pg_get_functiondef(fn::regprocedure);
    n := (length(d) - length(replace(d, a, ''))) / length(a);
    if n <> (case when fn like 'public.create_post%' then 1 else 2 end) then
      raise exception '% is not as migration 0017 left it', fn;
    end if;
    execute replace(d, a, b);
  end loop;
end $do$;

-- Posts already waiting: give each hand-posted photo row its photos' details, in the post's photo order.
update post_targets t
   set media = r.renditions
  from (
    select pm.post_id,
           jsonb_agg(jsonb_build_object('assetId', m.id, 'specKey', 'original', 'url', '', 'mime', m.mime,
             'width', m.width, 'height', m.height, 'bytes', m.bytes) order by pm.position) as renditions
      from post_media pm join media_assets m on m.id = pm.asset_id
     group by pm.post_id
  ) r, social_accounts a
 where r.post_id = t.post_id and a.id = t.account_id and a.publish_mode = 'assisted'
   and t.post_type <> 'text' and t.media = '[]'::jsonb
   and t.status in ('draft', 'pending_approval', 'approved', 'scheduled', 'at_risk', 'awaiting_owner');

-- Posts this bug had already flagged: back on the schedule with the error cleared and pre-flight reset, so
-- the engine checks them again, now with their photos. Only rows flagged for this one reason, on a
-- hand-posted account, that now carry their photos. Their alerts are closed.
do $do$
declare
  r record;
begin
  for r in
    select t.id, t.attempt_generation
      from post_targets t join social_accounts a on a.id = t.account_id
     where t.status = 'at_risk' and t.last_error_code = 'preflight.media.too_few'
       and a.publish_mode = 'assisted' and t.media <> '[]'::jsonb
  loop
    if engine_update_target(r.id, jsonb_build_object('status', 'at_risk'), 'scheduled',
         jsonb_build_object('lastError', null, 'generation', r.attempt_generation + 1, 'preflightAt', null, 'alertedAt', null,
           'jobDueAt', null, 'leaseUntil', null, 'claimToken', null),
         'migration 0019: its photo is now seen; to be checked again', 'system', null) is not null then
      perform engine_resolve_alerts(jsonb_build_object('targetId', r.id));
    end if;
  end loop;
end $do$;

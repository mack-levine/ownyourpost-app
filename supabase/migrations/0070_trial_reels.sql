-- Migration 0070 (2026-12-17): Instagram trial reels.
-- A trial reel is shown to non-followers first (Meta's Content Publishing API, trial_params, added 2025-12-03).
-- The choice lives in post_targets.overrides.trialReel: 'manual' (the owner shares it to followers in the
-- Instagram app) or 'auto' (Instagram shares it if it performs well, graduation_strategy SS_PERFORMANCE).
-- It is saved in the same call as the post (create_post, revise_post), from each target's "trialReel" in
-- p_targets, so a post due at once never goes out without it. Only an Instagram Reel keeps it.
-- On revise_post, a target that leaves "trialReel" out (the API, the MCP connector) keeps what it had; null clears.
-- Both functions are changed as text, so the rest of each stays as it is live.

-- The trialReel override for one target of p_targets, or {} for a normal reel. p_had is the target's saved
-- overrides on an edit (null when it is new), kept when the caller leaves trialReel out.
create function trial_reel_override(p_platform text, p_type text, t jsonb, p_had jsonb) returns jsonb
language plpgsql immutable set search_path = public as $$
declare
  v text;
begin
  if t ? 'trialReel' then
    v := t ->> 'trialReel';
    if v is not null and v not in ('manual', 'auto') then raise exception 'bad_trial_mode'; end if;
  else
    v := p_had ->> 'trialReel';
  end if;
  if v is null or p_platform <> 'instagram' or p_type <> 'reel_short' then return '{}'::jsonb; end if;
  return jsonb_build_object('trialReel', v);
end $$;
revoke all on function trial_reel_override(text, text, jsonb, jsonb) from public, anon, authenticated;

do $do$
declare
  fn text;
  d text;
  marker text;
  n int;
begin
  -- create_post: new targets take the choice.
  fn := 'public.create_post(uuid,uuid,text,timestamp with time zone,text,jsonb,uuid[],boolean,boolean)';
  d := pg_get_functiondef(fn::regprocedure);
  marker := $x$values (v_post, a.id, v_status, v_type, v_overrides, p_scheduled_at,$x$;
  n := (length(d) - length(replace(d, marker, ''))) / length(marker);
  if n <> 1 then raise exception '% is not as expected', fn; end if;
  execute replace(d, marker,
    $x$values (v_post, a.id, v_status, v_type, v_overrides || trial_reel_override(a.platform::text, v_type, t, null), p_scheduled_at,$x$);

  -- revise_post: an added account takes the choice; a kept one takes it or keeps what it had.
  fn := 'public.revise_post(uuid,uuid,uuid,text,timestamp with time zone,jsonb,uuid[],boolean)';
  d := pg_get_functiondef(fn::regprocedure);
  marker := $x$values (p_post_id, a.id, 'draft', v_type, v_overrides, null,$x$;
  n := (length(d) - length(replace(d, marker, ''))) / length(marker);
  if n <> 1 then raise exception '% is not as expected (insert)', fn; end if;
  d := replace(d, marker, $x$values (p_post_id, a.id, 'draft', v_type, v_overrides || trial_reel_override(a.platform::text, v_type, t, null), null,$x$);
  marker := $x$update post_targets set post_type = v_type, overrides = v_overrides,$x$;
  n := (length(d) - length(replace(d, marker, ''))) / length(marker);
  if n <> 1 then raise exception '% is not as expected (update)', fn; end if;
  execute replace(d, marker,
    $x$update post_targets set post_type = v_type, overrides = v_overrides || trial_reel_override(a.platform::text, v_type, t, overrides),$x$);
end $do$;

-- A repeat copies a post's targets without trialReel, so its copies would go out to followers as normal reels.
-- Until repeats carry it, a trial reel never repeats: set_post_repeat refuses one, and no post of a repeat
-- (series_id set) can take trialReel, whichever function writes the target.
do $do$
declare
  fn constant text := 'public.set_post_repeat(uuid,uuid,uuid,jsonb,timestamp with time zone)';
  d text := pg_get_functiondef(fn::regprocedure);
  marker constant text := $x$  if exists (select 1 from slideshows where post_id = p_post_id) then raise exception 'repeat_slideshow'; end if;$x$;
begin
  if (length(d) - length(replace(d, marker, ''))) / length(marker) <> 1 then raise exception '% is not as expected', fn; end if;
  execute replace(d, marker, marker || $x$
  if exists (select 1 from post_targets where post_id = p_post_id and status <> 'cancelled' and overrides ? 'trialReel') then
    raise exception 'repeat_trial_reel';
  end if;$x$);
end $do$;

create function post_targets_trial_not_repeating() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.overrides ? 'trialReel' and exists (select 1 from posts where id = new.post_id and series_id is not null) then
    raise exception 'repeat_trial_reel';
  end if;
  return new;
end $$;
create trigger post_targets_trial_not_repeating before insert or update of overrides on post_targets
  for each row when (new.overrides ? 'trialReel') execute function post_targets_trial_not_repeating();

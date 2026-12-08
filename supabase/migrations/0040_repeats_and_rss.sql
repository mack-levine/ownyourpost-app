-- Migration 0040 (2026-12-02): repeating posts, and drafts from RSS feeds.
--
-- Repeating posts. A post can repeat every N days, weeks or months, until a date or for a number of posts.
-- Each repeat is an ordinary post made ahead of time by create_post, so the calendar, approvals, the
-- pre-flight check and the publishing engine treat it like any other post. Only a rolling window is made:
-- every repeat due in the next 14 days, and always at least 2 posts of the series still to come. An hourly
-- job keeps the window filled.
-- Repeats are made in the name of the person who last set the repeat up, so a repeat set up by someone
-- whose posts wait for approval waits for approval too, one by one. A repeat set up from a post that is
-- itself still waiting for approval makes every repeat wait for approval as well (post_series.hold), even
-- when the person who set it up could schedule directly: starting or changing a repeat never approves
-- anything.
-- Words with a "[Fill in: ...]" blank, in the main words or any account's own words, cannot repeat.
--   set_post_repeat   start a series from a post, or change it from any post in it
--   stop_post_repeat  stop it after a post; later repeats that have not gone out are deleted (restorable).
--                     A later repeat that must stay (part of it went out, is going out, or is scheduled in a
--                     platform's own app) loses every account that can still be cancelled.
-- Starting a stopped series again is a choice of its own, tied to the stop the person saw
-- (set_post_repeat's p_restart_stop), so a page left open from before a stop cannot restart it. A series that once had to wait for approval keeps waiting:
-- changing it never drops the hold. A repeat replaced by a change cannot be restored from Recently
-- deleted, since its slot is now filled by its replacement.
--   series_extend_all the hourly job; it never makes a second post for an account at a time the series
--                     already has one (one moved there by hand, or one scheduled in the platform's app)
--   create_repeating_post  the composer's "new post that repeats", once per form (post_submissions)
-- A repeat copies the words, accounts, each account's own wording, photos and label the post had when the
-- repeat was set up. Editing one repeat changes only that one; saving the repeat again from a post makes the
-- later repeats copy that post.
--
-- RSS feeds. A business adds a feed address and the accounts its drafts are for. Every 30 minutes the
-- database asks the app (/api/rss, with the runner secret) to read the feeds that are due. The app fetches
-- each one through safe-fetch, reads the items, and hands them to rss_record, which makes a draft (no time,
-- never scheduled) for each new item. The first read of a feed makes a draft from its newest item only; the
-- rest are noted as already seen, so adding a feed does not flood the calendar.
--
-- A post whose words still hold a "[Fill in: ...]" blank, in its main words or any account's own wording,
-- can be saved as a draft but cannot be given a time: the same rule migration 0037 applies to slideshows,
-- now for every post.

-- ---------- Blanks keep a post off the calendar ----------
create function post_blank_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.scheduled_at is not null and new.base_caption ~* '\[\s*fill in\s*:'
     and (tg_op = 'INSERT' or new.scheduled_at is distinct from old.scheduled_at or new.base_caption is distinct from old.base_caption) then
    raise exception 'has_blanks';
  end if;
  return new;
end $$;
create trigger posts_blank_guard before insert or update on posts
  for each row execute function post_blank_guard();
revoke all on function post_blank_guard() from public, anon, authenticated;

-- The same for each account row: a row on the calendar cannot carry a blank in the words it will post, its
-- own wording or, when it has none, the post's. The check runs when the save commits, on the row as it ends
-- up, so a save that moves a post to drafts and adds a blank in the same go (revise_post writes the words
-- before update_post clears the time) is fine. It runs after any insert, and after an update that changes
-- the time, the account's own words or moves the row onto the calendar (approved or scheduled: approval,
-- scheduling, a retry, a recheck that clears at_risk), so a row saved with a blank before this rule existed
-- cannot be approved, retried or brought back with it either. The engine's own moves (publishing and on)
-- do not run it.
create function target_blank_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  t post_targets;
  v_words text;
begin
  select * into t from post_targets where id = new.id;
  if not found or t.due_at is null or t.status = 'cancelled' then return null; end if;
  select coalesce(nullif(t.overrides ->> 'caption', ''), p.base_caption, '') into v_words from posts p where p.id = t.post_id;
  if v_words ~* '\[\s*fill in\s*:' then raise exception 'has_blanks'; end if;
  return null;
end $$;
create constraint trigger post_targets_blank_guard_new after insert on post_targets
  deferrable initially deferred for each row execute function target_blank_guard();
create constraint trigger post_targets_blank_guard after update on post_targets
  deferrable initially deferred for each row
  when (new.due_at is distinct from old.due_at
        or (new.overrides ->> 'caption') is distinct from (old.overrides ->> 'caption')
        or (new.status in ('approved', 'scheduled') and old.status is distinct from new.status))
  execute function target_blank_guard();
revoke all on function target_blank_guard() from public, anon, authenticated;

-- ---------- Repeating posts ----------
create table post_series (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  frequency text not null check (frequency in ('daily', 'weekly', 'monthly')),
  every integer not null default 1 check (every between 1 and 90),
  until_date date,                                  -- last day a repeat may fall on, in tz
  max_count integer check (max_count between 2 and 366),  -- posts in the series, the first one included
  tz text not null,
  anchor_at timestamptz not null,                   -- the post the rule counts from (k = 0)
  next_k integer not null default 1,                -- the next step after the anchor to make
  made integer not null default 1,                  -- posts in the series so far, toward max_count
  last_index integer not null default 0,            -- highest posts.series_index handed out
  caption text not null,
  targets jsonb not null,                           -- [{accountId, postType, caption?}] as create_post takes them
  media uuid[] not null default '{}',
  label text,
  hold boolean not null default false,              -- every repeat waits for approval (set up from a waiting post)
  set_by uuid not null,                             -- repeats are made in this person's name
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  stopped_at timestamptz,
  stopped_by uuid,
  paused_at timestamptz,                            -- a repeat could not be made; saving the repeat again resumes
  paused_reason text,
  check (until_date is not null or max_count is not null),
  check (frequency <> 'weekly' or every <= 12),
  check (frequency <> 'monthly' or every <= 12)
);
create index post_series_live_idx on post_series (workspace_id) where stopped_at is null;

alter table posts add column series_id uuid references post_series(id);
alter table posts add column series_index integer;
alter table posts add column series_replaced_at timestamptz;   -- replaced when the series changed; never restored
create unique index posts_series_idx on posts (series_id, series_index) where series_id is not null;

alter table post_series enable row level security;
alter table post_series force row level security;
create policy member_read on post_series for select to authenticated using (is_member(workspace_id));
grant select on post_series to authenticated;

-- One row per saved "new repeating post" form, keyed by a value the form carries, so sending the same form
-- twice (a lost redirect, then a resubmit) opens the first post instead of making a second series.
create table post_submissions (
  workspace_id uuid not null references workspaces(id),
  submission_key uuid not null,
  post_id uuid references posts(id),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, submission_key)
);
alter table post_submissions enable row level security;
alter table post_submissions force row level security;
create policy member_read on post_submissions for select to authenticated using (is_member(workspace_id));
grant select on post_submissions to authenticated;

-- The moment of step k: the anchor's wall-clock time in tz, moved by whole days or months, so a 9:00 post
-- stays at 9:00 across daylight-saving changes. Months are counted from the anchor, so a series on the
-- 31st falls on the last day of shorter months and returns to the 31st after.
create function series_occurrence(p_frequency text, p_every integer, p_anchor timestamptz, p_tz text, p_k integer) returns timestamptz
language sql stable set search_path = public as $$
  select ((p_anchor at time zone p_tz) + case p_frequency
      when 'monthly' then make_interval(months => p_k * p_every)
      when 'weekly' then make_interval(days => 7 * p_k * p_every)
      else make_interval(days => p_k * p_every) end) at time zone p_tz
$$;

-- A repeat's slot is its post's time (posts.scheduled_at): what a person sets with a move, an edit or
-- set_in_app_time. The engine's own waits for a platform's limits change only an account row's due_at,
-- never the slot, so they are not checked here.
-- True when this series already has a post at this time with this account on it, other than p_except: one
-- that is live with the account not cancelled, or any, deleted or not, whose copy for the account is
-- scheduled in the platform's own app (migration 0023), which goes out from there whatever happens here.
create function series_slot_taken(p_series_id uuid, p_account_id uuid, p_at timestamptz, p_except uuid default null) returns boolean
language sql stable set search_path = public as $$
  select exists (select 1 from posts p join post_targets t on t.post_id = p.id
    where p.series_id = p_series_id and t.account_id = p_account_id and p.scheduled_at = p_at
      and p.id is distinct from p_except
      and ((p.deleted_at is null and t.status <> 'cancelled') or t.scheduled_in_app is not null))
$$;
revoke all on function series_slot_taken(uuid, uuid, timestamptz, uuid) from public, anon, authenticated;

-- One repeat per account per slot, checked when a save commits, on the rows as they end up, so it does not
-- matter in which order a save writes them (revise_post adds an account before update_post moves the
-- time). It runs for a post whose time changes, that comes back from Recently deleted or joins a series,
-- and for an account row that is added, comes back from cancelled or is marked as scheduled in an app.
-- Checks on one series take turns on a transaction-scoped advisory lock taken at that moment, after every
-- row lock the save holds, so each sees what the one before it committed and none waits while holding it.
-- The hourly job takes the same lock before it picks slots (series_extend).
create function series_slot_check() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_post_id uuid;
  p posts;
begin
  if tg_table_name = 'posts' then v_post_id := new.id; else v_post_id := new.post_id; end if;
  select * into p from posts where id = v_post_id;
  if not found or p.series_id is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('series/' || p.series_id::text, 40));
  -- Read again after the lock: a save that committed while this one waited may have moved this post.
  select * into p from posts where id = v_post_id;
  if p.series_id is null or p.scheduled_at is null then return null; end if;
  if exists (select 1 from post_targets t
             where t.post_id = p.id
               and ((p.deleted_at is null and t.status <> 'cancelled') or t.scheduled_in_app is not null)
               and series_slot_taken(p.series_id, t.account_id, p.scheduled_at, p.id)) then
    raise exception 'repeat_slot_taken';
  end if;
  return null;
end $$;
create constraint trigger posts_series_slot after update on posts deferrable initially deferred for each row
  when (new.series_id is not null and (new.scheduled_at is distinct from old.scheduled_at
        or new.series_id is distinct from old.series_id or (old.deleted_at is not null and new.deleted_at is null)))
  execute function series_slot_check();
create constraint trigger post_targets_series_slot_new after insert on post_targets deferrable initially deferred
  for each row execute function series_slot_check();
create constraint trigger post_targets_series_slot after update on post_targets deferrable initially deferred for each row
  when ((old.status = 'cancelled' and new.status <> 'cancelled') or new.scheduled_in_app is distinct from old.scheduled_in_app)
  execute function series_slot_check();
revoke all on function series_slot_check() from public, anon, authenticated;

-- Fills the window for one series. Makes each repeat with create_post in set_by's name; a step whose time
-- has already passed (the job was down) is skipped. The first repeat that cannot be made pauses the series
-- with create_post's reason, and nothing after it is made. Returns how many posts it made.
create function series_extend(p_series_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  s post_series;
  v_at timestamptz;
  v_post uuid;
  v_ahead integer;
  v_targets jsonb;
  n integer := 0;
  steps integer := 0;
begin
  select * into s from post_series where id = p_series_id for update;
  if not found or s.stopped_at is not null or s.paused_at is not null then return 0; end if;
  -- Lock every post of the series, deleted ones too, so a move or restore in progress (reschedule_post,
  -- revise_post and restore_post lock the post first) finishes before the slots are picked and is seen.
  -- Series, then posts: the order set_post_repeat and stop_post_repeat use. Then the series' slot-check
  -- turn (series_slot_check), held to commit, so a save that commits meanwhile checks against these posts.
  perform 1 from posts where series_id = s.id order by id for update;
  perform pg_advisory_xact_lock(hashtextextended('series/' || s.id::text, 40));
  select count(*) into v_ahead from posts where series_id = s.id and deleted_at is null and scheduled_at > engine_now();

  loop
    exit when n >= 40 or steps >= 2000;
    exit when s.max_count is not null and s.made >= s.max_count;
    v_at := series_occurrence(s.frequency, s.every, s.anchor_at, s.tz, s.next_k);
    exit when s.until_date is not null and (v_at at time zone s.tz)::date > s.until_date;
    exit when v_at > engine_now() + interval '14 days' and v_ahead >= 2;
    exit when v_at > engine_now() + interval '400 days';
    steps := steps + 1;
    s.next_k := s.next_k + 1;
    continue when v_at <= engine_now() + interval '2 minutes';
    begin
      -- The same blank check the account rows get at commit, made here on this series' own words, so a refusal
      -- pauses this series instead of failing the whole wake (set_post_repeat refuses blanks, so this is a backstop).
      if coalesce(s.caption, '') ~* '\[\s*fill in\s*:' or exists (select 1 from jsonb_array_elements(s.targets) e
           where coalesce(e ->> 'caption', '') ~* '\[\s*fill in\s*:') then
        raise exception 'has_blanks';
      end if;
      -- An account that already has a post of this series at this time (one moved here by hand, or one
      -- scheduled in the platform's own app) is left out, so the slot is never posted twice.
      select jsonb_agg(e order by ord) into v_targets
        from jsonb_array_elements(s.targets) with ordinality as x(e, ord)
        where not series_slot_taken(s.id, (e ->> 'accountId')::uuid, v_at);
      if v_targets is null then
        continue;   -- every account already has this slot: nothing to make, and nothing more counted
      end if;
      v_post := create_post(s.set_by, s.workspace_id, s.caption, v_at, s.tz, v_targets, s.media, false, s.hold);
      update posts set series_id = s.id, series_index = s.last_index + 1, campaign = s.label where id = v_post;
    exception when others then
      update post_series set next_k = s.next_k - 1, made = s.made, last_index = s.last_index,
        paused_at = engine_now(), paused_reason = left(sqlerrm, 200), updated_at = engine_now()
        where id = s.id;
      return n;
    end;
    s.made := s.made + 1;
    s.last_index := s.last_index + 1;
    n := n + 1;
    v_ahead := v_ahead + 1;
  end loop;

  update post_series set next_k = s.next_k, made = s.made, last_index = s.last_index, updated_at = engine_now() where id = s.id;
  return n;
end $$;

-- A repeat that has to stay: part of it went out, is going out, or is scheduled in a platform's own app
-- (migration 0023).
create function series_post_kept(p_post_id uuid) returns boolean
language sql stable set search_path = public as $$
  select exists (select 1 from post_targets where post_id = p_post_id
    and (status in ('published', 'publishing', 'outcome_unknown', 'platform_processing')
         or (status = 'cancelled' and scheduled_in_app is not null)))
$$;

-- Clears the series after p_index, in one locked pass. First every later post is locked, deleted ones
-- included, then their accounts, so nothing can start going out, be marked as scheduled in another app, or
-- be restored while this runs. Posts before accounts is the order delete_post, restore_post and the other
-- actions people take use. The publishing engine takes the other order (a target moves, then
-- engine_refresh_post_status updates its post), as it already does against delete_post; if the two ever
-- meet on one post, Postgres cancels one of them and the person is asked to try again.
-- A post with nothing kept is deleted (delete_post: cancelled, off the calendar). A post that
-- must stay (series_post_kept) either stops the whole change (p_replacing: the new rule would make a second
-- post for its slot) or, when stopping, loses every account that can still be cancelled, so an automatic
-- account cannot still post it. With p_replacing, every later post that is deleted, now or earlier, is
-- marked as replaced so restore_post will not put it back beside its replacement. Returns how many posts it
-- deleted or cut back.
create function series_drop_after(p_actor uuid, p_workspace_id uuid, p_series_id uuid, p_index integer, p_replacing boolean) returns integer
language plpgsql security definer set search_path = public as $$
declare
  p record;
  cur post_targets;
  v_cut integer;
  n integer := 0;
  v_anchor posts;
  v_later uuid[];
begin
  -- Every post of the series is locked first, so a reschedule cannot slip in between reading the times and
  -- acting on them. When stopping, "later" means later on the calendar than this post: a repeat moved past it
  -- counts, and one moved before it does not. When the rule is changed (p_replacing), every repeat after this one
  -- in the series also goes, since the new rule makes those places again; one moved past this post goes too.
  -- A post with no time (or an anchor with none) falls back to its place in the series.
  perform 1 from posts where series_id = p_series_id order by id for update;
  select * into v_anchor from posts where series_id = p_series_id and series_index = p_index;
  select coalesce(array_agg(id), '{}') into v_later from posts
    where series_id = p_series_id and series_index <> p_index
      and ((p_replacing and series_index > p_index)
           or case when v_anchor.scheduled_at is not null and scheduled_at is not null
                   then scheduled_at > v_anchor.scheduled_at
                   else series_index > p_index end);
  perform 1 from post_targets t where t.post_id = any(v_later) order by t.id for update;
  -- A later repeat that is going out right now could be tried again after the stop. Ask for a moment instead.
  if exists (select 1 from post_targets where post_id = any(v_later)
             and status in ('publishing', 'outcome_unknown', 'platform_processing')) then
    raise exception 'post_in_flight';
  end if;
  for p in select id, deleted_at from posts where id = any(v_later)
           order by series_index loop
    if p.deleted_at is not null then
      -- Already deleted, but a copy scheduled in the platform's own app still goes out from there: a new
      -- rule would make a second post for its slot.
      if p_replacing and series_post_kept(p.id) then raise exception 'repeat_later_kept'; end if;
      continue;
    end if;
    if series_post_kept(p.id) then
      if p_replacing then raise exception 'repeat_later_kept'; end if;
      v_cut := 0;
      for cur in select * from post_targets where post_id = p.id
                 and status not in ('cancelled', 'published', 'publishing', 'outcome_unknown', 'platform_processing') loop
        if not move_target(cur.id, 'cancelled', '{}'::jsonb, 'repeat stopped', p_actor) then raise exception 'post_changed'; end if;
        perform engine_resolve_alerts(jsonb_build_object('targetId', cur.id));
        v_cut := v_cut + 1;
      end loop;
      if v_cut > 0 then
        perform engine_refresh_post_status(p.id);
        n := n + 1;
      end if;
      continue;
    end if;
    perform delete_post(p_actor, p_workspace_id, p.id);
    n := n + 1;
  end loop;
  if p_replacing then
    update posts set series_replaced_at = coalesce(series_replaced_at, engine_now())
      where id = any(v_later) and deleted_at is not null;
  end if;
  return n;
end $$;

-- p_rule: {frequency: daily|weekly|monthly, every: 1.., until: 'YYYY-MM-DD' | null, count: 2.. | null}.
-- On a post with no series, starts one with that post first. On a post already in a series, changes the
-- series from that post on: later repeats that have not gone out are deleted and made again from this
-- post's words and the new rule. A stopped series starts again only when p_restart_stop is the stopped_at
-- of the stop the person saw, so a form opened before a newer stop cannot undo it. Returns the series id.
create function set_post_repeat(p_actor uuid, p_workspace_id uuid, p_post_id uuid, p_rule jsonb, p_restart_stop timestamptz default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_post posts;
  v_freq text := p_rule ->> 'frequency';
  v_every integer;
  v_until date;
  v_count integer;
  v_tz text;
  v_targets jsonb;
  v_media uuid[];
  v_hold boolean;
  v_series uuid;
  s post_series;
  v_made integer;
  v_dropped integer := 0;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if jsonb_typeof(p_rule) <> 'object' or v_freq is null or v_freq not in ('daily', 'weekly', 'monthly') then raise exception 'bad_repeat'; end if;
  begin
    v_every := coalesce((p_rule ->> 'every')::integer, 1);
    v_until := (p_rule ->> 'until')::date;
    v_count := (p_rule ->> 'count')::integer;
  exception when others then
    raise exception 'bad_repeat';
  end;
  if v_every < 1 or (v_freq = 'daily' and v_every > 90) or (v_freq <> 'daily' and v_every > 12) then raise exception 'bad_repeat'; end if;
  if (v_until is null) = (v_count is null) then raise exception 'repeat_needs_end'; end if;
  if v_count is not null and (v_count < 2 or v_count > 366) then raise exception 'bad_repeat_count'; end if;

  -- Locks are taken series first, then posts, the same order stop_post_repeat and series_extend use.
  select * into v_post from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null;
  if not found then raise exception 'unknown_post'; end if;
  if v_post.series_id is not null then
    select * into s from post_series where id = v_post.series_id for update;
  end if;
  select * into v_post from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null for update;
  if not found then raise exception 'unknown_post'; end if;
  -- Someone else started a repeat from this post in the meantime.
  if v_post.series_id is not null and s.id is distinct from v_post.series_id then raise exception 'post_changed'; end if;
  if v_post.scheduled_at is null then raise exception 'repeat_needs_time'; end if;
  if exists (select 1 from slideshows where post_id = p_post_id) then raise exception 'repeat_slideshow'; end if;
  v_tz := coalesce(v_post.scheduled_tz, (select timezone from workspaces where id = p_workspace_id));
  if v_until is not null and (v_until < (v_post.scheduled_at at time zone v_tz)::date
                               or v_until > (v_post.scheduled_at at time zone v_tz)::date + 731) then
    raise exception 'bad_repeat_until';
  end if;

  select jsonb_agg(jsonb_strip_nulls(jsonb_build_object('accountId', t.account_id, 'postType', t.post_type,
           'caption', nullif(t.overrides ->> 'caption', ''))) order by t.id)
    into v_targets
    from post_targets t where t.post_id = p_post_id and t.status <> 'cancelled';
  if v_targets is null then raise exception 'post_cancelled'; end if;
  if v_post.base_caption ~* '\[\s*fill in\s*:' or exists (select 1 from jsonb_array_elements(v_targets) t
       where coalesce(t ->> 'caption', '') ~* '\[\s*fill in\s*:') then
    raise exception 'has_blanks';
  end if;
  -- The series waits for approval if this post is still waiting, or if this person's posts wait for approval.
  -- Either way the hold is kept for good (below), so a later change by someone who schedules directly does
  -- not let the repeats skip the approval they were set up with.
  v_hold := exists (select 1 from post_targets where post_id = p_post_id and status = 'pending_approval')
            or not schedules_directly(v_role, p_workspace_id);
  select coalesce(array_agg(asset_id order by position), '{}') into v_media from post_media where post_id = p_post_id;

  if v_post.series_id is null then
    insert into post_series (workspace_id, frequency, every, until_date, max_count, tz, anchor_at, caption, targets, media, label, hold, set_by)
      values (p_workspace_id, v_freq, v_every, v_until, v_count, v_tz, v_post.scheduled_at, v_post.base_caption,
        v_targets, v_media, v_post.campaign, v_hold, p_actor)
      returning id into v_series;
    update posts set series_id = v_series, series_index = 0 where id = p_post_id;
  else
    v_series := v_post.series_id;
    -- Stopped while this page was open: starting it again has to be chosen, not a side effect of saving.
    if s.stopped_at is not null and p_restart_stop is distinct from s.stopped_at then raise exception 'repeat_stopped'; end if;
    -- A "Start it again" form whose stop was already undone by someone else: their restart stands.
    if s.stopped_at is null and p_restart_stop is not null then raise exception 'repeat_restarted'; end if;
    -- Once the series had to wait for approval, it keeps waiting.
    v_hold := v_hold or s.hold;
    -- A later repeat that is going out or is scheduled in another app stops the change (repeat_later_kept):
    -- the new rule would make a second post for its slot. Decided inside the same locked pass.
    v_dropped := series_drop_after(p_actor, p_workspace_id, v_series, v_post.series_index, true);
    select count(*) into v_made from posts where series_id = v_series and series_index <= v_post.series_index and deleted_at is null;
    update post_series set frequency = v_freq, every = v_every, until_date = v_until, max_count = v_count, tz = v_tz,
      anchor_at = v_post.scheduled_at, next_k = 1, made = v_made, caption = v_post.base_caption, targets = v_targets,
      media = v_media, label = v_post.campaign, hold = v_hold, set_by = p_actor, stopped_at = null, stopped_by = null,
      paused_at = null, paused_reason = null, updated_at = engine_now()
      where id = v_series;
  end if;

  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.repeat', 'post', p_post_id,
      jsonb_build_object('series', v_series, 'frequency', v_freq, 'every', v_every, 'until', v_until, 'count', v_count, 'replaced', v_dropped,
        'restart', case when p_restart_stop is not null and s.stopped_at is not null then true end)
    from workspaces w where w.id = p_workspace_id;

  perform series_extend(v_series);
  return v_series;
end $$;

-- Stops a series after p_post_id: no more repeats are made, and the later ones that have not gone out are
-- deleted (restorable from Recently deleted). Returns how many were deleted.
create function stop_post_repeat(p_actor uuid, p_workspace_id uuid, p_post_id uuid) returns integer
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_post posts;
  n integer;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  select * into v_post from posts where id = p_post_id and workspace_id = p_workspace_id and deleted_at is null;
  if not found then raise exception 'unknown_post'; end if;
  if v_post.series_id is null then raise exception 'not_repeating'; end if;
  perform 1 from post_series where id = v_post.series_id for update;
  -- Someone may have changed the series (and deleted this post) while this page was open.
  if not exists (select 1 from posts where id = p_post_id and deleted_at is null) then raise exception 'unknown_post'; end if;
  update post_series set stopped_at = engine_now(), stopped_by = p_actor, updated_at = engine_now() where id = v_post.series_id;
  n := series_drop_after(p_actor, p_workspace_id, v_post.series_id, v_post.series_index, false);
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'post.repeat_stop', 'post', p_post_id,
      jsonb_build_object('series', v_post.series_id, 'cleared', n)   -- later repeats deleted or cut back to what stays
    from workspaces w where w.id = p_workspace_id;
  return n;
end $$;

create function series_extend_all() returns integer
language plpgsql security definer set search_path = public as $$
declare
  r record;
  n integer := 0;
begin
  for r in select id from post_series where stopped_at is null and paused_at is null order by updated_at limit 500 loop
    n := n + series_extend(r.id);
  end loop;
  return n;
end $$;

-- The composer's "new post that repeats": the post, its label and its repeat, once per form. p_key is the
-- value the form was opened with; sending it again returns the post the first send made (again: true)
-- instead of making a second post and series. Two sends at once queue on the key, and the second gets the
-- first's post. As before, the post is kept even when its repeat cannot be set up (repeated: false, with
-- the reason), and the post page offers the repeat again.
create function create_repeating_post(
  p_actor uuid, p_workspace_id uuid, p_key uuid, p_caption text, p_scheduled_at timestamptz, p_tz text,
  p_targets jsonb, p_media uuid[], p_child_ok boolean, p_label text, p_rule jsonb, p_alts jsonb default '[]'
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_post uuid;
  v_by uuid;
  v_error text;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if p_key is null then raise exception 'bad_submission'; end if;
  insert into post_submissions (workspace_id, submission_key, created_by) values (p_workspace_id, p_key, p_actor)
    on conflict do nothing;
  if not found then
    select post_id, created_by into v_post, v_by from post_submissions
      where workspace_id = p_workspace_id and submission_key = p_key;
    if v_by is distinct from p_actor or v_post is null then raise exception 'bad_submission'; end if;
    return jsonb_build_object('postId', v_post, 'again', true,
      'repeated', exists (select 1 from posts where id = v_post and series_id is not null));
  end if;

  -- Photo descriptions typed in the form ([{id, alt}]), saved only by the send that makes the post, and
  -- before it, since a post that publishes itself takes each description from its photo when it is saved.
  perform set_media_alt(p_actor, p_workspace_id, (a ->> 'id')::uuid, a ->> 'alt')
    from jsonb_array_elements(coalesce(p_alts, '[]'::jsonb)) a;
  v_post := create_post(p_actor, p_workspace_id, p_caption, p_scheduled_at, p_tz, p_targets, coalesce(p_media, '{}'), p_child_ok, false);
  update post_submissions set post_id = v_post where workspace_id = p_workspace_id and submission_key = p_key;
  if nullif(trim(coalesce(p_label, '')), '') is not null then
    begin
      perform set_post_label(p_actor, p_workspace_id, v_post, p_label);
    exception when others then
      null;   -- a label that cannot be set leaves the post unlabelled, as the composer always has
    end;
  end if;
  begin
    perform set_post_repeat(p_actor, p_workspace_id, v_post, p_rule);
  exception when others then
    v_error := left(sqlerrm, 200);
  end;
  return jsonb_build_object('postId', v_post, 'again', false, 'repeated', v_error is null, 'error', v_error);
end $$;

revoke all on function series_occurrence(text, integer, timestamptz, text, integer) from public, anon, authenticated;
revoke all on function series_extend(uuid) from public, anon, authenticated;
revoke all on function series_post_kept(uuid) from public, anon, authenticated;
revoke all on function series_drop_after(uuid, uuid, uuid, integer, boolean) from public, anon, authenticated;
revoke all on function set_post_repeat(uuid, uuid, uuid, jsonb, timestamptz) from public, anon, authenticated;
revoke all on function stop_post_repeat(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function series_extend_all() from public, anon, authenticated;
revoke all on function create_repeating_post(uuid, uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean, text, jsonb, jsonb) from public, anon, authenticated;
grant execute on function create_repeating_post(uuid, uuid, uuid, text, timestamptz, text, jsonb, uuid[], boolean, text, jsonb, jsonb) to service_role;
grant execute on function series_occurrence(text, integer, timestamptz, text, integer) to service_role;
grant execute on function set_post_repeat(uuid, uuid, uuid, jsonb, timestamptz) to service_role;
grant execute on function stop_post_repeat(uuid, uuid, uuid) to service_role;
grant execute on function series_extend_all() to service_role;

-- A repeat replaced when its series changed stays deleted: restore_post (migration 0021) refuses it with
-- 'replaced_by_repeat', since putting it back would post twice in one slot.
do $do$
declare
  d text;
  fn constant text := 'public.restore_post(uuid,uuid,uuid)';
  gate_a constant text := 'if not found then raise exception ''unknown_post''; end if;
  v_direct :=';
  gate_b constant text := 'if not found then raise exception ''unknown_post''; end if;
  if v_post.series_replaced_at is not null then raise exception ''replaced_by_repeat''; end if;
  v_direct :=';
begin
  d := pg_get_functiondef(fn::regprocedure);
  if (length(d) - length(replace(d, gate_a, ''))) / length(gate_a) <> 1 then
    raise exception '% is not as migration 0021 left it', fn;
  end if;
  execute replace(d, gate_a, gate_b);
end $do$;

-- ---------- RSS feeds ----------
create table rss_feeds (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  url text not null check (url ~ '^https?://' and length(url) <= 2000),
  title text,                                       -- the feed's own title, once read
  account_ids uuid[] not null,                      -- the accounts its drafts are for
  added_by uuid not null,                           -- drafts are made in this person's name
  added_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid,
  checked_at timestamptz,
  ok_at timestamptz,
  last_error text,
  failures integer not null default 0,
  next_check_at timestamptz not null default now()
);
create unique index rss_feeds_url_idx on rss_feeds (workspace_id, url) where removed_at is null;
create index rss_feeds_due_idx on rss_feeds (next_check_at) where removed_at is null;

create table rss_items (
  id uuid primary key default gen_random_uuid(),
  feed_id uuid not null references rss_feeds(id),
  workspace_id uuid not null references workspaces(id),
  item_key text not null check (length(item_key) <= 2000),
  title text not null,
  link text,
  published_at timestamptz,
  post_id uuid references posts(id),               -- the draft made from it; null for items seen at the first read
  seen_at timestamptz not null default now(),
  unique (feed_id, item_key)
);
create index rss_items_post_idx on rss_items (post_id) where post_id is not null;

alter table rss_feeds enable row level security;
alter table rss_feeds force row level security;
alter table rss_items enable row level security;
alter table rss_items force row level security;
create policy member_read on rss_feeds for select to authenticated using (is_member(workspace_id));
create policy member_read on rss_items for select to authenticated using (is_member(workspace_id));
grant select on rss_feeds, rss_items to authenticated;

create function rss_add_feed(p_actor uuid, p_workspace_id uuid, p_url text, p_account_ids uuid[]) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  v_url text := regexp_replace(trim(coalesce(p_url, '')), '#.*$', '');
  v_ids uuid[] := coalesce(p_account_ids, '{}');
  v_blocked platform[];
  v_id uuid;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  if v_url !~* '^https?://[^\s/?#]+' or length(v_url) > 2000 then raise exception 'bad_url'; end if;
  -- A name and password in the address would be stored where every member can read it.
  if v_url ~ '^[^:]+://[^/?#]*@' then raise exception 'url_has_login'; end if;
  -- The same feed is the same feed whatever case its scheme and host are written in.
  v_url := lower(substring(v_url from '^[^:]+://[^/?#]+')) || coalesce(substring(v_url from '^[^:]+://[^/?#]+(.*)$'), '');
  if cardinality(v_ids) = 0 then raise exception 'no_accounts'; end if;
  select blocked_platforms into v_blocked from workspace_holds where workspace_id = p_workspace_id;
  if cardinality(v_ids) <> (select count(distinct i) from unnest(v_ids) i)
     or cardinality(v_ids) <> (select count(*) from social_accounts where id = any(v_ids) and workspace_id = p_workspace_id
                                 and removed_at is null and not (platform = any(coalesce(v_blocked, '{}')))) then
    raise exception 'unknown_account';
  end if;
  perform 1 from workspaces where id = p_workspace_id for update;   -- one add at a time per business, for the cap
  if (select count(*) from rss_feeds where workspace_id = p_workspace_id and removed_at is null) >= 20 then raise exception 'too_many_feeds'; end if;
  if exists (select 1 from rss_feeds where workspace_id = p_workspace_id and url = v_url and removed_at is null) then raise exception 'feed_exists'; end if;
  insert into rss_feeds (workspace_id, url, account_ids, added_by) values (p_workspace_id, v_url, v_ids, p_actor) returning id into v_id;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id, after)
    select w.org_id, p_workspace_id, 'user', p_actor, 'rss.add', 'rss_feed', v_id, jsonb_build_object('url', v_url, 'accounts', cardinality(v_ids))
    from workspaces w where w.id = p_workspace_id;
  return v_id;
end $$;

create function rss_remove_feed(p_actor uuid, p_workspace_id uuid, p_feed_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  update rss_feeds set removed_at = engine_now(), removed_by = p_actor
    where id = p_feed_id and workspace_id = p_workspace_id and removed_at is null;
  if not found then raise exception 'unknown_feed'; end if;
  insert into audit_log (org_id, workspace_id, actor_kind, actor_id, action, subject_type, subject_id)
    select w.org_id, p_workspace_id, 'user', p_actor, 'rss.remove', 'rss_feed', p_feed_id from workspaces w where w.id = p_workspace_id;
end $$;

-- Records what the app read from a feed. p_items, newest first: [{key, title, link, publishedAt, caption}],
-- where caption is the draft's words, built by the app from the item's own title and link
-- (apps/web/src/lib/rss.ts). Each item is noted once (feed, key); a new one becomes a draft with no time
-- for the feed's accounts, made in the name of the person who added the feed. At most 10 drafts per read;
-- the rest wait for the next read. Returns how many drafts it made. When a draft cannot be made, the reason
-- is left in rss_feeds.last_error and ok_at is not moved; the app reads last_error to tell the person.
create function rss_record(p_feed_id uuid, p_title text, p_items jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  f rss_feeds;
  v_tz text;
  v_first boolean;
  v_drafted_first boolean := false;
  v_at timestamptz;
  v_targets jsonb;
  v_item uuid;
  v_post uuid;
  it jsonb;
  i integer := 0;
  n integer := 0;
begin
  select * into f from rss_feeds where id = p_feed_id and removed_at is null for update;
  if not found then return 0; end if;
  if jsonb_typeof(p_items) <> 'array' then raise exception 'bad_items'; end if;
  select timezone into v_tz from workspaces where id = f.workspace_id;
  -- Until a read has gone through, the feed's items are its backlog: only the newest becomes a draft.
  -- After that, everything new is new, even if the first read found the feed empty.
  v_first := f.ok_at is null;
  select jsonb_agg(jsonb_build_object('accountId', a.id) order by a.id) into v_targets
    from social_accounts a where a.id = any(f.account_ids) and a.workspace_id = f.workspace_id and a.removed_at is null;

  for it in select * from jsonb_array_elements(p_items) loop
    exit when i >= 200;
    i := i + 1;
    continue when coalesce(trim(it ->> 'key'), '') = '' or coalesce(trim(it ->> 'title'), '') = '';
    continue when exists (select 1 from rss_items where feed_id = f.id and item_key = left(it ->> 'key', 2000));
    v_at := case when coalesce(it ->> 'publishedAt', '') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$'
                 then (it ->> 'publishedAt')::timestamptz end;
    if v_first and v_drafted_first then
      -- Already in the feed when it was added: noted, no draft.
      insert into rss_items (feed_id, workspace_id, item_key, title, link, published_at)
        values (f.id, f.workspace_id, left(it ->> 'key', 2000), left(it ->> 'title', 500), left(it ->> 'link', 2000), v_at)
        on conflict do nothing;
      continue;
    end if;
    v_drafted_first := true;
    exit when n >= 10;
    if v_targets is null then
      update rss_feeds set checked_at = engine_now(), last_error = 'no_accounts', failures = failures + 1,
        next_check_at = engine_now() + interval '6 hours' where id = f.id;
      return n;
    end if;
    begin
      insert into rss_items (feed_id, workspace_id, item_key, title, link, published_at)
        values (f.id, f.workspace_id, left(it ->> 'key', 2000), left(it ->> 'title', 500), left(it ->> 'link', 2000), v_at)
        returning id into v_item;
      v_post := create_post(f.added_by, f.workspace_id, left(coalesce(it ->> 'caption', ''), 5000), null, v_tz, v_targets, '{}', false, false);
      update rss_items set post_id = v_post where id = v_item;
    exception when others then
      update rss_feeds set checked_at = engine_now(), last_error = left(sqlerrm, 200), failures = failures + 1,
        next_check_at = engine_now() + interval '6 hours' where id = f.id;
      return n;
    end;
    n := n + 1;
  end loop;

  update rss_feeds set title = coalesce(nullif(left(trim(coalesce(p_title, '')), 200), ''), title),
    checked_at = engine_now(), ok_at = engine_now(), last_error = null, failures = 0,
    next_check_at = engine_now() + interval '25 minutes'   -- due again by the next half-hour wake
    where id = f.id;
  return n;
end $$;

-- The app could not read the feed. Waits longer after each failure in a row, up to a day.
create function rss_failed(p_feed_id uuid, p_message text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update rss_feeds set checked_at = engine_now(), last_error = left(coalesce(p_message, 'error'), 300), failures = failures + 1,
    next_check_at = engine_now() + least(interval '30 minutes' * power(2, least(failures, 6)), interval '24 hours')
    where id = p_feed_id and removed_at is null;
end $$;

-- Every 30 minutes: asks the app to read the feeds that are due, with the runner secret.
create function rss_wake() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_app text;
  v_secret text;
begin
  select value into v_app from engine_config where key = 'app_url';
  select value into v_secret from engine_config where key = 'runner_secret';
  if v_app is null or v_secret is null then return; end if;
  if not exists (select 1 from rss_feeds where removed_at is null and next_check_at <= engine_now()) then return; end if;
  perform net.http_post(url := v_app || '/api/rss', body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sentstamp-runner', v_secret));
end $$;

revoke all on function rss_add_feed(uuid, uuid, text, uuid[]) from public, anon, authenticated;
revoke all on function rss_remove_feed(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function rss_record(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function rss_failed(uuid, text) from public, anon, authenticated;
revoke all on function rss_wake() from public, anon, authenticated;
grant execute on function rss_add_feed(uuid, uuid, text, uuid[]) to service_role;
grant execute on function rss_remove_feed(uuid, uuid, uuid) to service_role;
grant execute on function rss_record(uuid, text, jsonb) to service_role;
grant execute on function rss_failed(uuid, text) to service_role;

-- The schedules need pg_cron and pg_net, which Supabase has and the test database doesn't.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net;
    perform cron.schedule('sentstamp-repeats', '7 * * * *', 'select public.series_extend_all()');
    perform cron.schedule('sentstamp-rss', '*/30 * * * *', 'select public.rss_wake()');
  end if;
end $$;

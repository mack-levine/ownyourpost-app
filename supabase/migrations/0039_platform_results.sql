-- Numbers read from the platforms themselves, for posts SentStamp published on Instagram, Facebook Pages,
-- Threads and Bluesky. A run of /api/results reads them on a fixed schedule after each post went out
-- (docs/spec/metrics.md, section 5) and saves them in metrics_snapshots, each with the platform field it came
-- from in source_field, for example "Instagram: shares+reposts". Nothing is estimated: a number the platform
-- did not give is not written.
--
--   result_reads             when each post's numbers were last read, and how that went
--   results_due              the posts whose next read is due (service role)
--   results_record           saves one read's numbers, one row per measure (service role)
--   results_mark             notes how a read went (service role)
--   results_runner_lock/unlock   one reading run at a time, apart from the publishing run's lock
--   results_wake             asks the app to read when something is due; scheduled every 15 minutes
--   record_results           (replaced) also takes reach, for numbers typed in by hand
--
-- engine_wake() is not changed. Apply before deploying the app change; the old app ignores all of this.

create table result_reads (
  target_id uuid primary key references post_targets(id),
  read_at timestamptz,                 -- last read that finished (with numbers, with none, or refused)
  outcome text not null check (outcome in ('read', 'nothing', 'failed')),
  error_code text,                     -- our catalog code when it failed, e.g. 'threads.permission_missing'
  retry_at timestamptz                 -- set when the platform asked us to wait; nothing is read before it
);
alter table result_reads enable row level security;
alter table result_reads force row level security;
create policy member_read on result_reads for select to authenticated using (exists (
  select 1 from post_targets pt join posts p on p.id = pt.post_id
  where pt.id = result_reads.target_id and is_member(p.workspace_id)));

-- How long after a post went out each read is due: 1 h, 6 h, 24 h, 72 h, 7 d, 30 d, then weekly to 86 d, and 90 d.
create function results_schedule() returns interval[]
language sql immutable as $$
  select array['1 hour', '6 hours', '24 hours', '72 hours', '7 days', '30 days', '37 days', '44 days', '51 days',
               '58 days', '65 days', '72 days', '79 days', '86 days', '90 days']::interval[]
$$;

-- Posts that went out through SentStamp itself on a platform it reads numbers from, whose next read is due.
-- Hand-posted posts, deleted posts, accounts that need reconnecting (except on Bluesky) or are waiting out a rate
-- limit, and posts older than 90 days are left out.
create function results_due(p_limit integer) returns table (target_id uuid, account_id uuid, platform platform, platform_post_id text)
language sql stable security definer set search_path = public as $$
  select pt.id, pt.account_id, a.platform, pt.platform_post_id
  from post_targets pt
  join social_accounts a on a.id = pt.account_id
  join posts p on p.id = pt.post_id
  left join result_reads r on r.target_id = pt.id
  where pt.status = 'published' and p.deleted_at is null
    -- Bluesky's counts are public and need no sign-in, so its posts stay on the schedule even if the account
    -- was later switched to posting by hand. The others need the account's live sign-in.
    and (a.platform = 'bluesky' or (a.publish_mode = 'auto' and a.status = 'active'))
    and a.platform in ('instagram', 'facebook_page', 'threads', 'bluesky')
    and pt.confirmation in ('read_back', 'accepted_only')
    and pt.platform_post_id is not null and pt.platform_post_id not like 'container:%'
    and pt.published_at is not null and pt.published_at > engine_now() - interval '91 days'
    -- A platform that asked to slow down for one post holds back every post on that account until then.
    and not exists (select 1 from result_reads w join post_targets wt on wt.id = w.target_id
                    where wt.account_id = pt.account_id and w.retry_at > engine_now())
    and exists (select 1 from unnest(results_schedule()) o
                where pt.published_at + o <= engine_now() and (r.read_at is null or r.read_at < pt.published_at + o))
  order by pt.account_id, pt.published_at desc
  limit greatest(1, least(coalesce(p_limit, 100), 500))
$$;

-- p_metrics: [{"metric": "likes", "value": 12, "field": "like_count"}, ...]. p_label names the platform.
-- Each row's source_field is "<label>: <field>". Refuses anything that is not a whole number it can store.
create function results_record(p_target_id uuid, p_label text, p_metrics jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare
  m jsonb;
  k text;
  f text;
  v numeric;
  n integer := 0;
begin
  perform 1 from post_targets where id = p_target_id and status = 'published';
  if not found then raise exception 'not_published'; end if;
  if coalesce(trim(p_label), '') = '' or length(p_label) > 40 then raise exception 'bad_source'; end if;
  if jsonb_typeof(p_metrics) <> 'array' then raise exception 'no_numbers'; end if;
  for m in select * from jsonb_array_elements(p_metrics) loop
    k := m ->> 'metric';
    f := trim(coalesce(m ->> 'field', ''));
    if k is null or k not in ('likes', 'comments', 'shares', 'views', 'saves', 'reach') then raise exception 'bad_metric'; end if;
    if f = '' or length(f) > 60 then raise exception 'bad_source'; end if;
    if coalesce(jsonb_typeof(m -> 'value'), 'missing') <> 'number' then raise exception 'bad_number'; end if;
    v := (m ->> 'value')::numeric;
    if v < 0 or v > 1000000000 or v <> trunc(v) then raise exception 'bad_number'; end if;
    insert into metrics_snapshots (target_id, captured_at, metric, value, source_field)
      values (p_target_id, engine_now(), k, v, trim(p_label) || ': ' || f);
    n := n + 1;
  end loop;
  return n;
end $$;

-- How a read went. 'failed' with p_retry_seconds: the platform asked us to wait, so the schedule point stays
-- due and is tried after the wait. 'failed' without: counted as this point's read; the next point tries again.
create function results_mark(p_target_id uuid, p_outcome text, p_error_code text default null, p_retry_seconds integer default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_outcome not in ('read', 'nothing', 'failed') then raise exception 'bad_outcome'; end if;
  if p_outcome = 'failed' and p_retry_seconds is not null then
    insert into result_reads (target_id, read_at, outcome, error_code, retry_at)
      values (p_target_id, null, 'failed', left(p_error_code, 80), engine_now() + make_interval(secs => greatest(60, least(p_retry_seconds, 86400))))
      on conflict (target_id) do update set outcome = 'failed', error_code = excluded.error_code, retry_at = excluded.retry_at;
  else
    insert into result_reads (target_id, read_at, outcome, error_code, retry_at)
      values (p_target_id, engine_now(), p_outcome, case when p_outcome = 'failed' then left(p_error_code, 80) end, null)
      on conflict (target_id) do update set read_at = excluded.read_at, outcome = excluded.outcome, error_code = excluded.error_code, retry_at = null;
  end if;
end $$;

-- Its own lock, so reading numbers never holds up a post going out.
create function results_runner_lock(p_holder text, p_ttl_seconds integer) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('sentstamp.results'));
  insert into engine_config (key, value) values ('results_lock', p_holder || '|' || (engine_now_ms() + p_ttl_seconds * 1000))
    on conflict (key) do update set value = excluded.value
    where split_part(engine_config.value, '|', 2)::bigint < engine_now_ms() or split_part(engine_config.value, '|', 1) = p_holder;
  return found;
end $$;

create function results_runner_unlock(p_holder text) returns void
language sql security definer set search_path = public as $$
  delete from engine_config where key = 'results_lock' and split_part(value, '|', 1) = p_holder
$$;

create function results_wake() returns void
language plpgsql security definer set search_path = public as $$
declare
  v_app text;
  v_secret text;
begin
  select value into v_app from engine_config where key = 'app_url';
  select value into v_secret from engine_config where key = 'runner_secret';
  if v_app is null or v_secret is null or not exists (select 1 from results_due(1)) then return; end if;
  perform net.http_post(url := v_app || '/api/results', body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-sentstamp-runner', v_secret));
end $$;

-- Numbers typed in by hand may now include reach too. Otherwise the same as 0017.
create or replace function record_results(p_actor uuid, p_workspace_id uuid, p_target_id uuid, p_metrics jsonb, p_source text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role member_role := actor_role(p_actor, p_workspace_id);
  k text;
  v numeric;
begin
  if v_role is null or v_role not in ('owner', 'admin', 'editor') then raise exception 'not_allowed'; end if;
  perform 1 from post_targets pt join posts p on p.id = pt.post_id
    where pt.id = p_target_id and p.workspace_id = p_workspace_id and pt.status = 'published';
  if not found then raise exception 'not_published'; end if;
  if jsonb_typeof(p_metrics) <> 'object' or p_metrics = '{}'::jsonb then raise exception 'no_numbers'; end if;
  if coalesce(trim(p_source), '') = '' or length(p_source) > 60 then raise exception 'bad_source'; end if;
  for k in select jsonb_object_keys(p_metrics) loop
    if k not in ('likes', 'comments', 'shares', 'views', 'clicks', 'saves', 'reach') then raise exception 'bad_metric'; end if;
    if jsonb_typeof(p_metrics -> k) <> 'number' then raise exception 'bad_number'; end if;
    v := (p_metrics ->> k)::numeric;
    if v < 0 or v > 1000000000 or v <> trunc(v) then raise exception 'bad_number'; end if;
    insert into metrics_snapshots (target_id, captured_at, metric, value, source_field)
      values (p_target_id, engine_now(), k, v, trim(p_source));
  end loop;
end $$;

revoke all on function results_schedule() from public, anon, authenticated;
revoke all on function results_due(integer) from public, anon, authenticated;
revoke all on function results_record(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function results_mark(uuid, text, text, integer) from public, anon, authenticated;
revoke all on function results_runner_lock(text, integer) from public, anon, authenticated;
revoke all on function results_runner_unlock(text) from public, anon, authenticated;
revoke all on function results_wake() from public, anon, authenticated;
revoke all on function record_results(uuid, uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function results_due(integer) to service_role;
grant execute on function results_record(uuid, text, jsonb) to service_role;
grant execute on function results_mark(uuid, text, text, integer) to service_role;
grant execute on function results_runner_lock(text, integer) to service_role;
grant execute on function results_runner_unlock(text) to service_role;
grant execute on function record_results(uuid, uuid, uuid, jsonb, text) to service_role;

-- Every 15 minutes. Needs pg_cron and pg_net, which Supabase has and the test database doesn't.
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_cron;
    create extension if not exists pg_net;
    perform cron.schedule('sentstamp-results', '*/15 * * * *', 'select public.results_wake()');
  end if;
end $$;

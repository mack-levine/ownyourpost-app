-- Migration 0016: a read-only schedule feed for helpers outside SentStamp (The owner's Grok agent, 2026-11-12).
-- A feed key reads the posts of the businesses it names and nothing else: it changes nothing, posts
-- nothing, and never sees photo links, account secrets or members. Only the key's SHA-256 is stored.
-- Keys are made and revoked by hand (docs/feed.md); revoking sets revoked_at and takes effect at once.

create table feed_keys (
  id uuid primary key default gen_random_uuid(),
  label text not null check (length(trim(label)) between 1 and 80),
  key_sha256 text not null unique check (key_sha256 ~ '^[0-9a-f]{64}$'),
  workspace_ids uuid[] not null check (cardinality(workspace_ids) between 1 and 50),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz
);
alter table feed_keys enable row level security;
alter table feed_keys force row level security;
revoke all on feed_keys from anon, authenticated;
-- No policies: members and visitors can never read or change keys. Only the service role (the route) can.

-- The posts a live key may read: every target with a time in [p_from, p_to), posted in that window, or not
-- yet timed (drafts). Cancelled targets are left out. Null when the key is unknown or revoked.
create function feed_schedule(p_key_hash text, p_from timestamptz, p_to timestamptz) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_key feed_keys;
begin
  if length(coalesce(p_key_hash, '')) <> 64 then return null; end if;
  select * into v_key from feed_keys where key_sha256 = lower(p_key_hash) and revoked_at is null;
  if not found then return null; end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '75 days' then
    raise exception 'bad_range';
  end if;
  update feed_keys set last_used_at = engine_now() where id = v_key.id;

  -- At most 500 rows; one more is read so the feed can say it was cut short rather than look complete.
  return (with r as (
      select
        coalesce(p.scheduled_at, t.published_at) as sort_at,
        w.name as business,
        a.platform::text as platform,
        a.handle,
        a.publish_mode,
        t.status::text as status,
        p.id as post_id,
        p.scheduled_at,
        p.scheduled_tz,
        t.published_at,
        t.permalink,
        coalesce(nullif(t.overrides ->> 'caption', ''), p.base_caption) as caption,
        (select count(*) from post_media m where m.post_id = p.id)::int as photos,
        t.last_error_message
      from post_targets t
      join posts p on p.id = t.post_id
      join workspaces w on w.id = p.workspace_id
      join social_accounts a on a.id = t.account_id
      where p.workspace_id = any(v_key.workspace_ids)
        and t.status <> 'cancelled'
        and ((p.scheduled_at >= p_from and p.scheduled_at < p_to)
          or (t.published_at >= p_from and t.published_at < p_to)
          or (p.scheduled_at is null and t.status in ('draft', 'pending_approval', 'approved')))
      order by sort_at nulls last, business, platform, post_id
      limit 501
    ), n as (select row_number() over (order by sort_at nulls last, business, platform, post_id) as i, r.* from r)
    select jsonb_build_object(
      'label', v_key.label,
      'truncated', exists (select 1 from n where i > 500),
      'posts', coalesce((select jsonb_agg(to_jsonb(n) - 'i' order by i) from n where i <= 500), '[]'::jsonb)));
end $$;

revoke all on function feed_schedule(text, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function feed_schedule(text, timestamptz, timestamptz) to service_role;

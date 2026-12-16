-- Migration 0065 (2026-12-16): Substack and Reddit, posted by hand. Neither can be posted to by an app like this
-- one: Substack has no posting API (its Developer API reads public data only), and Reddit stopped self-serve API
-- keys on 2025-11-11 and new public API requests on 2026-10-31 (docs/platforms/substack.md, reddit.md).
-- Each is linked like Google Business Profile: the owner is reminded at the post's time, and one tap copies
-- the words and opens the platform. connect_account and auto_media_type are not changed, so neither can become
-- automatic.
--
-- The new platform values are added here and used only inside a SQL body compared as text, which reads them
-- when it runs, never while this migration's transaction is open.

alter type platform add value if not exists 'substack';
alter type platform add value if not exists 'reddit';

create or replace function platform_label(p platform) returns text
language sql immutable set search_path = public as $$
  select case p::text when 'instagram' then 'Instagram' when 'facebook_page' then 'Facebook Page' when 'threads' then 'Threads'
    when 'tiktok' then 'TikTok' when 'youtube' then 'YouTube' when 'pinterest' then 'Pinterest' when 'linkedin' then 'LinkedIn'
    when 'x' then 'X' when 'bluesky' then 'Bluesky' when 'google_business' then 'Google Business Profile'
    when 'mastodon' then 'Mastodon' when 'telegram' then 'Telegram' when 'discord' then 'Discord' when 'slack' then 'Slack'
    when 'substack' then 'Substack' when 'reddit' then 'Reddit' end
$$;

// What "Export everything" reads, table by table (lib/export.ts). Pure data, so a test can check every column exists
// and that nothing secret is listed.

/** Which rows belong to the business: its own column, or rows hanging off its posts, targets, accounts or links. */
export type Scope = 'workspace' | 'post' | 'target' | 'account' | 'link' | 'key';

/** `order` is a comma-separated list ending in a unique key, so pages never skip or repeat a row. */
export interface TablePart { kind: 'table'; file: string; table: string; columns: string; scope: Scope; order: string; note: string }

/** What each file holds, in the order the page fetches them. README.txt is written from the notes. */
export const TABLE_PARTS: readonly TablePart[] = [
  { kind: 'table', file: 'business/business.json', table: 'workspaces', columns: 'id, name, timezone, website_url, created_at', scope: 'key', order: 'id', note: 'The business: name, time zone, website.' },
  { kind: 'table', file: 'business/brand_profile.json', table: 'brand_profiles', columns: 'voice, banned_words, required_words, liked_examples, audience_notes, hashtag_sets, link_defaults, emoji_policy, compliance_notes, updated_at', scope: 'workspace', order: 'workspace_id', note: 'Brand voice and word rules.' },
  { kind: 'table', file: 'business/brand_facts.json', table: 'brand_facts', columns: 'id, kind, label, value, valid_from, valid_until, source, created_at', scope: 'workspace', order: 'created_at,id', note: 'Facts about the business.' },
  { kind: 'table', file: 'business/rules.json', table: 'workspace_holds', columns: 'blocked_platforms, require_owner_approval_for_changes, require_child_consent, lock_account_names, disclosure_default_on, updated_at', scope: 'workspace', order: 'workspace_id', note: 'The business’s posting rules.' },
  { kind: 'table', file: 'business/members.json', table: 'memberships', columns: 'user_id, role, created_at', scope: 'workspace', order: 'created_at,user_id', note: 'Who is in the business, by user id, and their role.' },
  { kind: 'table', file: 'accounts/accounts.json', table: 'social_accounts', columns: 'id, platform, platform_account_id, handle, display_name, avatar_url, account_type, status, publish_mode, caption_max, crosspost_default, created_at, removed_at', scope: 'workspace', order: 'created_at,id', note: 'Connected social accounts. Sign-ins and tokens are never exported.' },
  { kind: 'table', file: 'accounts/people.json', table: 'people', columns: 'id, name, handles, created_at, updated_at', scope: 'workspace', order: 'created_at,id', note: 'The People list used for tagging.' },
  { kind: 'table', file: 'posts/posts.json', table: 'posts', columns: 'id, base_caption, status, scheduled_at, scheduled_tz, campaign, tags, author_kind, created_at, updated_at, deleted_at, series_id, series_index', scope: 'workspace', order: 'created_at,id', note: 'Every post and draft, deleted ones included.' },
  { kind: 'table', file: 'posts/destinations.json', table: 'post_targets', columns: 'id, post_id, account_id, status, post_type, overrides, disclosure, platform_post_id, permalink, confirmation, published_at, removed_at, by_hand_at, scheduled_in_app, last_error_message, last_error_action', scope: 'post', order: 'id', note: 'Each post on each account: its own words, thread parts, status, link and the platform’s post id.' },
  { kind: 'table', file: 'posts/post_media.json', table: 'post_media', columns: 'post_id, asset_id, position', scope: 'post', order: 'post_id,position', note: 'Which photos and videos are on which post, in order.' },
  { kind: 'table', file: 'posts/follow_ups.json', table: 'post_follow_ups', columns: 'post_id, body, delay_minutes, enabled, set_at, updated_at', scope: 'workspace', order: 'post_id', note: 'Follow-up replies set on posts.' },
  { kind: 'table', file: 'posts/follow_up_sends.json', table: 'follow_up_sends', columns: 'target_id, post_id, status, attempts, due_at, reply_ids, permalink, error, updated_at', scope: 'workspace', order: 'target_id', note: 'Where each follow-up reply went out.' },
  { kind: 'table', file: 'posts/repeats.json', table: 'post_series', columns: 'id, frequency, every, until_date, max_count, tz, anchor_at, caption, targets, media, label, created_at, stopped_at, paused_at, paused_reason', scope: 'workspace', order: 'created_at,id', note: 'Repeating posts.' },
  { kind: 'table', file: 'posts/approvals.json', table: 'approvals', columns: 'id, subject_type, subject_id, content_version, decision, decided_by, decided_via, comment, requested_at, decided_at', scope: 'workspace', order: 'requested_at,id', note: 'Approvals and changes asked for.' },
  { kind: 'table', file: 'posts/history.json', table: 'state_transitions', columns: 'id, target_id, from_status, to_status, reason, actor_kind, at', scope: 'target', order: 'id', note: 'Every status change of every post on every account.' },
  { kind: 'table', file: 'media/media.json', table: 'media_assets', columns: 'id, mime, width, height, duration_ms, bytes, alt_text, source, tags, checksum_sha256, created_at', scope: 'workspace', order: 'created_at,id', note: 'The media library. The files themselves are in this folder, named by id.' },
  { kind: 'table', file: 'results/post_numbers.json', table: 'metrics_snapshots', columns: 'target_id, captured_at, metric, value, source_field', scope: 'target', order: 'id', note: 'Every number read for every post (likes, views and so on), with when.' },
  { kind: 'table', file: 'results/account_numbers.json', table: 'account_metrics_daily', columns: 'account_id, date, metrics', scope: 'account', order: 'account_id,date', note: 'Daily account numbers.' },
  { kind: 'table', file: 'results/links.json', table: 'links', columns: 'id, target_id, slug, destination, utm', scope: 'target', order: 'id', note: 'Short links on posts.' },
  { kind: 'table', file: 'results/link_clicks.json', table: 'link_clicks', columns: 'link_id, clicked_at, referrer_host, country, device', scope: 'link', order: 'id', note: 'Clicks on those links.' },
  { kind: 'table', file: 'feeds/rss_feeds.json', table: 'rss_feeds', columns: 'id, url, title, account_ids, added_at, removed_at', scope: 'workspace', order: 'added_at,id', note: 'RSS feeds that make posts.' },
  { kind: 'table', file: 'feeds/rss_items.json', table: 'rss_items', columns: 'id, feed_id, title, link, published_at, post_id, seen_at', scope: 'workspace', order: 'seen_at,id', note: 'Items read from those feeds.' },
  { kind: 'table', file: 'studio/slideshows.json', table: 'slideshows', columns: 'id, format_name, title, hook, caption, hashtags, aspect, status, post_id, created_at, updated_at', scope: 'workspace', order: 'created_at,id', note: 'Studio slideshows.' },
  { kind: 'table', file: 'studio/slides.json', table: 'slideshow_slides', columns: 'id, slideshow_id, position, role, body, image_credit, media_asset_id', scope: 'workspace', order: 'slideshow_id,id', note: 'Their slides.' },
  { kind: 'table', file: 'activity/alerts.json', table: 'alerts', columns: 'id, account_id, target_id, severity, code, message, action, created_at, resolved_at', scope: 'workspace', order: 'created_at,id', note: 'Alerts Own Your Post raised.' },
  { kind: 'table', file: 'activity/activity_log.json', table: 'audit_log', columns: 'id, actor_kind, actor_id, action, subject_type, subject_id, at', scope: 'workspace', order: 'id', note: 'Who did what, and when.' },
];

/** Supabase hands out at most 1,000 rows per read, so a page is that size; a full page means there may be more. */

/**
 * The sent-posts spreadsheet as one file, from its pages. It starts with a byte-order mark, as the Results page's
 * download does, so Excel reads it as UTF-8 (curly apostrophes, accents and emoji stay as they are).
 */
export const sheetFile = (pages: readonly string[]): string => '\uFEFF' + pages.join('');

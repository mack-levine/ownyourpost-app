// Test helpers live in '@sentstamp/db/testing'.

export const MIGRATIONS_DIR = new URL('../../../supabase/migrations/', import.meta.url);

export const MEMBER_ROLES = ['owner', 'admin', 'editor', 'approver', 'viewer', 'client_viewer'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

// Tables with no client policy: read and written only by the service role.
export const SERVICE_ONLY_TABLES = ['quota_state', 'raw_api_responses', 'client_approval_links', 'rate_buckets', 'engine_config', 'account_secrets', 'platform_apps', 'feed_keys', 'slideshow_model_keys', 'slideshow_mcp_tokens', 'mastodon_apps', 'api_keys', 'api_key_usage', 'webhook_endpoints', 'webhook_deliveries', 'waitlist', 'email_connection_secrets', 'reply_comment_events', 'reply_dispatches'] as const;

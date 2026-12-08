// The events a webhook address can ask for (migration 0042 keeps the same list in its check).
export const WEBHOOK_EVENTS = ['post.published', 'post.failed', 'post.needs_approval', 'account.needs_reconnect'] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export const EVENT_HELP: Record<WebhookEvent, string> = {
  'post.published': 'A post went up on an account, with its live link.',
  'post.failed': 'A post did not go out, with the reason.',
  'post.needs_approval': 'A post is waiting for someone to approve it.',
  'account.needs_reconnect': 'An account lost its sign-in and needs connecting again.',
};

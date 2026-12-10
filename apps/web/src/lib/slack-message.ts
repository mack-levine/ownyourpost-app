// Slack's incoming webhooks show only a `text` field, so a webhook address on hooks.slack.com gets a plain
// sentence instead of the signed JSON other receivers get (webhook-delivery.ts). Same events, same retries.

/** True for a Slack incoming-webhook address (https://hooks.slack.com/services/...). */
export const isSlackWebhook = (url: URL) => url.hostname === 'hooks.slack.com' && url.pathname.startsWith('/services/');

// Slack reads &, < and > as markup; anything from a post or account is escaped so it shows as typed.
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const link = (url: unknown, label: string) => (typeof url === 'string' && /^https:\/\//.test(url) ? ` <${esc(url)}|${label}>` : '');

interface Payload { type?: string; data?: Record<string, unknown> }

export function slackText(payload: unknown): string {
  const { type, data = {} } = (payload ?? {}) as Payload;
  const acct = (data.account ?? {}) as { platform?: string; handle?: string };
  const where = acct.platform ? `${esc(acct.platform)}${acct.handle ? ` @${esc(acct.handle)}` : ''}` : 'an account';
  switch (type) {
    case 'post.published': return `Live on ${where}.${link(data.link, 'See the post')}`;
    case 'post.failed': return `Did not post on ${where}: ${esc(data.problem || 'no reason given')}.${link(data.appLink, 'Open it')}`;
    case 'post.needs_approval': return `A post is waiting for approval: "${esc(String(data.caption ?? '').slice(0, 200))}"${link(data.appLink, 'Approve it')}`;
    case 'account.needs_reconnect': return `${where} needs connecting again in Own Your Post.`;
    case 'webhook.test': return 'Test from Own Your Post: this channel will get your alerts.';
    default: return `Own Your Post: ${esc(type ?? 'an event')}.`;
  }
}

export const slackBody = (payload: unknown) => JSON.stringify({ text: slackText(payload) });

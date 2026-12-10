import { describe, expect, it } from 'vitest';
import { isSlackWebhook, slackBody, slackText } from './slack-message';

describe('slack messages', () => {
  it('knows a Slack incoming-webhook address and nothing else', () => {
    expect(isSlackWebhook(new URL('https://hooks.slack.com/services/T/B/x'))).toBe(true);
    expect(isSlackWebhook(new URL('https://hooks.slack.com/triggers/T/1'))).toBe(false);
    expect(isSlackWebhook(new URL('https://hooks.slack.com.evil.test/services/T/B/x'))).toBe(false);
  });

  it('says where a post went live, with its link', () => {
    expect(slackText({ type: 'post.published', data: { account: { platform: 'linkedin', handle: 'shop' }, link: 'https://example.test/p/1' } }))
      .toBe('Live on linkedin @shop. <https://example.test/p/1|See the post>');
  });

  it('escapes Slack markup from captions and drops links that are not https', () => {
    const text = slackText({ type: 'post.needs_approval', data: { caption: 'Buy <now> & save', appLink: 'javascript:alert(1)' } });
    expect(text).toBe('A post is waiting for approval: "Buy &lt;now&gt; &amp; save"');
  });

  it('still says something for an event it does not know', () => {
    expect(JSON.parse(slackBody({ type: 'something.new' }))).toEqual({ text: 'Own Your Post: something.new.' });
  });
});

// What a person is told after adding, linking, connecting or removing an account. Shared by each
// business's Accounts page and the Link accounts screen.
export interface AccountNotice { kind: 'ok' | 'bad'; text: string }

/** The notices every Meta sign-in shares, with the platform's name in them. */
function metaNotices(provider: string, label: string, refused: string): Record<string, AccountNotice> {
  const bad = (text: string): AccountNotice => ({ kind: 'bad', text });
  return {
    [`${provider}_cancelled`]: bad(`You cancelled on ${label}, so nothing changed.`),
    [`${provider}_not_set_up`]: bad(`Own Your Post’s connection to ${label} has not been set up on this site yet. Nothing changed.`),
    [`${provider}_refused`]: bad(`${label} did not finish the sign-in. Nothing changed. ${refused}`),
    [`${provider}_down`]: bad(`We could not reach ${label}. Nothing changed. Try again in a minute.`),
    [`wrong_${provider}_account`]: bad(provider === 'facebook'
      ? 'None of the Facebook Pages you approved matches this one. Nothing changed. Its handle here must be the Page’s username, the part after facebook.com/, or its number. Remove it and add it again if it is not.'
      : provider === 'instagram'
      ? 'None of the Instagram accounts you included is this one. Nothing changed. Press Connect with Instagram again, pick the business portfolio that has this account, and tick it.'
      : `You approved with a different ${label} account than this one. Nothing changed. Switch accounts in ${label}, then try again.`),
    [`${provider}_use_main_address`]: bad(`You were on an old address for this site. You are on the right one now. Press Connect with ${label} again.`),
  };
}

export const ACCOUNT_NOTICES: Record<string, AccountNotice> = {
  added: { kind: 'ok', text: 'Account linked. Posts for it will remind you when it is time.' },
  added_not_auto: { kind: 'bad', text: 'Account linked, and posts for it will remind you when it is time. Posting by itself is not switched on yet:' },
  welcome: { kind: 'ok', text: 'Business added. Now link its first account below, then write a post.' },
  owner_only: { kind: 'bad', text: 'In this business only the owner adds accounts.' },
  removed: { kind: 'ok', text: 'Account removed.' },
  bad_handle: { kind: 'bad', text: 'Use the handle only: letters, numbers, dots, dashes and underscores. On Mastodon, use the whole address, like name@mastodon.social.' },
  platform_blocked: { kind: 'bad', text: 'This business never posts there. The owner can change that in Rules.' },
  exists: { kind: 'bad', text: 'That account is already here.' },
  busy: { kind: 'bad', text: 'A post for that account is going out right now. Try again in a minute.' },
  run_busy: { kind: 'bad', text: 'Own Your Post is in the middle of posting. Nothing changed. Try again in a few minutes.' },
  failed: { kind: 'bad', text: 'That did not save. Nothing changed. Try again.' },
  connected: { kind: 'ok', text: 'Connected. Own Your Post now posts to this account at each post’s time, and shows you the live link.' },
  limit_saved: { kind: 'ok', text: 'Saved. New posts to this account are checked against its own length limit.' },
  default_saved: { kind: 'ok', text: 'Saved. New posts start with the accounts marked "On for new posts" ticked.' },
  by_hand: { kind: 'ok', text: 'Back to posting by hand. The saved sign-in was deleted. Scheduled posts will remind you instead.' },
  not_app_password: { kind: 'bad', text: 'That is not an app password. It looks like xxxx-xxxx-xxxx-xxxx and comes from Bluesky’s App passwords screen. Never use your main password here.' },
  bad_password: { kind: 'bad', text: 'Bluesky did not accept that app password for this handle. Make a new one and paste it in. If the handle here is short, remove the account and add it with its full handle, like name.bsky.social.' },
  wrong_account: { kind: 'bad', text: 'That app password belongs to a different Bluesky account. Nothing changed.' },
  account_inactive: { kind: 'bad', text: 'Bluesky says this account is not active. Check it in the Bluesky app.' },
  slow_down: { kind: 'bad', text: 'Bluesky is limiting sign-ins for this account right now. Try again in a few minutes.' },
  bluesky_down: { kind: 'bad', text: 'We could not reach Bluesky. Nothing changed. Try again in a minute.' },
  has_photo_posts: { kind: 'bad', text: 'This account has posts with photos waiting that were set up for posting by hand. Post or cancel those first, then connect.' },
  ...metaNotices('threads', 'Threads', 'Check that this account was added as a Threads tester and accepted the invite, then try again.'),
  ...metaNotices('instagram', 'Instagram', 'Check that this is a business or creator account in the business portfolio you picked, that it was added to the Meta app as an Instagram tester and accepted the invite, then try again.'),
  instagram_too_many_accounts: { kind: 'bad', text: 'You included more Instagram accounts than Own Your Post reads at once, and this one was not among the first. Nothing changed. Press Connect with Instagram again and tick only this account.' },
  instagram_no_accounts: { kind: 'bad', text: 'You did not include any Instagram account when you approved. Nothing changed. Press Connect with Instagram again and tick this account.' },
  ...metaNotices('facebook', 'Facebook', 'Check that you have a role on the Meta app, then try again.'),
  facebook_no_pages: { kind: 'bad', text: 'Facebook did not share any Page with Own Your Post. Nothing changed. Connect again and tick the Page when Facebook asks.' },
  facebook_not_allowed: { kind: 'bad', text: 'Your Facebook account may not post to that Page. Nothing changed. Ask someone with full control of the Page to connect it.' },
  ...metaNotices('pinterest', 'Pinterest', 'Check the app’s redirect address on Pinterest, then try again.'),
  pinterest_not_business: { kind: 'bad', text: 'Own Your Post connects Pinterest business accounts only, because Pinterest limits what apps may read from personal accounts. Nothing changed. Switch this account to a free business account in Pinterest’s settings, then connect again.' },
  ...metaNotices('x', 'X', 'Check the X app’s client ID, secret and callback address on this site’s setup page, then try again.'),
  x_off: { kind: 'bad', text: 'Posting to X is switched off on this site (its monthly X post limit is 0). Nothing changed. Ask the person who runs this site to turn it back on.' },
  x_cap_used: { kind: 'bad', text: 'This site’s monthly X limit is used up, and connecting counts toward it because X charges for it. Nothing changed. Try again next month, or ask the person who runs this site to raise the limit.' },
  ...metaNotices('linkedin', 'LinkedIn', 'Check the LinkedIn app’s client ID, secret and redirect address on this site’s setup page, and that it has the “Share on LinkedIn” and “Sign In with LinkedIn using OpenID Connect” products, then try again.'),
  linkedin_posts_waiting: { kind: 'bad', text: 'You signed in to LinkedIn as a different person than this account was connected with, and it still has posts that are not published or cancelled. Nothing changed. Sign in as the original person, or cancel those posts first.' },
  linkedin_member_taken: { kind: 'bad', text: 'That LinkedIn profile is already connected to another LinkedIn account in this business, so posts would go out twice. Nothing changed. Use that account, or remove it first.' },
  not_ready: { kind: 'bad', text: 'Automatic posting is not switched on for this site yet. Nothing changed.' },
  tiktok_not_set_up: { kind: 'bad', text: 'TikTok posting has not been set up on this site yet. Nothing changed. The Slideshow Studio readme lists the steps.' },
  tiktok_cancelled: { kind: 'bad', text: 'You cancelled on TikTok, so nothing changed.' },
  tiktok_refused: { kind: 'bad', text: 'TikTok did not finish the sign-in. Nothing changed. Check the app’s redirect address and scopes, then try again.' },
  tiktok_down: { kind: 'bad', text: 'We could not reach TikTok. Nothing changed. Try again in a minute.' },
  mastodon_cancelled: { kind: 'bad', text: 'You cancelled on Mastodon, so nothing changed.' },
  mastodon_refused: { kind: 'bad', text: 'Your Mastodon server did not finish the sign-in. Nothing changed. Try again; if it keeps happening, the server may not allow new apps.' },
  mastodon_down: { kind: 'bad', text: 'We could not reach your Mastodon server. Nothing changed. Try again in a minute.' },
  mastodon_bad_handle: { kind: 'bad', text: 'This handle does not name a Mastodon server. Nothing changed. Remove the account and add it again as name@server, like name@mastodon.social.' },
  wrong_mastodon_account: { kind: 'bad', text: 'You approved with a different Mastodon account than this one. Nothing changed. Sign in as that account on its server, then try again.' },
  mastodon_use_main_address: { kind: 'bad', text: 'You were on an old address for this site. You are on the right one now. Press Connect with Mastodon again.' },
  telegram_bad_token: { kind: 'bad', text: 'That is not a bot token. Nothing changed. It comes from @BotFather and looks like 123456789:AAH… with no spaces.' },
  telegram_chat_not_found: { kind: 'bad', text: 'The bot cannot see that channel. Nothing changed. Check the channel’s username (or number, for a private channel) and that the bot was added to it.' },
  telegram_not_channel: { kind: 'bad', text: 'That is a group or chat, not a channel. Nothing changed. Own Your Post publishes to Telegram channels.' },
  telegram_not_admin: { kind: 'bad', text: 'The bot is not an administrator of that channel with the right to post. Nothing changed. Make it one in the channel’s settings, then try again.' },
  telegram_down: { kind: 'bad', text: 'We could not reach Telegram. Nothing changed. Try again in a minute.' },
  discord_bad_webhook: { kind: 'bad', text: 'That is not a working Discord webhook address. Nothing changed. Copy it again from the channel’s settings, Integrations, Webhooks.' },
  discord_not_incoming: { kind: 'bad', text: 'That webhook cannot be posted to. Nothing changed. Make a new webhook in the channel’s settings and paste its address.' },
  discord_down: { kind: 'bad', text: 'We could not reach Discord. Nothing changed. Try again in a minute.' },
  slack_bad_token: { kind: 'bad', text: 'Slack did not accept that token. Nothing changed. Paste the Bot User OAuth Token from your Slack app, the one that starts with xoxb-.' },
  slack_bad_channel: { kind: 'bad', text: 'That is not a Slack channel ID. Nothing changed. It is at the bottom of the channel’s details and looks like C0123456789.' },
  slack_down: { kind: 'bad', text: 'We could not reach Slack. Nothing changed. Try again in a minute.' },
  wrong_tiktok_account: { kind: 'bad', text: 'You approved with a different TikTok account than this one. Nothing changed. Switch accounts in TikTok, then try again.' },
  youtube_not_set_up: { kind: 'bad', text: 'YouTube posting has not been set up on this site yet. Nothing changed.' },
  youtube_cancelled: { kind: 'bad', text: 'You cancelled on Google, so nothing changed.' },
  youtube_refused: { kind: 'bad', text: 'Google did not finish the sign-in. Nothing changed. Try again in a minute.' },
  youtube_down: { kind: 'bad', text: 'We could not reach Google. Nothing changed. Try again in a minute.' },
  youtube_scopes: { kind: 'bad', text: 'Own Your Post needs both boxes Google shows: uploading videos and seeing your channel. Nothing changed. Press Connect with YouTube again and leave both ticked.' },
  youtube_no_channel: { kind: 'bad', text: 'That Google account has no YouTube channel. Nothing changed. Sign in with the account that owns the channel.' },
  wrong_youtube_account: { kind: 'bad', text: 'You approved with a different YouTube channel than this one. Nothing changed. Its handle here must be the channel\'s @handle. Pick the right Google account or channel, then try again.' },
  youtube_has_posts: { kind: 'bad', text: 'This account has posts on their way that were set up for posting by hand. Post or cancel those first, then connect.' },
  youtube_use_main_address: { kind: 'bad', text: 'You were on an old address for this site. You are on the right one now. Press Connect with YouTube again.' },
  tiktok_use_main_address:{ kind: 'bad', text: 'You were on an old address for this site. You are on the right one now. Press Connect with TikTok again.' },
};

/**
 * The notice for a page address. `added_not_auto` carries a second word, `why`, naming what stopped
 * posting-by-itself from being switched on; its sentence is added, without "Nothing changed", because the
 * account was linked.
 */
export function accountNotice(notice: unknown, why?: unknown): AccountNotice | undefined {
  const n = typeof notice === 'string' ? ACCOUNT_NOTICES[notice] : undefined;
  if (!n || notice !== 'added_not_auto') return n;
  const reason = typeof why === 'string' ? ACCOUNT_NOTICES[why] : undefined;
  return { kind: 'bad', text: `${n.text} ${(reason?.text ?? 'the sign-in did not go through.').replace(/ ?Nothing changed\./g, '')}` };
}

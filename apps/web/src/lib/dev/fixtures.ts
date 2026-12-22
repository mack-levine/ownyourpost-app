// Made-up businesses, accounts, posts and photos for practice mode (see fixture-client.ts).
// Every row is invented. Times are set around "now" so the calendar always has a past and a future.
type Row = Record<string, unknown>;

export const FIXTURE_USER = { id: '00000000-0000-4000-8000-000000000001', email: 'practice@example.test' };
const ORG = '00000000-0000-4000-8000-0000000000aa';
const id = (group: number, n: number) => `00000000-0000-4000-8000-${String(group).padStart(4, '0')}${String(n).padStart(8, '0')}`;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const picture = (label: string, a: string, b: string) => 'data:image/svg+xml;utf8,' + encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800" viewBox="0 0 800 800"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="800" height="800" fill="url(#g)"/><circle cx="620" cy="190" r="110" fill="#fff" opacity=".18"/><rect x="90" y="470" width="380" height="230" rx="24" fill="#fff" opacity=".16"/><text x="90" y="420" font-family="Georgia,serif" font-size="64" fill="#fff">${label}</text></svg>`);

let cache: { at: number; tables: Record<string, Row[]> } | null = null;

function build(): Record<string, Row[]> {
  const now = Date.now();
  const at = (ms: number) => new Date(now + ms).toISOString();
  // A time today or on a later/earlier day at a fixed local-ish hour, so days look like real days.
  const day = (offset: number, hour: number, minute = 0) => {
    const d = new Date(now + offset * DAY);
    d.setHours(hour, minute, 0, 0);
    return d.toISOString();
  };

  const workspaces: Row[] = [
    { id: id(1, 1), org_id: ORG, name: "Pine Hill Pottery", timezone: 'America/New_York' },
    { id: id(1, 2), org_id: ORG, name: 'Night Owl', timezone: 'America/New_York' },
    { id: id(1, 3), org_id: ORG, name: 'Studio Notes', timezone: 'America/New_York' },
    // Own Your Replies practice campaign (docs/replies.md). A made-up bakery; nothing about it is real.
    { id: id(1, 4), org_id: ORG, name: "Jack's Cookies", timezone: 'America/New_York' },
  ];
  const [zip, nightowl, builds, jacks] = workspaces.map((w) => w.id as string) as [string, string, string, string];

  const acct = (n: number, workspace_id: string, platform: string, handle: string, publish_mode = 'assisted', status = 'active'): Row =>
    ({ id: id(2, n), workspace_id, platform, handle, publish_mode, status, removed_at: null, display_name: null });
  const social_accounts: Row[] = [
    acct(1, zip, 'instagram', 'pinehillpottery'), acct(2, zip, 'facebook_page', 'pinehillpottery'),
    acct(3, zip, 'x', 'pinehillpottery'), acct(4, zip, 'bluesky', 'pinehillpottery.bsky.social', 'auto'),
    acct(5, zip, 'threads', 'pinehillpottery', 'auto'), acct(6, zip, 'tiktok', 'pinehillpottery'),
    acct(7, zip, 'youtube', 'pinehillpottery'), acct(8, zip, 'pinterest', 'pinehillpottery'),
    acct(9, nightowl, 'x', 'nightowl_comics'), acct(10, nightowl, 'bluesky', 'nightowlcomics.bsky.social', 'auto', 'needs_reauth'),
    acct(11, builds, 'x', 'studio__notes'), acct(12, builds, 'linkedin', 'studionotes'),
    acct(13, jacks, 'instagram', 'jackscookies.practice', 'auto'), acct(14, jacks, 'facebook_page', 'jackscookies.practice'),
  ];
  const account = (n: number) => social_accounts[n - 1]!;

  const media_assets: Row[] = [
    ['Kiln day', '#2347c5', '#7aa2ff', 'A shelf of blue-glazed mugs cooling outside the kiln'],
    ['Glaze', '#c5472f', '#f2a25c', 'A row of glaze test tiles in rust, cream and green'],
    ['Wheel', '#1d7a5a', '#8fd6ab', 'Hands centering a lump of clay on the wheel'],
    ['Skulls', '#3a2a6b', '#b08cff', null],
    ['Launch', '#1c1c1e', '#6b6b73', 'A laptop on a desk showing a build log'],
    ['Gift', '#b0306a', '#ff9cc4', null],
    ['Cookies', '#7a4a1d', '#e8b86b', 'A tray of brown butter chocolate chip cookies on a cooling rack'],
  ].map(([label, a, b, alt], i) => ({
    id: id(3, i + 1), workspace_id: i === 3 ? nightowl : i === 4 ? builds : i === 6 ? jacks : zip, mime: 'image/jpeg', width: 1600, height: 1600,
    bytes: 240_000 + i * 61_000, alt_text: alt, r2_key: `ws/practice/originals/${i + 1}/photo-${i + 1}.jpg`,
    created_at: at(-(i + 1) * DAY), preview: picture(label as string, a as string, b as string), post_media: [] as Row[],
  }));

  interface T { account: number; status: string; caption?: string; permalink?: string; error?: [string, string]; delayMin?: number; confirmation?: string; inApp?: string }
  let seq = 0;
  const posts: Row[] = [];
  const post_targets: Row[] = [];
  const state_transitions: Row[] = [];
  const alerts: Row[] = [];
  const metrics_snapshots: Row[] = [];

  const post = (workspace_id: string, when: string | null, caption: string, targets: T[], opts: { media?: number[]; label?: string; deleted?: boolean } = {}) => {
    seq++;
    const postId = id(4, seq);
    const statuses = targets.map((t) => t.status);
    const liveStatuses = statuses.filter((s) => s !== 'cancelled');
    const status = !liveStatuses.length ? 'cancelled'
      : liveStatuses.includes('failed') ? 'failed'
      : liveStatuses.every((s) => s === 'published') ? 'published'
      : liveStatuses.some((s) => s === 'published') ? 'partially_published'
      : liveStatuses.some((s) => s === 'awaiting_owner' || s === 'publishing') ? 'publishing'
      : liveStatuses.some((s) => s === 'pending_approval') ? 'pending_approval'
      : liveStatuses.every((s) => s === 'draft') ? 'draft' : 'scheduled';
    const post_media = (opts.media ?? []).map((m, position) => ({ position, asset_id: id(3, m), media_assets: media_assets[m - 1]! }));
    for (const m of post_media) (m.media_assets.post_media as Row[]).push({ post_id: postId });
    const row: Row = {
      id: postId, workspace_id, base_caption: caption, status, scheduled_at: when, scheduled_tz: 'America/New_York', campaign: opts.label ?? null,
      content_version: 1, created_at: at(-seq * HOUR), updated_at: at(-seq * HOUR), deleted_at: opts.deleted ? at(-2 * HOUR) : null,
      post_media, post_targets: [] as Row[], workspaces: workspaces.find((w) => w.id === workspace_id),
    };
    targets.forEach((t, i) => {
      const targetId = id(5, seq * 10 + i);
      const published_at = t.status === 'published' && when ? new Date(new Date(when).getTime() + (t.delayMin ?? 0) * 60_000).toISOString() : null;
      const target: Row = {
        id: targetId, post_id: postId, account_id: account(t.account).id, status: t.inApp ? 'cancelled' : t.status, scheduled_in_app: t.inApp ?? null, post_type: post_media.length ? 'feed_image' : 'text',
        overrides: t.caption ? { caption: t.caption } : {}, permalink: t.permalink ?? null,
        confirmation: t.status === 'published' ? (t.confirmation ?? (account(t.account).publish_mode === 'auto' ? 'read_back' : 'owner_marked')) : null,
        published_at, due_at: when, last_error_message: t.error?.[0] ?? null, last_error_action: t.error?.[1] ?? null,
        social_accounts: account(t.account), posts: row,
      };
      (row.post_targets as Row[]).push(target);
      post_targets.push(target);
      state_transitions.push({ id: seq * 100 + i, target_id: targetId, from_status: null, to_status: when ? 'scheduled' : 'draft', reason: 'created in the composer', at: at(-seq * HOUR - DAY) });
      if (t.status === 'published') state_transitions.push({ id: seq * 100 + i + 50, target_id: targetId, from_status: 'scheduled', to_status: 'published', reason: account(t.account).publish_mode === 'auto' ? 'posted and checked live' : 'owner marked it posted', at: published_at });
      if (t.status === 'awaiting_owner') alerts.push({
        id: id(6, seq * 10 + i), workspace_id, target_id: targetId, severity: 'amber', code: 'assisted.your_turn', resolved_at: null, created_at: when,
        message: `Time to post on ${account(t.account).platform === 'x' ? 'X' : 'Instagram'}.`, action: 'Open it, post, then mark it posted.', post_targets: { post_id: postId },
      });
      if (t.status === 'failed') alerts.push({
        id: id(6, seq * 10 + i), workspace_id, target_id: targetId, severity: 'red', code: 'publish.failed', resolved_at: null, created_at: when,
        message: t.error?.[0] ?? 'A post did not go out.', action: t.error?.[1] ?? 'Open the post to see what to do.', post_targets: { post_id: postId },
      });
    });
    posts.push(row);
    return row;
  };
  const results = (p: Row, index: number, numbers: Record<string, number>, source = 'entered by hand') => {
    const target = (p.post_targets as Row[])[index]!;
    for (const [metric, value] of Object.entries(numbers)) {
      metrics_snapshots.push({ id: metrics_snapshots.length + 1, target_id: target.id, captured_at: at(-HOUR), metric, value, source_field: source });
    }
  };

  // Pine Hill Pottery: a busy week.
  const z1 = post(zip, day(-6, 9), 'Glaze test, round two: the green went brown in the kiln again. Guess which tile was supposed to be sage.', [
    { account: 1, status: 'published', permalink: 'https://www.instagram.com/p/practice1/', delayMin: 12 },
    { account: 2, status: 'published', permalink: 'https://www.facebook.com/pinehillpottery/posts/practice1', delayMin: 14 },
    { account: 4, status: 'published', permalink: 'https://bsky.app/profile/pinehillpottery.bsky.social/post/practice1' },
  ], { media: [2], label: 'Glaze tests' });
  results(z1, 0, { likes: 84, comments: 9, shares: 6, views: 1310 });
  results(z1, 1, { likes: 31, comments: 4, shares: 11, views: 620 });
  results(z1, 2, { likes: 12, comments: 1, shares: 3 }, 'Bluesky');
  const z2 = post(zip, day(-4, 12), 'Store mugs are all the same mug. Every Pine Hill mug has a thumb rest pressed by whoever threw it.', [
    { account: 3, status: 'published', permalink: 'https://x.com/pinehillpottery/status/practice2', delayMin: 95 },
    { account: 4, status: 'published', permalink: 'https://bsky.app/profile/pinehillpottery.bsky.social/post/practice2' },
    { account: 5, status: 'published', permalink: 'https://www.threads.net/@pinehillpottery/post/practice2' },
  ]);
  results(z2, 0, { likes: 19, comments: 2, shares: 4, views: 870 });
  results(z2, 1, { likes: 7, comments: 0, shares: 1 }, 'Bluesky');
  post(zip, day(-3, 8, 4), 'Studio closed Monday for a kiln repair. Wednesday class still meets, bring an apron.', [
    { account: 3, status: 'published', delayMin: 240 },
    { account: 4, status: 'published', permalink: 'https://bsky.app/profile/pinehillpottery.bsky.social/post/practice3' },
  ]);
  post(zip, day(-1, 7, 30), 'Tomorrow is kiln day. Forty mugs, twelve bowls and one teapot that may or may not survive.', [
    { account: 3, status: 'awaiting_owner' },
    { account: 4, status: 'published', permalink: 'https://bsky.app/profile/pinehillpottery.bsky.social/post/practice4' },
    { account: 1, status: 'awaiting_owner', caption: 'Tomorrow is kiln day! Forty mugs, twelve bowls and one teapot that may or may not survive. The shop restocks Saturday.' },
  ], { media: [1], label: 'Kiln day' });
  post(zip, at(-40 * 60_000), 'The kiln is open. The teapot made it. The lid did not.', [
    { account: 3, status: 'awaiting_owner' },
    { account: 5, status: 'failed', error: ['Threads signed Own Your Post out of this account.', 'Connect it again on the Accounts page, then press Retry.'] },
  ], { label: 'Kiln day' });
  post(zip, at(3 * HOUR), 'Saturday restock: speckled mugs, the wide ramen bowls, and six of the sage planters everyone asked about.', [
    { account: 1, status: 'scheduled' }, { account: 2, status: 'scheduled' }, { account: 4, status: 'scheduled' },
  ], { media: [3] });
  post(zip, day(1, 10), 'Gift cards for the six-week wheel class are back. Clay, glaze and two firings included.', [
    { account: 3, status: 'scheduled' }, { account: 4, status: 'scheduled' }, { account: 2, status: 'scheduled' },
  ], { label: 'Gift' , media: [6] });
  post(zip, day(1, 19), 'Watch a lump of clay turn into a mug in forty seconds.', [{ account: 6, status: 'cancelled', inApp: 'TikTok Studio' }]);
  post(zip, day(1, 20), 'Saturday restock: speckled mugs, the wide ramen bowls, and six of the sage planters everyone asked about.', [
    { account: 1, status: 'cancelled', inApp: 'Instagram' }, { account: 2, status: 'cancelled', inApp: 'Meta Business Suite' }, { account: 3, status: 'scheduled' },
  ], { media: [3] });
  post(zip, day(2, 9), 'How a Pine Hill mug gets made: thrown, trimmed, dried for a week, fired twice.', [
    { account: 7, status: 'scheduled' }, { account: 8, status: 'scheduled' },
  ], { media: [2, 1] });
  post(zip, day(3, 12, 30), 'Wednesday class made their first bowls. Some are bowls. Some are plates now.', [
    { account: 1, status: 'pending_approval' }, { account: 5, status: 'pending_approval' },
  ], { media: [3] });
  post(zip, day(5, 8), 'Kiln day is Friday. Last call to drop off class pieces for the glaze firing.', [
    { account: 3, status: 'scheduled' }, { account: 4, status: 'scheduled' }, { account: 5, status: 'scheduled' }, { account: 1, status: 'scheduled' },
  ], { label: 'Kiln day' });
  post(zip, day(8, 9), 'Holiday orders close December 12 so everything can be fired and wrapped in time.', [
    { account: 2, status: 'scheduled' }, { account: 8, status: 'scheduled' },
  ], { label: 'Gift' });
  post(zip, day(12, 11), 'The December mug has a snowflake pressed into the handle. Thirty made.', [{ account: 1, status: 'scheduled' }, { account: 4, status: 'scheduled' }]);
  post(zip, null, 'This month at the studio: 212 pieces fired, 9 cracked, 1 very surprising glaze.', [
    { account: 1, status: 'draft' }, { account: 3, status: 'draft' },
  ]);
  post(zip, null, 'A student told us the wheel is the only hour of the week her phone stays in her bag.', [{ account: 5, status: 'draft' }]);
  post(zip, day(2, 15), 'An older idea we decided not to run.', [{ account: 3, status: 'cancelled' }]);
  post(zip, day(4, 15), 'A post that was deleted yesterday.', [{ account: 3, status: 'cancelled' }], { deleted: true });

  // Night Owl: lighter, with a connection that needs a look.
  post(nightowl, day(-2, 20), 'New comics day haul is in. The horror shelf got a whole extra row of skulls.', [
    { account: 9, status: 'published', permalink: 'https://x.com/nightowl_comics/status/practice5', delayMin: 6 },
  ], { media: [4] });
  post(nightowl, day(0, 20), 'Open late tonight: board game table from 7, bring your own snacks.', [
    { account: 9, status: 'scheduled' }, { account: 10, status: 'scheduled' },
  ]);
  post(nightowl, day(3, 12), 'Pull list holders: your box is ready at the counter.', [{ account: 9, status: 'scheduled' }]);
  post(nightowl, null, 'Every series we stock, on one shelf map.', [{ account: 9, status: 'draft' }]);

  // Jack's Cookies: the Own Your Replies practice campaign. One post went out last week, the menu post is next.
  post(jacks, day(-6, 9), 'Last week: the oatmeal raisin sold out by ten. Comment MENU for the full list.', [
    { account: 13, status: 'published', permalink: 'https://www.instagram.com/p/practicejacks1/', delayMin: 2 },
  ], { media: [7], label: 'Weekly menu' });
  post(jacks, day(2, 8), "This week's cookie menu is here. Brown butter chocolate chip is back. Comment MENU and we'll send you the full list.", [
    { account: 13, status: 'scheduled' }, { account: 14, status: 'scheduled' },
  ], { media: [7], label: 'Weekly menu' });
  post(jacks, null, 'Saturday pickup window moves to 9 to noon starting next week.', [{ account: 13, status: 'draft' }]);

  // Studio Notes: mostly drafts.
  post(builds, day(-5, 9), 'the scheduling tool posted on its own this week... then nothing went out... turns out i never connected an account to it', [
    { account: 11, status: 'published', permalink: 'https://x.com/studio__notes/status/practice6', delayMin: 30 },
  ]);
  post(builds, day(2, 9), 'shipped dark mode for the habit tracker today... took three tries to get the charts readable', [
    { account: 11, status: 'scheduled' }, { account: 12, status: 'scheduled' },
  ], { media: [5] });
  post(builds, null, 'anything an app posts while it is in development mode can only be seen by people with a role on that app', [{ account: 11, status: 'draft' }]);

  const memberships: Row[] = workspaces.map((w) => ({ user_id: FIXTURE_USER.id, workspace_id: w.id, role: 'owner', workspaces: w }));
  const workspace_holds: Row[] = [
    { workspace_id: zip, blocked_platforms: ['linkedin'], require_child_consent: true, require_owner_approval_for_changes: false, lock_account_names: false },
    { workspace_id: nightowl, blocked_platforms: [], require_child_consent: false, require_owner_approval_for_changes: false, lock_account_names: false },
    { workspace_id: builds, blocked_platforms: [], require_child_consent: false, require_owner_approval_for_changes: false, lock_account_names: false },
    { workspace_id: jacks, blocked_platforms: [], require_child_consent: false, require_owner_approval_for_changes: false, lock_account_names: false },
  ];
  const audit_log: Row[] = [
    ['post.create', -2 * HOUR], ['target.published', -5 * HOUR], ['post.revise', -9 * HOUR], ['media.delete', -26 * HOUR],
    ['account.connect', -3 * DAY], ['post.delete', -4 * DAY], ['member.role', -6 * DAY],
  ].map(([action, ms], i) => ({
    id: i + 1, workspace_id: zip, actor_kind: i === 1 ? 'system' : 'user', actor_id: FIXTURE_USER.id, action, subject_type: 'post',
    subject_id: posts[i]!.id, before: null, after: i === 1 ? { status: 'published' } : null, at: at(ms as number),
  }));

  alerts.push({
    id: id(6, 9999), workspace_id: nightowl, target_id: null, severity: 'red', code: 'account.needs_reauth', resolved_at: null, created_at: at(-3 * HOUR),
    message: 'Bluesky signed Own Your Post out of nightowlcomics.bsky.social.', action: 'Connect it again on the Accounts page.',
  });

  // Accounts that say something different, for "Match the others". X matches it already, with the link left out.
  post(zip, day(2, 11), 'Glaze night is back Thursday. Bring a mug, leave with a better one.\nSave a spot? pinehillpots.example.com/glaze', [
    { account: 5, status: 'scheduled' }, { account: 4, status: 'scheduled' },
    { account: 3, status: 'scheduled', caption: 'Glaze night, Thursday! Free clay for the first ten.' },
    { account: 7, status: 'scheduled', caption: 'Pottery glaze night: what to expect' },
  ]);
  post(zip, day(3, 11), 'The big kiln is fixed.\nSee it? pinehillpots.example.com/kiln', [
    { account: 5, status: 'scheduled' }, { account: 3, status: 'scheduled', caption: 'The big kiln is fixed.' },
  ]);

  const showId = id(8, 1);
  const slideCopy = [
    ['hook', 'Five things to know before your first wheel class', 18],
    ['point', 'Wear clothes you are happy to get clay on. You will.', 62],
    ['point', 'Short nails help. Long ones leave grooves in every wall.', 64],
    ['point', 'Your first bowl will wobble. Keep it anyway.', 60],
    ['closer', 'Six weeks in, the wobble is gone. The first bowl stays on the shelf.', 66],
  ] as const;
  const plates: [string, string][] = [['#1d3a5f', '#e7b15a'], ['#24352e', '#d7c4a3'], ['#3a2a22', '#e8d7c3'], ['#14261c', '#8fbfa8'], ['#1d3a5f', '#c47a4a']];
  const slideshow_slides: Row[] = slideCopy.map(([role, body, y], i) => ({
    id: id(8, i + 2), slideshow_id: showId, workspace_id: zip, position: i, role, body,
    text_style: 'outline', text_color: '#ffffff', align: 'center', y_percent: y, darken: 32,
    image_source: 'plate', image_credit: null, plate_from: plates[i]![0], plate_to: plates[i]![1], media_asset_id: null,
  }));
  const slideshows: Row[] = [{
    id: showId, workspace_id: zip, format_key: 'parenting-bedtime-list', format_name: 'Bedtime list',
    title: 'Five things to know before your first wheel class', hook: slideCopy[0][1],
    caption: "Five things to know before your first wheel class. Pine Hill Pottery runs six-week classes on Wednesdays.",
    hashtags: ['pottery', 'wheelthrowing', 'ceramics'], aspect: '9:16', status: 'draft', post_id: null,
    updated_at: at(-HOUR), created_at: at(-2 * HOUR),
  }];
  const slideshow_brands: Row[] = [{
    workspace_id: zip, product_name: "Pine Hill Pottery", product_url: 'https://pinehillpots.example',
    description: 'A small pottery studio that sells handmade mugs and bowls and teaches six-week wheel classes.',
    voice: 'Warm, specific, short sentences. A little self-mocking about cracked pieces.', audience: 'Adults who want a hands-on hobby, and gift buyers',
    niche: 'parenting', image_policy: 'illustrated', image_keywords: ['pottery', 'clay', 'mug', 'kiln'],
    plug_mode: 'caption', shows_children: false, extra_banned: [], research_opt_in: true,
  }];

  return {
    workspaces, memberships, social_accounts, media_assets, posts, post_targets, state_transitions, alerts, metrics_snapshots,
    workspace_holds, audit_log, approvals: [], push_subscriptions: [], org_owners: [{ org_id: ORG, user_id: FIXTURE_USER.id }],
    slideshow_brands, slideshows, slideshow_slides, slideshow_formats: [], engine_config: [{ key: 'app_url', value: 'http://localhost:3111' }],
  };
}

/** The practice tables, rebuilt every few minutes so "now" stays now. */
export function fixtureTables(): Record<string, Row[]> {
  if (!cache || Date.now() - cache.at > 5 * 60_000) cache = { at: Date.now(), tables: build() };
  return cache.tables;
}

/** Stand-ins for the database functions the app calls. Writes succeed and change nothing. */
export function fixtureRpc(name: string, args: Record<string, unknown>): unknown {
  const t = fixtureTables();
  switch (name) {
    case 'list_members':
      return [
        { user_id: FIXTURE_USER.id, email: FIXTURE_USER.email, role: 'owner' },
        { user_id: id(9, 2), email: 'editor@example.test', role: 'editor' },
        { user_id: id(9, 3), email: 'approver@example.test', role: 'approver' },
      ];
    case 'create_post':
    case 'create_post_with_threads': return (t.posts!.find((p) => p.status === 'scheduled' && p.workspace_id === args.p_workspace_id) ?? t.posts!.find((p) => p.status === 'scheduled'))!.id;
    case 'create_workspace': return t.workspaces![0]!.id;
    case 'add_assisted_account': return t.social_accounts![0]!.id;
    case 'is_operator': return true;
    case 'workspace_order': return t.workspaces!.map((w, place) => ({ id: w.id, place }));
    case 'engine_platform_app': return null;
    default: return null;
  }
}

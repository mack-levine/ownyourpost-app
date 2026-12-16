import type { Metadata } from 'next';
import Link from 'next/link';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { isOperator, metaReady as readMetaReady, platformAppId } from '@/lib/platform-apps';
import { xMonthlyCap } from '@/lib/x-connect';
import { PLATFORM_LABELS } from '@/lib/platforms';
import { Icon } from '@/app/ui/icons';
import { Pf, handleText } from '@/app/ui/platform';
import { userClient } from '@/lib/supabase/server';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { PlatformGrid } from '@/app/ui/platform-grid';
import { accountNotice } from '@/lib/account-notices';
import { LINK_FAILED, META_PLATFORMS, PASTE_PLATFORMS } from '@/lib/link-accounts';
import { PASTE_WORDS, PasteFields, PasteSteps } from '@/app/ui/paste-fields';
import { connectBluesky, connectLinkedIn, connectMastodon, connectMeta, connectPasted, connectPinterest, connectTikTok, connectX, connectYouTube, postByHand, removeAccount, setCrosspostDefault, setXPremium } from './actions';
import { X_PREMIUM_MAX } from '@sentstamp/connectors';

export const metadata: Metadata = { title: 'Accounts' };

const label = (platform: string) => PLATFORM_LABELS[platform as keyof typeof PLATFORM_LABELS] ?? platform;

const STATUS_NOTES: Record<string, string> = {
  needs_reauth: 'Needs to be connected again',
  limited: 'Limited by the platform',
  revoked: 'Access was taken away',
};

const CONNECT_NAME: Record<string, string> = { threads: 'Threads', instagram: 'Instagram', facebook_page: 'Facebook' };

/** What a person should know before approving Own Your Post on each platform. */
const CONNECT_WORDS: Record<string, (handle: string) => string> = {
  threads: (h) => `Threads will ask you to approve Own Your Post. Be signed in to Threads as @${h} first. Own Your Post never sees your password, and you can remove it in Threads at any time. Photos go out too. Threads also asks to let Own Your Post read each post's views, likes, replies and shares; an account connected before December 2026 needs connecting again for that.`,
  instagram: (h) => `Instagram will ask you to sign in as @${h} and approve Own Your Post. It must be a business or creator account. Own Your Post never sees your password, and you can remove it in Instagram at any time. Photos (JPEG, no taller than 4:5) and one video as a Reel go out. Words alone do not, because Instagram does not take them. Instagram also asks to let Own Your Post read each post's views, reach, shares and saves; an account connected before December 2026 needs connecting again for those.`,
  facebook_page: () => 'Facebook will ask you to approve Own Your Post and choose the Page. Own Your Post never sees your password, and you can remove it in Facebook at any time. Words, photos and one upright video of up to 90 seconds as a Reel go out. After the first post, open its link while signed out of Facebook to check that everyone can see it. Facebook also asks to let Own Your Post read each post’s views and reach; a Page connected before December 2026 needs connecting again for those.',
};

export default async function AccountsPage({ params, searchParams }: PageProps<'/w/[workspaceId]/accounts'>) {
  const { workspaceId } = await params;
  const { notice, why, p, cancelled, remove } = await searchParams;
  const { workspace, role, userId } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const supabase = await userClient();
  const [{ data: accounts, error }, { data: holds }] = await Promise.all([
    supabase.from('social_accounts').select('id, platform, handle, status, publish_mode, caption_max, crosspost_default, token_expires_at')
      .eq('workspace_id', workspaceId).is('removed_at', null).order('platform').order('handle'),
    supabase.from('workspace_holds').select('blocked_platforms').eq('workspace_id', workspaceId).maybeSingle(),
  ]);
  const blocked = new Set<string>(holds?.blocked_platforms ?? []);
  const n = accountNotice(notice, why);
  const removable = can(role, 'account.disconnect');
  const connectable = can(role, 'account.connect');
  const [metaReady, operator] = connectable ? await Promise.all([readMetaReady(), isOperator(userId)]) : [new Set<string>(), false];
  const tiktokReady = !!(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET);
  const youtubeReady = connectable && accounts?.some((a) => a.platform === 'youtube') ? !!(await platformAppId('youtube')) : false;
  const pinterestReady = connectable && accounts?.some((a) => a.platform === 'pinterest') ? !!(await platformAppId('pinterest')) : false;
  const linkedinReady = connectable && accounts?.some((a) => a.platform === 'linkedin') ? !!(await platformAppId('linkedin')) : false;
  const xReady = connectable && accounts?.some((a) => a.platform === 'x')
    ? !!(await platformAppId('x')) && (await xMonthlyCap()) !== 0 : false;
  const confirming = removable && typeof remove === 'string' ? accounts?.find((a) => a.id === remove) : undefined;
  const cancelledCount = typeof cancelled === 'string' ? Number(cancelled) : 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Accounts</h1>
          <p className="sub">Where {workspace.name} posts, and who presses the button</p>
        </div>
        <div className="row">
          {connectable && <a className="button secondary" href="#add"><Icon name="link" /> Link an account</a>}
          {!!accounts?.length && can(role, 'post.draft') && <Link className="button" href={`/w/${workspaceId}/posts/new`}><Icon name="plus" /> New post</Link>}
        </div>
      </div>
      {confirming && (
        <section className="card notice warn" role="alertdialog" aria-labelledby="confirm-title">
          <h2 id="confirm-title">Remove {label(confirming.platform)} @{confirming.handle} from {workspace.name}?</h2>
          <p>Posts waiting for it are cancelled. Posts that already went out keep their record. You can add it again any time.</p>
          <div className="row">
            <form action={removeAccount.bind(null, workspaceId, confirming.id)}>
              <button type="submit">Yes, remove it</button>
            </form>
            <Link className="button secondary" href={`/w/${workspaceId}/accounts`}>Keep it</Link>
          </div>
        </section>
      )}

      <section className="card">
        <h2>Connected accounts</h2>
        {n && (
          <p className={`notice ${n.kind}`} role="status">
            {n.text}{notice === 'removed' && cancelledCount > 0 ? ` ${cancelledCount} waiting post${cancelledCount === 1 ? ' was' : 's were'} cancelled.` : ''}
          </p>
        )}
        {error && <p className="notice bad">We could not load accounts. Refresh to try again.</p>}
        {!error && !accounts?.length && <p className="muted">No accounts yet. Link one below to start scheduling.</p>}
        {!!accounts?.length && (
          <ul className="list">
            {accounts.map((a) => (
              <li key={a.id} className="item">
                <div className="grow">
                  <div className="row" style={{ gap: 10 }}>
                    <Pf platform={a.platform} large />
                    <div>
                      <strong>{label(a.platform)}</strong> <span className="muted">{handleText(a.platform, a.handle)}</span>
                      <div className="chips" style={{ marginTop: 2 }}>
                        <span className={`chip ${a.publish_mode === 'assisted' ? 'grey' : 'green'}`}>{a.publish_mode === 'assisted' ? 'You post, we remind you' : 'Posts automatically'}</span>
                        {STATUS_NOTES[a.status] && <span className="chip red">{STATUS_NOTES[a.status]}</span>}
                      </div>
                    </div>
                  </div>
                  {a.platform === 'bluesky' && connectable && (a.publish_mode === 'assisted' || a.status !== 'active') && (
                    <details>
                      <summary>{a.publish_mode === 'assisted' ? 'Turn on automatic posting' : 'Connect again'}</summary>
                      <ol className="plain">
                        <li>
                          In Bluesky, open{' '}
                          <a href="https://bsky.app/settings/app-passwords" target="_blank" rel="noopener noreferrer">Settings, Privacy and security, App passwords</a>{' '}
                          and add one. Call it Own Your Post.
                        </li>
                        <li>Paste it below. It looks like xxxx-xxxx-xxxx-xxxx.</li>
                      </ol>
                      <form action={connectBluesky.bind(null, workspaceId, a.id)} className="stack">
                        <label>
                          App password for @{a.handle}
                          <input name="app_password" type="password" required minLength={19} maxLength={19} placeholder="xxxx-xxxx-xxxx-xxxx"
                            autoComplete="off" autoCapitalize="none" spellCheck={false} />
                        </label>
                        <div className="row"><button type="submit">Connect</button></div>
                      </form>
                      <p className="muted">
                        We use it once to sign in and do not keep it. An app password can post but cannot change your
                        Bluesky password or delete the account, and you can remove it in Bluesky at any time. Photos go out too,
                        up to 4 a post.
                      </p>
                    </details>
                  )}
                  {META_PLATFORMS.has(a.platform) && connectable && (a.publish_mode === 'assisted' || a.status !== 'active') && (
                    <details>
                      <summary>{a.publish_mode === 'assisted' ? 'Turn on automatic posting' : 'Connect again'}</summary>
                      {metaReady.has(a.platform) ? (
                        <>
                          <p className="muted">{CONNECT_WORDS[a.platform]?.(a.handle)}</p>
                          <form action={connectMeta.bind(null, workspaceId, a.id)}>
                            <div className="row"><button type="submit">Connect with {CONNECT_NAME[a.platform]}</button></div>
                          </form>
                        </>
                      ) : (
                        <p className="muted">
                          Own Your Post’s connection to {CONNECT_NAME[a.platform]} has not been set up on this site yet.{' '}
                          {operator ? <Link href={`/setup#${a.platform}`}>Set it up (about 15 minutes, once)</Link> : 'Ask the person who runs this site.'}
                        </p>
                      )}
                    </details>
                  )}
                  {a.platform === 'mastodon' && connectable && (a.publish_mode === 'assisted' || a.status !== 'active') && (
                    <details>
                      <summary>{a.publish_mode === 'assisted' ? 'Turn on automatic posting' : 'Connect again'}</summary>
                      <p className="muted">
                        Your Mastodon server will ask you to approve Own Your Post. Be signed in there as @{a.handle} first. Own Your Post never
                        sees your password, and you can remove it under Preferences, Account, Authorized apps. Words, up to 4 photos and
                        one video go out.
                      </p>
                      <form action={connectMastodon.bind(null, workspaceId, a.id)}>
                        <div className="row"><button type="submit">Connect with Mastodon</button></div>
                      </form>
                    </details>
                  )}
                  {PASTE_PLATFORMS.has(a.platform) && connectable && (a.publish_mode === 'assisted' || a.status !== 'active') && (
                    <details>
                      <summary>{a.publish_mode === 'assisted' ? 'Turn on automatic posting' : 'Connect again'}</summary>
                      <PasteSteps platform={a.platform} />
                      <form action={connectPasted.bind(null, workspaceId, a.id)} className="stack">
                        <PasteFields platform={a.platform} required />
                        <div className="row"><button type="submit">Connect</button></div>
                      </form>
                      <p className="muted">{PASTE_WORDS[a.platform]}</p>
                    </details>
                  )}
                  {a.platform === 'pinterest' && connectable && (a.publish_mode === 'assisted' || a.status !== 'active') && (
                    <details>
                      <summary>{a.publish_mode === 'assisted' ? 'Turn on automatic posting' : 'Connect again'}</summary>
                      {pinterestReady ? (
                        <>
                          <p className="muted">
                            Pinterest will ask you to approve Own Your Post. Be signed in as {a.handle} first; it must be a business account.
                            Own Your Post never sees your password. One photo or one video goes out as a Pin, on the board you pick for each post.
                          </p>
                          <form action={connectPinterest.bind(null, workspaceId, a.id)}>
                            <div className="row"><button type="submit">Connect with Pinterest</button></div>
                          </form>
                        </>
                      ) : (
                        <p className="muted">
                          Own Your Post’s connection to Pinterest has not been set up on this site yet.{' '}
                          {operator ? <Link href="/setup#pinterest">Set it up (once)</Link> : 'Ask the person who runs this site.'}
                        </p>
                      )}
                    </details>
                  )}
                  {a.platform === 'tiktok' && connectable && (a.publish_mode === 'assisted' || a.status !== 'active') && (
                    <details>
                      <summary>{a.publish_mode === 'assisted' ? 'Turn on automatic slideshow posting' : 'Connect again'}</summary>
                      {tiktokReady ? (
                        <>
                          <p className="muted">
                            TikTok will ask you to approve Own Your Post. Be signed in as @{a.handle} first. Own Your Post never sees your
                            password. Photo posts need a verified media address, and public posts need TikTok’s audit. Until then,
                            download the slides from Slideshow Studio and post them yourself.
                          </p>
                          <form action={connectTikTok.bind(null, workspaceId, a.id)}>
                            <div className="row"><button type="submit">Connect with TikTok</button></div>
                          </form>
                        </>
                      ) : (
                        <p className="muted">TikTok posting has not been set up on this site yet. Slideshows can still be downloaded and posted by hand.</p>
                      )}
                    </details>
                  )}
                  {a.platform === 'youtube' && connectable && (a.publish_mode === 'assisted' || a.status !== 'active') && (
                    <details>
                      <summary>{a.publish_mode === 'assisted' ? 'Turn on automatic posting' : 'Connect again'}</summary>
                      {youtubeReady ? (
                        <>
                          <p className="muted">
                            Google will ask you to sign in and let Own Your Post upload videos and see your channel. Pick the account that owns
                            @{a.handle}. Own Your Post never sees your password, and you can remove it in your Google Account under Security at
                            any time. One video goes out per post, and only after a person approves that upload and picks who can see it.
                          </p>
                          <form action={connectYouTube.bind(null, workspaceId, a.id)}>
                            <div className="row"><button type="submit">Connect with YouTube</button></div>
                          </form>
                        </>
                      ) : (
                        <p className="muted">
                          Own Your Post&apos;s connection to YouTube has not been set up on this site yet.{' '}
                          {operator ? <Link href="/setup#youtube">Set it up</Link> : 'Ask the person who runs this site.'}
                        </p>
                      )}
                    </details>
                  )}
                  {a.platform === 'x' && connectable && (a.publish_mode === 'assisted' || a.status !== 'active') && (
                    <details>
                      <summary>{a.publish_mode === 'assisted' ? 'Turn on automatic posting' : 'Connect again'}</summary>
                      {xReady ? (
                        <>
                          <p className="muted">
                            X will ask you to approve Own Your Post. Be signed in to X as @{a.handle} first. Own Your Post never sees your
                            password, and you can remove it in X under Settings, Security and account access, Apps and sessions. Words, up to
                            4 photos or one video go out. X charges this site for each post, so if its X credit or limit runs out,
                            posting stops and you are told.
                          </p>
                          <form action={connectX.bind(null, workspaceId, a.id)}>
                            <div className="row"><button type="submit">Connect with X</button></div>
                          </form>
                        </>
                      ) : (
                        <p className="muted">
                          Posting to X by itself is not set up on this site yet: it needs X’s app details, and X posting must not be switched off.{' '}
                          {operator ? <Link href="/setup#x">Set it up</Link> : 'Ask the person who runs this site.'} Until then you post it yourself, with the words filled in.
                        </p>
                      )}
                    </details>
                  )}
                  {a.platform === 'linkedin' && connectable && (
                    <details>
                      <summary>{a.publish_mode === 'assisted' ? 'Turn on automatic posting' : 'Connect again'}</summary>
                      {a.publish_mode === 'auto' && a.token_expires_at && (
                        <p className="muted">
                          LinkedIn’s sign-in lasts 60 days and cannot be renewed by itself. This one ends{' '}
                          {new Date(a.token_expires_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: workspace.timezone ?? 'UTC' })}.
                          Connect again before then to keep posting by itself. You also get an alert a week before.
                        </p>
                      )}
                      {linkedinReady ? (
                        <>
                          <p className="muted">
                            LinkedIn will ask you to approve Own Your Post. Be signed in to LinkedIn as the person whose profile this is
                            first. Own Your Post never sees your password, and you can remove it on LinkedIn under Settings, Data privacy,
                            Permitted services. Words, one photo or one video go out, as public posts on your own profile.
                          </p>
                          <form action={connectLinkedIn.bind(null, workspaceId, a.id)}>
                            <div className="row"><button type="submit">Connect with LinkedIn</button></div>
                          </form>
                        </>
                      ) : (
                        <p className="muted">
                          Own Your Post&apos;s connection to LinkedIn has not been set up on this site yet.{' '}
                          {operator ? <Link href="/setup#linkedin">Set it up</Link> : 'Ask the person who runs this site.'} Until then you post it yourself.
                        </p>
                      )}
                    </details>
                  )}
                  {a.platform === 'x' && connectable && (
                    <form action={setXPremium.bind(null, workspaceId, a.id)} className="row" style={{ gap: 8 }}>
                      <label className="check">
                        <input type="checkbox" name="premium" defaultChecked={a.caption_max === X_PREMIUM_MAX} />
                        This account has X Premium (long posts up to {X_PREMIUM_MAX.toLocaleString('en-US')} characters)
                      </label>
                      <button type="submit" className="secondary sm">Save</button>
                    </form>
                  )}
                  {connectable && (
                    <>
                      <form action={setCrosspostDefault.bind(null, workspaceId, a.id)} className="row" style={{ gap: 8 }}>
                        <label className="check">
                          <input type="checkbox" name="on_for_new" defaultChecked={!!a.crosspost_default} />
                          On for new posts
                        </label>
                        <button type="submit" className="secondary sm">Save</button>
                      </form>
                      <p className="muted">New posts start with this account ticked. You can untick it on any post.</p>
                    </>
                  )}
                  {a.publish_mode !== 'assisted' && removable && (
                    <form action={postByHand.bind(null, workspaceId, a.id)}>
                      <ConfirmSubmit label="Go back to posting by hand" confirmLabel="Yes, I'll post by hand" keepLabel="Keep automatic"
                        question="Own Your Post will stop posting to this account and remind you instead." />
                    </form>
                  )}
                </div>
                {removable && (
                  <Link className="button ghost sm" href={`/w/${workspaceId}/accounts?remove=${a.id}`} aria-label={`Remove ${label(a.platform)} @${a.handle}`}>
                    <Icon name="trash" size={15} /> Remove
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="muted">Filed under the wrong business? Remove it here, then add it from the right business&apos;s Accounts page.</p>
      </section>

      {connectable && (
        <section className="card" id="add">
          <div className="card-head">
            <h2>Link an account</h2>
            <Link className="small" href="/link">Link accounts for every business</Link>
          </div>
          <p className="muted">
            Pick a platform and type its handle. On Bluesky, Threads, Instagram, Facebook, X, LinkedIn, Mastodon, Telegram, Discord and Slack Own Your Post can
            post by itself once you approve it.
            On every other platform you press Post yourself, and we remind you at the time with the words and photos ready.
          </p>
          <PlatformGrid
            workspaceId={workspaceId} business={workspace.name} accounts={accounts ?? []} blocked={blocked} mayLink
            metaReady={metaReady} back="accounts" connectHere={false}
            openPlatform={typeof notice === 'string' && LINK_FAILED.has(notice) && typeof p === 'string' ? p : undefined}
          />
        </section>
      )}
    </>
  );
}

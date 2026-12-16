import Link from 'next/link';
import { connectBluesky, connectMastodon, connectMeta, connectPasted, connectLinkedIn, connectPinterest, connectX, linkAccount } from '@/app/w/[workspaceId]/accounts/actions';
import { META_PLATFORMS, PASTE_PLATFORMS, PLATFORM_ORDER, POSTS_ITSELF, handleExample, whatLinkingDoes } from '@/lib/link-accounts';
import { Icon } from './icons';
import { PasteFields, PasteSteps } from './paste-fields';
import { Pf, handleText, platformLabel } from './platform';

export interface GridAccount { id: string; platform: string; handle: string; status: string; publish_mode: string }

/**
 * One tile for every platform. A tile shows the accounts already linked there and opens, in place, the
 * short form that links another: the handle, and for Bluesky an app password if Own Your Post should post by
 * itself. `back` is where the form returns: 'link' for the Link accounts screen, anything else for the
 * business's Accounts page. `connectHere` also puts "post by itself" on each linked account Own Your Post
 * can post to; the Accounts page has those controls in its own list and leaves it off.
 */
export function PlatformGrid({ workspaceId, business, accounts, blocked, mayLink, metaReady, back, connectHere, openPlatform }: {
  workspaceId: string; business: string; accounts: GridAccount[]; blocked: Set<string>; mayLink: boolean; /** Meta platforms whose sign-in is set up on this site. */ metaReady: Set<string>;
  back: 'link' | 'accounts'; connectHere: boolean; openPlatform?: string;
}) {
  return (
    <ul className="plats">
      {PLATFORM_ORDER.map((platform) => {
        const name = platformLabel(platform);
        const linked = accounts.filter((a) => a.platform === platform);
        const off = blocked.has(platform);
        return (
          <li key={platform} className={`plat ${linked.length ? 'on' : ''} ${off ? 'off' : ''}`}>
            <div className="plat-head">
              <Pf platform={platform} large />
              <div className="grow">
                <span className="row" style={{ justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                  <strong className="clip">{name}</strong>
                  {linked.length > 0 && <span className="chip green"><Icon name="check" size={13} /> Linked</span>}
                </span>
                <span className="muted">{off ? `${business} never posts here` : whatLinkingDoes(platform)}</span>
              </div>
            </div>

            {linked.map((a) => {
              const byHand = a.publish_mode === 'assisted';
              const broken = a.status !== 'active';
              return (
                <div key={a.id} className="plat-acct">
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <span className="clip"><strong>{handleText(platform, a.handle)}</strong></span>
                    <span className={`chip ${broken ? 'red' : byHand ? 'grey' : 'green'}`}>
                      {broken ? 'Needs connecting again' : byHand ? 'You post, reminded' : 'Posts by itself'}
                    </span>
                  </div>
                  {connectHere && mayLink && platform === 'bluesky' && (byHand || broken) && (
                    <details>
                      <summary>{byHand ? 'Turn on automatic posting' : 'Connect again'}</summary>
                      <form action={connectBluesky.bind(null, workspaceId, a.id)} className="stack">
                        <input type="hidden" name="back" value={back} />
                        <label>
                          App password for @{a.handle}
                          <input name="app_password" type="password" required minLength={19} maxLength={19} placeholder="xxxx-xxxx-xxxx-xxxx"
                            autoComplete="off" autoCapitalize="none" spellCheck={false} />
                        </label>
                        <p className="muted">
                          Make one in Bluesky under{' '}
                          <a href="https://bsky.app/settings/app-passwords" target="_blank" rel="noopener noreferrer">Settings, Privacy and security, App passwords</a>.
                          Never your main password. We use it once and do not keep it.
                        </p>
                        <div className="row"><button type="submit" className="sm">Connect</button></div>
                      </form>
                    </details>
                  )}
                  {connectHere && mayLink && PASTE_PLATFORMS.has(platform) && (byHand || broken) && (
                    <details>
                      <summary>{byHand ? 'Turn on automatic posting' : 'Connect again'}</summary>
                      <PasteSteps platform={platform} />
                      <form action={connectPasted.bind(null, workspaceId, a.id)} className="stack">
                        <input type="hidden" name="back" value={back} />
                        <PasteFields platform={platform} required />
                        <div className="row"><button type="submit" className="sm">Connect</button></div>
                      </form>
                    </details>
                  )}
                  {connectHere && mayLink && platform === 'pinterest' && (byHand || broken) && (
                    <form action={connectPinterest.bind(null, workspaceId, a.id)}>
                      <input type="hidden" name="back" value={back} />
                      <button type="submit" className="sm secondary">{byHand ? 'Turn on automatic posting' : 'Connect again'}</button>
                    </form>
                  )}
                  {connectHere && mayLink && (platform === 'mastodon' || platform === 'x' || platform === 'linkedin') && (byHand || broken) && (
                    <form action={(platform === 'x' ? connectX : platform === 'linkedin' ? connectLinkedIn : connectMastodon).bind(null, workspaceId, a.id)}>
                      <input type="hidden" name="back" value={back} />
                      <button type="submit" className="sm secondary">{byHand ? 'Turn on automatic posting' : 'Connect again'}</button>
                    </form>
                  )}
                  {connectHere && mayLink && META_PLATFORMS.has(platform) && (byHand || broken) && (
                    metaReady.has(platform) ? (
                      <form action={connectMeta.bind(null, workspaceId, a.id)}>
                        <input type="hidden" name="back" value={back} />
                        <button type="submit" className="sm secondary">{byHand ? 'Turn on automatic posting' : 'Connect again'}</button>
                      </form>
                    ) : (
                      <span className="muted">Posting by itself needs Own Your Post’s {name} connection, which is not set up on this site yet.</span>
                    )
                  )}
                </div>
              );
            })}

            {mayLink && !off && (
              <details className="plat-add plain-summary" open={openPlatform === platform}>
                <summary className={`button sm secondary ${linked.length ? 'quiet' : ''}`}>
                  <Icon name={linked.length ? 'plus' : 'link'} size={15} /> {linked.length ? 'Link another' : `Link ${name}`}
                </summary>
                <form action={linkAccount.bind(null, workspaceId)} className="stack">
                  <input type="hidden" name="platform" value={platform} />
                  <input type="hidden" name="back" value={back} />
                  <label>
                    {platform === 'discord' || platform === 'slack' ? `${name} channel name for ${business}` : platform === 'telegram' ? `Telegram channel for ${business}` : `${name} handle for ${business}`}
                    <input name="handle" required maxLength={platform === 'mastodon' ? 285 : 101} placeholder={handleExample(platform)} autoComplete="off" autoCapitalize="none" spellCheck={false} />
                  </label>
                  {platform === 'bluesky' && (
                    <label>
                      <span>App password <span className="hint">(optional: turns on automatic posting)</span></span>
                      <input name="app_password" type="password" minLength={19} maxLength={19} placeholder="xxxx-xxxx-xxxx-xxxx"
                        autoComplete="off" autoCapitalize="none" spellCheck={false} />
                      <span className="hint">
                        From Bluesky’s <a href="https://bsky.app/settings/app-passwords" target="_blank" rel="noopener noreferrer">App passwords</a> screen.
                        Never your main password. Leave it empty to post by hand.
                      </span>
                    </label>
                  )}
                  {PASTE_PLATFORMS.has(platform) && (
                    <details>
                      <summary className="hint">Optional: turn on automatic posting</summary>
                      <PasteSteps platform={platform} />
                      <PasteFields platform={platform} required={false} />
                      <span className="hint">Leave these empty to post by hand.</span>
                    </details>
                  )}
                  {platform === 'pinterest' && (
                    <span className="hint">Use a business account’s username. After linking, press “Turn on automatic posting” on it to approve Own Your Post on Pinterest.</span>
                  )}
                  {platform === 'x' && (
                    <span className="hint">After linking, press “Turn on automatic posting” on it to approve Own Your Post on X. Until then you post it yourself, with the words filled in.</span>
                  )}
                  {platform === 'reddit' && (
                    <span className="hint">Your Reddit username. Reddit lets no new app post for you, so you pick the subreddit and press Post yourself. Read each subreddit’s rules on self-promotion first.</span>
                  )}
                  {platform === 'substack' && (
                    <span className="hint">Your Substack handle. Substack has no way for apps to post, so one tap copies the words and opens Substack Notes for you to post.</span>
                  )}
                  {platform === 'linkedin' && (
                    <span className="hint">Your own profile’s name from its address (linkedin.com/in/your-name). After linking, press “Turn on automatic posting” on it to approve Own Your Post on LinkedIn.</span>
                  )}
                  {platform === 'mastodon' && (
                    <span className="hint">Use the whole address. After linking, press “Turn on automatic posting” on it to approve Own Your Post on your server.</span>
                  )}
                  {META_PLATFORMS.has(platform) && (
                    <span className="hint">
                      {metaReady.has(platform) ? `After linking, press “Turn on automatic posting” on it to approve Own Your Post on ${name}.` : 'It starts as an account you post to by hand.'}
                    </span>
                  )}
                  {!POSTS_ITSELF.has(platform) && (
                    <span className="hint">You will get a reminder at each post’s time, with the words{platform === 'x' ? ' filled in' : ' and photos ready to copy'}.</span>
                  )}
                  <div className="row"><button type="submit" className="sm">Link {name}</button></div>
                </form>
              </details>
            )}
            {!mayLink && !linked.length && !off && <span className="muted">Not linked. An owner or admin can link it.</span>}
          </li>
        );
      })}
    </ul>
  );
}

/** The button that leads to the Link accounts screen, for page heads and cards. */
export function LinkAccountsButton({ workspaceId, small, primary }: { workspaceId?: string; small?: boolean; primary?: boolean }) {
  return (
    <Link className={`button ${primary ? '' : 'secondary'} ${small ? 'sm' : ''}`} href={workspaceId ? `/link#b-${workspaceId}` : '/link'}>
      <Icon name="link" size={small ? 15 : 18} /> Link accounts
    </Link>
  );
}

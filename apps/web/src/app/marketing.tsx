import type { Metadata } from 'next';
import Link from 'next/link';
import { brand } from '@/lib/brand';
import { Icon, Mark } from './ui/icons';
import { Pf } from './ui/platform';
import { SiteFooter } from './site-footer';

const DESCRIPTION =
  'Open-source social media scheduler for people who run more than one business. Your agent drafts through MCP and you approve. ' +
  'Posts by itself to Bluesky, Mastodon, Telegram, Discord and Slack, and reminds you with the words ready everywhere else.';

export function marketingMetadata(name: string): Metadata {
  return {
    title: { absolute: `${name}: schedule posts from your agent or your calendar` },
    description: DESCRIPTION,
    robots: { index: true, follow: true },
    openGraph: { title: name, description: DESCRIPTION, type: 'website' },
  };
}

// Kept in step with what the app does today (lib/link-accounts.ts POSTS_ITSELF and META_PLATFORMS). Nothing here is a plan.
// The Meta three post by themselves in the code, but nobody outside the app's own testers can connect them until Meta
// approves the app, so the page shows them on their own and says so.
const POSTS_ITSELF = ['bluesky', 'mastodon', 'telegram', 'discord', 'slack'];
const WAITS_ON_META = ['instagram', 'facebook_page', 'threads'];
const REMINDS = ['x', 'tiktok', 'youtube', 'linkedin', 'pinterest', 'google_business'];

export function Marketing() {
  const { name, origin, sourceUrl } = brand();
  const mcpUrl = `${origin}/mcp`;
  // The skill and API links are paths inside a GitHub repository (HEAD is its default branch). A copy whose code lives
  // elsewhere gets a plain "Source code" link and no deep links that might not exist there.
  const onGitHub = /^https:\/\/github\.com\/[^/?#]+\/[^/?#]+$/.test(sourceUrl);
  return (
    <div className="site">
      <header className="site-bar">
        <Link href="/" className="brand"><Mark size={28} /> {name}</Link>
        <nav className="site-links" aria-label="Main">
          <a href="#agents">Agents</a>
          <a href="#platforms">Platforms</a>
          <a href={onGitHub ? `${sourceUrl}/blob/HEAD/docs/api.md` : '/llms.txt'}>Docs</a>
          <a href="#pricing">Pricing</a>
          <a href={sourceUrl}>{onGitHub ? 'GitHub' : 'Source code'}</a>
        </nav>
        <div className="site-actions">
          <Link className="button secondary pill" href="/login">Sign in</Link>
          <Link className="button pill" href="/login">Start free <span aria-hidden="true">&rsaquo;</span></Link>
        </div>
      </header>

      <main id="main">
        <section className="site-hero">
          <div className="site-hero-copy">
            <p className="eyebrow">Open source, for people who run more than one business</p>
            <h1>Schedule posts from your agent or <mark>your calendar.</mark></h1>
            <p className="lede">
              Write a post yourself, or let Claude or another agent draft it for you to approve. At its time, {name} publishes it
              to Bluesky, Mastodon, Telegram, Discord and Slack. On X, YouTube and the rest it reminds you with the words and photos
              ready, and you mark it posted.
            </p>
            <div className="row">
              <Link className="button lg" href="/login">Start free</Link>
              <a className="button secondary lg" href="#agents">Connect an agent</a>
            </div>
            <p className="site-fine">
              No card. Open source under AGPL-3.0: use this hosted version or <a href={sourceUrl}>run your own copy</a>.
              Accounts connect through each platform’s own sign-in or a token you make there, and {name} never asks for your main
              password.
            </p>
          </div>
          <div className="site-proof" aria-hidden="true">
            <div className="proof-card">
              <div className="proof-head">
                <span className="dot" style={{ ['--biz' as string]: 'var(--accent)' }} />
                <strong>Kiln opens Saturday</strong>
                <span className="muted">Sat 9:00 am</span>
              </div>
              <ul className="proof-rows">
                <li><Pf platform="bluesky" /> Bluesky <span className="chip green"><Icon name="check" size={13} /> Live</span></li>
                <li><Pf platform="mastodon" /> Mastodon <span className="chip green"><Icon name="check" size={13} /> Live</span></li>
                <li><Pf platform="discord" /> Discord <span className="chip green"><Icon name="check" size={13} /> Sent</span></li>
                <li><Pf platform="x" /> X <span className="chip amber">Your turn</span></li>
              </ul>
              <p className="proof-foot">Drafted by an agent, approved by the owner, checked where the platform allows.</p>
            </div>
          </div>
        </section>

        <section id="how" className="site-block">
          <p className="eyebrow">How it works</p>
          <h2>You write it once, or your agent does. It goes out on time, and you can see that it did.</h2>
          <div className="site-steps">
            <article>
              <span className="step-n">1</span>
              <h3>Connect each account</h3>
              <p>Paste a Bluesky app password, sign in on your Mastodon server, or paste a Telegram bot token, a Discord webhook address or a Slack token. Each business keeps its own accounts, color and rules.</p>
            </article>
            <article>
              <span className="step-n">2</span>
              <h3>Write and schedule</h3>
              <p>One post, with its own wording per platform if you want it. For posts it sends itself, photo shapes and caption lengths are checked before you save, not at 9 am.</p>
            </article>
            <article>
              <span className="step-n">3</span>
              <h3>See the live link</h3>
              <p>Where the platform allows it, {name} reads each post back after it goes out and keeps the link. If something fails, you get one plain sentence saying why and what to press.</p>
            </article>
          </div>
        </section>

        <section id="agents" className="site-block">
          <p className="eyebrow">For agents</p>
          <h2>Let your agent write the week. Nothing goes out until a person approves it.</h2>
          <div className="site-grid two">
            <article>
              <Icon name="link" />
              <h3>Connect in one line</h3>
              <p>{name} runs an MCP server. In Claude Code:</p>
              <pre className="site-cmd"><code>claude mcp add --transport http own-your-post {mcpUrl}</code></pre>
              <p>
                Cursor and other agents that take a server address use the same one. Sign in, pick one business, and choose read only
                or read and write. Or paste a key you make under Settings.
              </p>
            </article>
            <article>
              <Icon name="check" />
              <h3>What an agent can do</h3>
              <p>
                List a business’s accounts and posts, save drafts, save posts with a time, cancel a post still waiting on a person, and check
                each post’s status, with its live link where the platform gives one. A post with a time always waits for a person
                to approve it in {name}.
              </p>
              <p>
                It can never approve a post, delete one, disconnect an account, agree to a platform’s terms or change billing.
              </p>
            </article>
          </div>
          <p className="site-fine">
            <a href="/llms.txt">Agent guide</a>
            {onGitHub ? (
              <>
                {' · '}<a href={`${sourceUrl}/tree/HEAD/skills/own-your-post`}>Agent skill</a>
                {' · '}<a href={`${sourceUrl}/blob/HEAD/docs/api.md`}>API and webhooks</a>
              </>
            ) : null}
          </p>
        </section>

        <section className="site-block">
          <div className="site-grid two">
            <article>
              <Icon name="check" />
              <h3>Built not to post twice</h3>
              <p>If a platform stops answering mid-post, {name} looks for the post before trying again. Where it can’t look, it asks you instead of guessing.</p>
            </article>
            <article>
              <Icon name="link" />
              <h3>Your accounts stay yours</h3>
              <p>Official connections only. No stored passwords, no automatic likes or follows, and no “made with” labels added to your posts.</p>
            </article>
            <article>
              <Icon name="users" />
              <h3>Approvals that hold</h3>
              <p>Owners, admins, editors and approvers. A business can require the owner’s OK, and from then on its new posts wait until the owner says yes.</p>
            </article>
            <article>
              <Icon name="chart" />
              <h3>For your own tools</h3>
              <p>A public API with a key per business, and signed webhooks when a post goes live, fails or needs approval.</p>
            </article>
          </div>
        </section>

        <section id="platforms" className="site-block">
          <p className="eyebrow">Platforms</p>
          <h2>Fourteen platforms on one calendar</h2>
          <div className="site-platforms">
            <div>
              <h3>Posts by itself</h3>
              <ul className="plat-chips">{POSTS_ITSELF.map((p) => <li key={p}><Pf platform={p} large /></li>)}</ul>
              <p className="muted">Words and photos where the platform takes them.</p>
            </div>
            <div>
              <h3>Waiting on Meta’s approval</h3>
              <ul className="plat-chips">{WAITS_ON_META.map((p) => <li key={p}><Pf platform={p} large /></li>)}</ul>
              <p className="muted">Posting by itself is built. Until Meta approves the app, add these accounts by handle and get reminders.</p>
            </div>
            <div>
              <h3>Reminds you, with everything ready</h3>
              <ul className="plat-chips">{REMINDS.map((p) => <li key={p}><Pf platform={p} large /></li>)}</ul>
              <p className="muted">At the post’s time you get an alert, the words copy in one tap, and you mark it posted.</p>
            </div>
          </div>
        </section>

        <section id="studio" className="site-block site-studio">
          <div>
            <p className="eyebrow">Included</p>
            <h2>Slideshow Studio</h2>
            <p className="lede">
              Photo slideshows for TikTok and the feed, written from a short brief about your business. Where the writer doesn’t know a
              fact, it leaves a blank for you to fill instead of making one up, and nothing with a blank can be scheduled.
            </p>
            <ul className="site-points">
              <li>9:16 and 4:5, with type you edit right on the picture.</li>
              <li>Download the slides, or put them straight on the calendar.</li>
              <li>A library of formats, plus your own from a caption you already like.</li>
            </ul>
          </div>
          <div className="site-phone" aria-hidden="true">
            <div className="studio-screen">
              <p className="studio-type outline" style={{ top: '18%', fontSize: '7cqw', color: '#fff', textAlign: 'center' }}>Five glazes we fired this month</p>
            </div>
          </div>
        </section>

        <section id="pricing" className="site-block">
          <article className="site-price">
            <p className="eyebrow">Pricing</p>
            <h2>Free while it’s new</h2>
            <p>{name} doesn’t charge today and doesn’t ask for a card. When paid plans exist, they’ll be on this page before anyone is billed.</p>
            <Link className="button lg" href="/login">Start free</Link>
          </article>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}

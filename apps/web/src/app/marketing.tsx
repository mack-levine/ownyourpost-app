import type { Metadata } from 'next';
import Link from 'next/link';
import { Fragment } from 'react';
import { brand } from '@/lib/brand';
import { Mark } from './ui/icons';
import { platformLabel, platformShort } from './ui/platform';
import { signupsClosed } from '@/lib/signups';
import { appOrigin } from '@/lib/platform-apps';
import { AUTHOR_PROFILES, homeJsonLd } from '@/lib/discovery';
import newPostShot from './shots/new-post.webp';
import newPostPhoneShot from './shots/new-post-phone.webp';
import weekShot from './shots/week.webp';
import weekPhoneShot from './shots/week-phone.webp';
import './marketing.css';

const DESCRIPTION =
  'Write a post once. Instagram, Threads, YouTube, X, Bluesky, Telegram, Discord and Slack post by themselves at the time you pick. On TikTok, Facebook, LinkedIn and others, we remind you and copy the words. ' +
  'Open source, with an MCP server so your agent can draft posts for you to approve.';

/** site: the address people use (appOrigin), so share previews point at the real domain, not a preview build. */
export function marketingMetadata(name: string, site: string): Metadata {
  const image = { url: `${site}/og.png`, width: 1200, height: 630, alt: `${name}: write it once, post it everywhere.` };
  return {
    title: { absolute: `${name}: write it once, post it everywhere` },
    description: DESCRIPTION,
    robots: { index: true, follow: true },
    // One address for the home page, so shared copies like /?v=2 or /?ref=x count as the same page in search.
    alternates: { canonical: `${site}/` },
    openGraph: { title: name, description: DESCRIPTION, type: 'website', siteName: name, url: `${site}/`, images: [image] },
    twitter: { card: 'summary_large_image', title: name, description: DESCRIPTION, images: [image] },
  };
}

// Kept in step with what ownyourpost.io does today, not with plans. "Posts by itself" lists only platforms that post on
// their own on the live site now: lib/link-accounts.ts POSTS_ITSELF, plus a saved platform app (/setup) where the
// platform needs one. Facebook, LinkedIn and Pinterest post by themselves in the code but have no platform app saved
// yet, so they stay with the one-tap platforms until they do. Checked 2026-12-17.
const POSTS_ITSELF = ['instagram', 'threads', 'youtube', 'x', 'bluesky', 'telegram', 'discord', 'slack'];
const ONE_TAP = ['facebook_page', 'tiktok', 'linkedin', 'pinterest', 'google_business', 'substack', 'reddit'];

// A real post Own Your Post sent for Mack on 2026-12-16 (post 3616f77b), with the times its own log recorded, in New York time.
const RECEIPT = [
  { platform: 'x', at: '12:03:04 pm', link: 'https://x.com/Mack_Levine_/status/2133246540680466841' },
  { platform: 'bluesky', at: '12:03:04 pm', link: 'https://bsky.app/profile/mackbuilds.bsky.social/post/3n4sgzp2chnr5' },
  { platform: 'threads', at: '12:03:14 pm', link: 'https://www.threads.com/@mack_levine/post/DhBGFRtFiwV' },
];

const NUMBERS = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const inWords = (n: number) => NUMBERS[n] ?? String(n);

/** One platform as a postage stamp, after the stamp in the logo. The holes are dots in the page color along the edge. */
function Stamp({ platform }: { platform: string }) {
  return (
    <li className="oy-stamp">
      <svg viewBox="0 0 120 144" aria-hidden="true">
        <rect className="oy-stamp-paper" width="120" height="144" />
        <rect className="oy-stamp-holes" width="120" height="144" />
        <text className="oy-stamp-mark" x="60" y="80">{platformShort(platform)}</text>
      </svg>
      <span>{platformLabel(platform)}</span>
    </li>
  );
}

export async function Marketing() {
  const { name, origin, sourceUrl, supportEmail, directoryUrl } = brand();
  const closed = await signupsClosed();
  // The address people use (engine_config app_url, the one platform sign-ins return to), not this deployment's
  // own address: a live deploy here is a preview build aliased to the real domain, so brand().origin can be the
  // preview address. Falls back to brand().origin if the setting can't be read.
  const site = await appOrigin().catch(() => origin);
  const mcpUrl = `${site}/mcp`;
  // "Instagram, Threads, …, Discord and Slack", from the same list as Where it posts, so the two can't disagree.
  const autoNames = POSTS_ITSELF.map((p) => platformLabel(p));
  const autoList = `${autoNames.slice(0, -1).join(', ')} and ${autoNames.at(-1)}`;
  const onGitHub = /^https:\/\/github\.com\/[^/?#]+\/[^/?#]+$/.test(sourceUrl);
  const start = closed
    ? <Link className="oy-btn" href="/waitlist">Join the waitlist</Link>
    : <Link className="oy-btn" href="/login">Start free</Link>;

  return (
    <div className="oy site-public">
      <header className="oy-top">
        <div className="oy-wrap oy-top-row">
          <Link href="/" className="oy-mark"><Mark size={28} />{name}</Link>
          <nav aria-label="Main">
            <a className="oy-hide-sm" href="#platforms">Platforms</a>
            <a className="oy-hide-sm" href="#agents">Agents</a>
            <a className="oy-hide-sm" href="#faq">Questions</a>
            <a href={sourceUrl}>{onGitHub ? 'GitHub' : 'Source code'}</a>
            <Link href="/login">Sign in</Link>
          </nav>
        </div>
      </header>

      <main id="main">
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: homeJsonLd({ name, site, description: DESCRIPTION, sourceUrl }) }} />
        <section className="oy-hero">
          <div className="oy-wrap oy-hero-words">
            <h1>Write it once. <br />Post it everywhere.</h1>
            <div className="oy-hero-side">
              <p>{autoList} post by themselves at the time you pick. On TikTok, Facebook, LinkedIn and others, we remind you and copy the words.</p>
              {start}
              <p className="oy-small">
                {closed ? 'Not open yet. I’m using it for my own businesses first.' : 'Free while it’s new. No card needed.'}
                {' '}Never asks for your main password.
              </p>
            </div>
          </div>
          <div className="oy-stage">
            <figure className="oy-wrap">
              <picture>
                <source media="(max-width: 720px)" srcSet={weekPhoneShot.src} width={weekPhoneShot.width} height={weekPhoneShot.height} />
                <img src={weekShot.src} width={weekShot.width} height={weekShot.height} fetchPriority="high"
                  alt="The week view in Own Your Post: four businesses on one calendar, each post showing its picture, time and the platforms it goes to." />
              </picture>
              <figcaption>This is the app. The four businesses in it are made up.</figcaption>
            </figure>
          </div>
        </section>

        <section className="oy-wrap oy-receipt" aria-labelledby="proof-h">
          <div>
            <h2 id="proof-h">It sent its own announcement</h2>
            <p>This is the first line of a post I wrote once and set for 12:03 pm on December 16. It went to three of my accounts by itself. Open any of them and check.</p>
          </div>
          <div className="oy-slip">
            <svg className="oy-postmark" viewBox="0 0 210 110" aria-hidden="true">
              <circle cx="55" cy="55" r="51" /><circle cx="55" cy="55" r="40" />
              <path d="M112 28q12-9 24 0t24 0 24 0 24 0M112 46q12-9 24 0t24 0 24 0 24 0M112 64q12-9 24 0t24 0 24 0 24 0M112 82q12-9 24 0t24 0 24 0 24 0" />
              <text x="55" y="45">DEC 16</text><text x="55" y="62">12:03</text><text x="55" y="78">2026</text>
            </svg>
            <blockquote>I built a social media scheduling tool and used it to schedule its own announcement 😂</blockquote>
            <ul>
              {RECEIPT.map((r) => (
                <li key={r.platform}>
                  <strong>{platformLabel(r.platform)}</strong>
                  <span>Went out {r.at}</span>
                  <a href={r.link}>See the post<span className="sr"> on {platformLabel(r.platform)}</span></a>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="oy-wrap" id="platforms" aria-labelledby="plat-h">
          <h2 id="plat-h">{inWords(POSTS_ITSELF.length)} platforms post by themselves. For {inWords(ONE_TAP.length).toLowerCase()} more, we remind you.</h2>
          <ul className="oy-stamps">{POSTS_ITSELF.map((p) => <Stamp key={p} platform={p} />)}</ul>
          <div className="oy-remind">
            <p className="oy-remind-names">{ONE_TAP.map((p) => platformLabel(p)).join(', ')}</p>
            <p>At post time you get an alert. Open it, press Post it yourself. We copy the words; a tap or two later you are in the app.</p>
          </div>
        </section>

        <section className="oy-wrap oy-write" aria-labelledby="how-h">
          <h2 id="how-h">Pick the accounts, write the post, see how it reads on each one</h2>
          <picture>
            <source media="(max-width: 720px)" srcSet={newPostPhoneShot.src} width={newPostPhoneShot.width} height={newPostPhoneShot.height} />
            <img src={newPostShot.src} width={newPostShot.width} height={newPostShot.height} loading="lazy"
              alt="Writing a post in Own Your Post, with a preview of how it reads on Bluesky, Instagram, Threads and X." />
          </picture>
          <dl className="oy-facts">
            <div><dt>Every business, one calendar</dt><dd>Each gets its own accounts, color and rules.</dd></div>
            <div><dt>Approvals</dt><dd>Posts can wait for the owner’s OK.</dd></div>
            <div><dt>Never posts twice</dt><dd>If a platform stalls, it checks before trying again.</dd></div>
            <div><dt>Slideshows built in</dt><dd>Photo slideshows for TikTok and the feed.</dd></div>
            <div><dt>Your accounts stay yours</dt><dd>Official sign-ins only. No “made with” labels.</dd></div>
            <div><dt>API and webhooks</dt><dd>Hook it into your own tools.</dd></div>
            <div><dt>Export everything</dt><dd>Posts, drafts, photos, videos and numbers in one .zip you keep.</dd></div>
          </dl>
        </section>

        <section className="oy-agents" id="agents" aria-labelledby="agents-h">
          <div className="oy-wrap">
            <h2 id="agents-h">Let Claude draft the week. You approve it.</h2>
            <div>
              <p>One line connects any MCP agent:</p>
              <pre className="oy-cmd"><code>claude mcp add --transport http own-your-post {mcpUrl}</code></pre>
              <p>Nothing goes out until a person says yes. Agents can’t approve, delete or disconnect anything.</p>
              <p className="oy-links">
                <a href="/llms.txt">Agent guide</a>
                {onGitHub ? <a href={`${sourceUrl}/blob/HEAD/docs/api.md`}>API docs</a> : null}
              </p>
            </div>
          </div>
        </section>

        <section className="oy-wrap oy-faq" id="faq" aria-labelledby="faq-h">
          <h2 id="faq-h">Before you sign up</h2>
          <dl>
            <div>
              <dt>Is it free?</dt>
              <dd>Yes, while it’s new, with no card. If paid plans ever come, they’ll be on this page before anyone is billed.</dd>
            </div>
            {closed && (
              <div>
                <dt>Why a waitlist?</dt>
                <dd>I’m running it on my own businesses first. Join the list and I’ll let you know when it opens.</dd>
              </div>
            )}
            <div>
              <dt>Does it need my passwords?</dt>
              <dd>No. You sign in on each platform’s own page, or paste an app password or token you made there.</dd>
            </div>
            <div>
              <dt>Can I run it myself?</dt>
              <dd>Yes. It’s open source under AGPL-3.0. <a href={sourceUrl}>Get the code</a>.</dd>
            </div>
            <div>
              <dt>Can I take my stuff and leave?</dt>
              <dd>Yes. Export everything puts your posts, drafts, photos, videos and numbers in one .zip, up to 4 GB, readable anywhere. If a photo or video can’t be included, the file lists it. Social sign-ins and keys are left out so nobody holding the file can post as you.</dd>
            </div>
          </dl>
        </section>

        <section className="oy-wrap oy-me" aria-labelledby="me-h">
          <h2 id="me-h">Hey, I’m Mack</h2>
          <div>
            <p>I built {name} for my own businesses. It posts for me on Instagram, Threads, YouTube, X and Bluesky, so I write each post once and get on with my day.</p>
            <p>The code is open, so you can check every line or <a href={sourceUrl}>run your own copy</a>.</p>
            <p>
              Find me on{' '}
              {AUTHOR_PROFILES.map((p, i) => (
                <Fragment key={p.platform}>
                  {i === 0 ? null : i === AUTHOR_PROFILES.length - 1 ? ' and ' : ', '}
                  <a href={p.url} rel="me">{platformLabel(p.platform)}</a>
                </Fragment>
              ))}.
            </p>
            {start}
          </div>
        </section>
      </main>

      <footer className="oy-foot">
        <div className="oy-wrap oy-foot-row">
          <p>Made by Mack Levine.{supportEmail ? <> <a href={`mailto:${supportEmail}`}>{supportEmail}</a></> : null}</p>
          <p>
            <Link href="/privacy">Privacy</Link>
            <Link href="/terms">Terms</Link>
            {directoryUrl && <a href={directoryUrl}>MCP directory listing</a>}
            <a href={sourceUrl}>{onGitHub ? 'GitHub' : 'Source code'}</a>
          </p>
        </div>
      </footer>
    </div>
  );
}

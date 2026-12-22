import type { Metadata } from 'next';
import Link from 'next/link';
import { brand } from '@/lib/brand';
import { Mark } from './ui/icons';
import { Pf, platformLabel } from './ui/platform';
import { signupsClosed } from '@/lib/signups';
import { appOrigin } from '@/lib/platform-apps';
import { homeJsonLd } from '@/lib/discovery';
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
          <Link href="/" className="oy-mark"><Mark size={26} />{name}</Link>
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
        <section className="oy-wrap oy-hero">
          <p className="oy-eyebrow">Open source · Free while it’s new</p>
          <h1>Write it once.<br /> <span className="oy-hl">Post it everywhere.</span></h1>
          <p className="oy-lede">{autoList} post by themselves at the time you pick. On TikTok, Facebook, LinkedIn and others, we remind you and copy the words.</p>
          <div className="oy-actions">{start}</div>
          <p className="oy-trust">
            {closed ? 'Not open yet. I’m using it for my own businesses first.' : 'No card needed.'}
            {' '}Never asks for your main password.
          </p>
          <div className="oy-shot" aria-hidden="true">
            <div className="oy-shot-head">
              <span className="oy-dot" />
              <strong>Pine Hill Pottery</strong>
              <span className="oy-when">Sat 9:00 am</span>
            </div>
            <p className="oy-shot-post">Open studio this Saturday, 9 to noon. Bring a mug to glaze.</p>
            <ul>
              <li><Pf platform="instagram" /> Instagram <span className="oy-status">✓ Posted 9:00</span></li>
              <li><Pf platform="threads" /> Threads <span className="oy-status">✓ Posted 9:00</span></li>
              <li><Pf platform="x" /> X <span className="oy-status">✓ Posted 9:00</span></li>
              <li><Pf platform="tiktok" /> TikTok <span className="oy-status oy-tap">Reminder set</span></li>
            </ul>
          </div>
          <p className="oy-caption">A made-up sample business.</p>
        </section>

        <section className="oy-wrap" aria-labelledby="pain-h">
          <h2 id="pain-h" className="oy-center">Stop pasting the same post six times</h2>
          <div className="oy-versus">
            <div className="oy-side oy-bad">
              <h3>Posting by hand</h3>
              <ul>
                <li>Open every app, paste, fix the photo, repeat</li>
                <li>Miss the time because you were busy</li>
                <li>Lose track of which account got it</li>
              </ul>
            </div>
            <div className="oy-side oy-good">
              <h3>{name}</h3>
              <ul>
                <li>Write it once and pick a time</li>
                <li>{autoList} post by themselves</li>
                <li>One calendar shows what went where</li>
              </ul>
            </div>
          </div>
        </section>

        <section className="oy-wrap" id="platforms" aria-labelledby="plat-h">
          <h2 id="plat-h" className="oy-center">Where it posts</h2>
          <div className="oy-plats">
            <div className="oy-plat oy-pick">
              <h3>Posts by itself</h3>
              <ul>{POSTS_ITSELF.map((p) => <li key={p}><Pf platform={p} /> {platformLabel(p)}</li>)}</ul>
              <p>Goes out at the time you pick. Nothing for you to do.</p>
            </div>
            <div className="oy-plat">
              <h3>We remind, you post</h3>
              <ul>{ONE_TAP.map((p) => <li key={p}><Pf platform={p} /> {platformLabel(p)}</li>)}</ul>
              <p>At post time you get an alert. Open it, press Post it yourself. We copy the words; a tap or two later you are in the app.</p>
            </div>
          </div>
        </section>

        <section className="oy-wrap" aria-labelledby="how-h">
          <h2 id="how-h" className="oy-center">Set up in a few minutes</h2>
          <ol className="oy-steps">
            <li><h3>Connect your accounts</h3><p>Sign in to each one. Every business keeps its own.</p></li>
            <li><h3>Write it once</h3><p>Add photos or a video and pick a time.</p></li>
            <li><h3>Done</h3><p>It posts on time, and you can see that it did.</p></li>
          </ol>
          <ul className="oy-also">
            <li><strong>Every business, one calendar</strong>Each gets its own accounts, color and rules.</li>
            <li><strong>Approvals</strong>Posts can wait for the owner’s OK.</li>
            <li><strong>Never posts twice</strong>If a platform stalls, it checks before trying again.</li>
            <li><strong>Slideshows built in</strong>Photo slideshows for TikTok and the feed.</li>
            <li><strong>Your accounts stay yours</strong>Official sign-ins only. No “made with” labels.</li>
            <li><strong>API and webhooks</strong>Hook it into your own tools.</li>
            <li><strong>Export everything</strong>Posts, drafts, photos, videos and numbers in one .zip you keep.</li>
          </ul>
        </section>

        <section className="oy-wrap oy-narrow" id="agents" aria-labelledby="agents-h">
          <h2 id="agents-h" className="oy-center">Let Claude draft the week. You approve it.</h2>
          <p className="oy-center oy-sub">One line connects any MCP agent:</p>
          <pre className="oy-cmd"><code>claude mcp add --transport http own-your-post {mcpUrl}</code></pre>
          <p className="oy-center oy-small">
            Nothing goes out until a person says yes. Agents can’t approve, delete or disconnect anything.
            {' '}<a href="/llms.txt">Agent guide</a>
            {onGitHub ? <>{' · '}<a href={`${sourceUrl}/blob/HEAD/docs/api.md`}>API docs</a></> : null}
          </p>
        </section>

        <section className="oy-wrap oy-narrow" aria-labelledby="me-h">
          <div className="oy-note">
            <h2 id="me-h">Hey, I’m Mack</h2>
            <p>I built {name} for my own businesses. It posts for me on Instagram, Threads, YouTube, X and Bluesky, so I write each post once and get on with my day.</p>
            <p>The code is open, so you can check every line or <a href={sourceUrl}>run your own copy</a>.</p>
            <p className="oy-sign">Mack Levine{supportEmail ? <>, <a href={`mailto:${supportEmail}`}>{supportEmail}</a></> : null}</p>
          </div>
        </section>

        <section className="oy-wrap oy-narrow" id="faq" aria-labelledby="faq-h">
          <h2 id="faq-h" className="oy-center">Questions</h2>
          <details>
            <summary>Is it free?</summary>
            <p>Yes, while it’s new, with no card. If paid plans ever come, they’ll be on this page before anyone is billed.</p>
          </details>
          {closed && (
            <details>
              <summary>Why a waitlist?</summary>
              <p>I’m running it on my own businesses first. Join the list and I’ll let you know when it opens.</p>
            </details>
          )}
          <details>
            <summary>What if a platform won’t let apps post?</summary>
            <p>Some platforms don’t let apps post for you. For those you get an alert at post time. Open it and press Post it yourself. We copy the words, and a tap or two later you are in the app, ready to paste.</p>
          </details>
          <details>
            <summary>Can I run it myself?</summary>
            <p>Yes. It’s open source under AGPL-3.0. <a href={sourceUrl}>Get the code</a>.</p>
          </details>
          <details>
            <summary>Can I take my stuff and leave?</summary>
            <p>Yes. Export everything puts your posts, drafts, photos, videos and numbers in one .zip, up to 4 GB, readable anywhere. If a photo or video can’t be included, the file lists it. Social sign-ins and keys are left out so nobody holding the file can post as you.</p>
          </details>
          <details>
            <summary>Does it need my passwords?</summary>
            <p>No. You sign in on each platform’s own page, or paste an app password or token you made there.</p>
          </details>
        </section>

        <section className="oy-wrap oy-narrow oy-closing" aria-labelledby="end-h">
          <div className="oy-closing-box">
            <h2 id="end-h">Write it once. Be done.</h2>
            <div className="oy-actions">{start}</div>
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

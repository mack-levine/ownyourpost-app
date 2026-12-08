import type { Metadata } from 'next';
import Link from 'next/link';
import { brand } from '@/lib/brand';
import { Icon, Mark } from './ui/icons';
import { Pf } from './ui/platform';
import { SiteFooter } from './site-footer';

const DESCRIPTION = 'Schedule posts for every business you run. Where a platform allows it they go out on their own; everywhere else you get a reminder with the words ready.';

export function marketingMetadata(name: string): Metadata {
  return {
    title: { absolute: `${name}: every social media post, for every business` },
    description: DESCRIPTION,
    robots: { index: true, follow: true },
    openGraph: { title: name, description: DESCRIPTION, type: 'website' },
  };
}

// Kept in step with what the app does today (lib/link-accounts.ts POSTS_ITSELF). Nothing here is a plan.
const POSTS_ITSELF = ['instagram', 'facebook_page', 'threads', 'bluesky', 'mastodon', 'telegram', 'discord', 'slack'];
const REMINDS = ['x', 'tiktok', 'youtube', 'linkedin', 'pinterest', 'google_business'];

export function Marketing() {
  const { name } = brand();
  return (
    <div className="site">
      <header className="site-bar">
        <Link href="/" className="brand"><Mark size={28} /> {name}</Link>
        <nav className="row" aria-label="Main">
          <a href="#how">How it works</a>
          <a href="#platforms">Platforms</a>
          <a href="#studio">Slideshow Studio</a>
          <a href="#pricing">Pricing</a>
          <Link href="/login">Sign in</Link>
          <Link className="button" href="/login">Start free</Link>
        </nav>
      </header>

      <main id="main">
        <section className="site-hero">
          <div className="site-hero-copy">
            <p className="eyebrow">For people who run more than one business</p>
            <h1>Every social media post, for <mark>every business.</mark></h1>
            <p className="lede">
              Write a post once and pick the accounts. At its time, {name} publishes it to Instagram, Facebook, Threads and five more
              through each platform’s official connection. Where a platform won’t allow that, it reminds you with the words and photos
              ready, and you mark it posted.
            </p>
            <div className="row">
              <Link className="button lg" href="/login">Start free</Link>
              <a className="button secondary lg" href="#how">See how it works</a>
            </div>
            <p className="site-fine">No card. Accounts connect through each platform’s own sign-in or a token you make there, and {name} never asks for your main password.</p>
          </div>
          <div className="site-proof" aria-hidden="true">
            <div className="proof-card">
              <div className="proof-head">
                <span className="dot" style={{ ['--biz' as string]: 'var(--accent)' }} />
                <strong>Mail day is Thursday</strong>
                <span className="muted">Thu 9:00 am</span>
              </div>
              <ul className="proof-rows">
                <li><Pf platform="instagram" /> Instagram <span className="chip green"><Icon name="check" size={13} /> Live</span></li>
                <li><Pf platform="facebook_page" /> Facebook <span className="chip green"><Icon name="check" size={13} /> Live</span></li>
                <li><Pf platform="threads" /> Threads <span className="chip green"><Icon name="check" size={13} /> Live</span></li>
                <li><Pf platform="tiktok" /> TikTok <span className="chip amber">Your turn</span></li>
              </ul>
              <p className="proof-foot">Checked on each platform at 9:00 am. Links saved.</p>
            </div>
          </div>
        </section>

        <section id="how" className="site-block">
          <p className="eyebrow">How it works</p>
          <h2>You write it once. It goes out on time, and you can see that it did.</h2>
          <div className="site-steps">
            <article>
              <span className="step-n">1</span>
              <h3>Connect each account</h3>
              <p>Approve {name} on Instagram’s, Facebook’s or Threads’ own screen, or paste a Bluesky app password. Each business keeps its own accounts, color and rules.</p>
            </article>
            <article>
              <span className="step-n">2</span>
              <h3>Write and schedule</h3>
              <p>One post, with its own wording per platform if you want it. For posts it sends itself, photo shapes, caption lengths and video limits are checked before you save, not at 9 am.</p>
            </article>
            <article>
              <span className="step-n">3</span>
              <h3>See the live link</h3>
              <p>Where the platform allows it, {name} reads each post back after it goes out and keeps the link. If something fails, you get one plain sentence saying why and what to press.</p>
            </article>
          </div>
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
              <Icon name="chart" />
              <h3>Numbers from the source</h3>
              <p>For posts it sends to Instagram, Facebook, Threads and Bluesky, {name} reads likes and comments, plus views and reach where the platform gives them, for 90 days. Each number names the field it came from.</p>
            </article>
            <article>
              <Icon name="users" />
              <h3>Approvals that hold</h3>
              <p>Owners, admins, editors and approvers. A business can require the owner’s OK on everything, and nothing in it goes out until the owner says yes.</p>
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
              <p className="muted">Words, photos, carousels and Reels where the platform takes them.</p>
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
              <p className="studio-type outline" style={{ top: '18%', fontSize: '7cqw', color: '#fff', textAlign: 'center' }}>Five bedtime rituals that stay on paper</p>
            </div>
          </div>
        </section>

        <section className="site-block">
          <div className="site-grid two">
            <article>
              <h3>For your own tools</h3>
              <p>A public API with a key per business, and signed webhooks when a post goes live, fails or needs approval.</p>
            </article>
            <article>
              <h3>For agents</h3>
              <p>An agent can draft slideshows and set reminders. It can never approve a post, agree to a platform’s terms or post on its own.</p>
            </article>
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

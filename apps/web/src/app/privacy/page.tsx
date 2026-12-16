import type { Metadata } from 'next';
import Link from 'next/link';
import { brand } from '@/lib/brand';
import { LEGAL, legalFinal } from '@/lib/legal';
import { Mark } from '../ui/icons';
import { SiteActions, SiteFooter } from '../site-footer';
import { SupportContact } from '../support-contact';
import { DraftNotice, Fill, LastUpdated } from '../legal-parts';

export async function generateMetadata(): Promise<Metadata> {
  const { name } = brand();
  return {
    title: 'Privacy',
    description: `What ${name} keeps, who else sees it, how long it stays, and how to have it deleted.`,
    // Kept out of search until the owner has approved the text and filled every blank (src/lib/legal.ts).
    ...(legalFinal() ? {} : { robots: { index: false, follow: false } }),
  };
}

// Every statement here was checked against the code on 7 December 2026.
// Change the page when the product changes what it keeps or who it shares with.
// The top bar asks the database whether sign-ups are open, so the page is rebuilt every few minutes.
export const revalidate = 300;

export default function PrivacyPage() {
  const { name, supportEmail, mediaOrigin } = brand();
  return (
    <div className="site site-public">
      <header className="site-bar">
        <Link href="/" className="brand"><Mark size={28} /> {name}</Link>
        <SiteActions />
      </header>
      <main id="main" className="site-prose">
        <h1>Privacy</h1>
        <DraftNotice />
        <LastUpdated />
        <p>
          {name} is run by <Fill value={LEGAL.operator} blank="legal name of the company" />. It schedules social media posts for people who run more than one business.
          This page says what we keep, who else handles it, how long it stays, and how to have it deleted.
          Questions and requests go to <SupportContact email={supportEmail} />.
        </p>
        <p>We do not sell your data, we do not show ads, and we do not use your posts or connected accounts to advertise to anyone.</p>

        <h2>What we keep</h2>
        <ul>
          <li>Your email address. We use it to send your sign-in link. {name} has no password for you to set, so none is stored.</li>
          <li>The businesses you set up: names, time zones, drafts, captions, schedules, and the photos and videos you upload.</li>
          <li>Who is on each business and their role, such as owner, editor or viewer.</li>
          <li>For each connected social account: its name and id on that network, the sign-in token the network gives us, and the results of posts we send, such as the post link and counts of views, likes, comments and shares where the network reports them.</li>
          <li>A history of changes, such as who approved, edited, deleted or posted something and when.</li>
          <li>If you use them: website feeds you add, API keys, webhook addresses, apps you connect, and alerts you turn on for a device.</li>
        </ul>

        <h2>Cookies and browser storage</h2>
        <p>
          We set the cookies that keep you signed in, plus a short-lived cookie while you connect a social account, which checks that the network’s reply belongs to you.
          Your browser also stores the page to return to after sign-in and, when you add music to a video, which video was the original and your mix settings, so the mix can be undone.
          There are no analytics, advertising or tracking cookies, and the site loads no scripts or fonts from other companies.
        </p>

        <h2>Connected social accounts</h2>
        <p>
          Most networks are connected on that network’s own sign-in screen, and {name} never asks for or stores the password for those accounts.
          A few work differently: for Bluesky you give us an app password, which we use once to get a token and do not store; for Telegram and Slack you paste a bot token; for Discord you paste a webhook address.
          Tokens, bot tokens and webhook addresses are stored encrypted. We use them to send posts that a person on the business approved, to read back what happened to those posts, and, for TikTok, to load the account’s posting settings when you open the post form.
          We do not read your private messages, and from your connected accounts we read only how many comments a post has, never the comments themselves.
        </p>
        <p>
          Networks that {name} can post to today: Bluesky, Facebook Pages, Instagram, Threads, TikTok, YouTube, Pinterest, X, LinkedIn (your own profile), Mastodon, Telegram, Discord and Slack. From LinkedIn we read only your name and LinkedIn member id, to post as you.
          For the others, {name} holds the caption and media and reminds you, and you post them yourself. Nothing is sent to those networks.
        </p>

        <h2>TikTok</h2>
        <p>When you connect TikTok, {name} receives and uses only what the TikTok API returns for that connection:</p>
        <ul>
          <li>Basic profile information (your open id, display name and username), so we can show which account a post will use.</li>
          <li>Creator settings needed to build the post screen: who the post can be shown to, whether comments are allowed, and the longest video that account can post.</li>
          <li>The publish id and status TikTok returns after you approve a post, so we can tell you whether it reached your inbox or went out.</li>
        </ul>
        <p>
          We do not post to TikTok unless you approved that post in {name}. Photos TikTok fetches are served from {mediaOrigin} through a signed address that stops working after one hour.
        </p>

        <h2>Facebook, Instagram and Threads</h2>
        <p>
          We read the Page or account name, username and id, and the counts each network reports for posts we sent: views, reach, likes, reactions, comments, shares, saves, reposts and quotes, depending on the network.
          For Threads we also read the text and link of your own recent posts, so we do not post the same thing twice.
          If you remove our app in your Facebook, Instagram or Threads settings, Meta tells us and we delete the stored token.
        </p>

        <h2>Apps, API keys and the browser extension</h2>
        <p>
          When you connect an app such as Claude or ChatGPT, you pick one business and choose whether the app may only read or may also save posts.
          The app can then see that business’s posts and connected accounts, and the sign-in service will also give it your email address.
          Posts saved by an app, an API key or the extension wait for a person on the business to approve them. You can revoke any app or key under Settings, API and webhooks.
        </p>
        <p>
          On our side, API keys are stored only as a scrambled fingerprint, so we cannot show a key again after it is made. We count each key’s requests per minute to enforce limits.
          Webhooks send the post’s status, times, link and any problem to the address you choose. A webhook for a post waiting for approval also carries its caption.
        </p>
        <p>
          The browser extension never reads the pages you visit. When you right-click, it picks up the selected text, the page or link address, and the tab’s title.
          It keeps your API key, and any ideas you save, in your own browser until you remove them. When you save a draft from it, it sends {name} the caption you wrote and the accounts you picked.
        </p>

        <h2>Slideshow Studio</h2>
        <p>
          Slideshow Studio can write slide text and make pictures for you. When you use those features, the business details you entered (name, website, description, voice and audience), your notes and any example photos you add are sent to Anthropic, Google (Gemini) or OpenAI. A key the business saved is used first; otherwise ours is. Pictures are made by OpenAI.
          Picture searches send only the search words to Unsplash or Pexels.
          Research is off until an owner turns it on. When on, it sends search words to Apify or TikTok’s Research API to find other people’s public TikTok and Pinterest posts and their top comments, and keeps the results with that business. Results older than a day are looked up again rather than reused.
        </p>

        <h2>Who else handles your data</h2>
        <ul>
          <li>Supabase stores our database and your uploaded files, and sends sign-in emails. They are kept in the United States.</li>
          <li>Vercel runs the website.</li>
          <li>The social networks you connect receive the posts you approve.</li>
          <li>If you turn on alerts, your browser maker’s push service carries the alert’s title, text and link to your device.</li>
          <li>The Slideshow Studio providers above, only when you use those features.</li>
          <li>When you look for music for a video, Openverse receives your search words, and playing or mixing a track loads it from Freesound straight to your browser.</li>
        </ul>

        <h2>How long we keep it</h2>
        <ul>
          <li>Businesses, posts, captions and history stay until you ask us to delete them. A deleted post is hidden and can be restored.</li>
          <li>You can delete a photo or video that no post uses, and we remove its record and its file. Media on a post stays with that post.</li>
          <li>Disconnecting a social account deletes its token at once. The account’s name and past post records stay so your history still makes sense, until you ask us to delete them.</li>
          <li>Signed addresses for media stop working after 10 minutes in the app and one hour for networks fetching a post.</li>
          <li>Alert registrations are deleted when your browser reports that the device no longer accepts them.</li>
        </ul>

        <h2>Deleting your data</h2>
        <p>
          You can delete posts, unused media and connected accounts yourself in {name}.
          To delete a whole business or your account, email <SupportContact email={supportEmail} /> from the address on the account.
          For one business, name it, and we delete that business with its posts, media, tokens and history. For your account, we delete it and every business you own.
          We keep a record only where the law requires it.
          Copies inside our host’s backups are not removed at once. They are overwritten as the host replaces its backups.
        </p>
        <p>You can also email us to ask for a copy of what we hold about you or to correct it. We answer within 30 days.</p>

        <h2>Age</h2>
        <p>{name} is for people at least <Fill value={LEGAL.minimumAge} blank="minimum age" /> years old. Do not use it to post photos of a child without the consent of the child’s parent or guardian.</p>

        <h2>Changes</h2>
        <p>When this page changes, the date at the top changes too. The terms are on the <Link href="/terms">terms page</Link>.</p>

        <h2>Contact</h2>
        <p><SupportContact email={supportEmail} /></p>
      </main>
      <SiteFooter />
    </div>
  );
}

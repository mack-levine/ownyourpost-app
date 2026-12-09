import type { Metadata } from 'next';
import Link from 'next/link';
import { brand } from '@/lib/brand';
import { LEGAL, legalFinal } from '@/lib/legal';
import { Mark } from '../ui/icons';
import { SiteFooter } from '../site-footer';
import { SupportContact } from '../support-contact';
import { DraftNotice, Fill, LastUpdated } from '../legal-parts';

export async function generateMetadata(): Promise<Metadata> {
  const { name } = brand();
  return {
    title: 'Terms',
    description: `The terms for using ${name} to schedule posts and connect social accounts.`,
    // Kept out of search until the owner has approved the text and filled every blank (src/lib/legal.ts).
    ...(legalFinal() ? {} : { robots: { index: false, follow: false } }),
  };
}

export default function TermsPage() {
  const { name, supportEmail } = brand();
  return (
    <div className="site">
      <header className="site-bar">
        <Link href="/" className="brand"><Mark size={28} /> {name}</Link>
        <div className="site-actions">
          <Link className="button secondary pill" href="/login">Sign in</Link>
          <Link className="button pill" href="/login">Start free <span aria-hidden="true">&rsaquo;</span></Link>
        </div>
      </header>
      <main id="main" className="site-prose">
        <h1>Terms</h1>
        <DraftNotice />
        <LastUpdated />
        <p>
          These terms are between you and <Fill value={LEGAL.operator} blank="legal name of the company" />, which runs {name}.
          By creating an account, connecting a social account, or using our API or a connected app, you agree to them.
          If you use {name} for a business, you agree for that business too and confirm you are allowed to.
          Questions: <SupportContact email={supportEmail} />.
        </p>

        <h2>What {name} does</h2>
        <p>
          {name} lets you draft and schedule posts for the businesses you run, keep the photos and videos for them, and see how they did.
          For networks that allow it, it sends an approved post through that network’s official API. For the rest it reminds you, and you post it yourself. The app says which is which.
          Slideshow Studio, the API, connected apps such as Claude or ChatGPT, and the browser extension are part of the same service.
        </p>

        <h2>Your account and team</h2>
        <p>
          You need to be at least <Fill value={LEGAL.minimumAge} blank="minimum age" /> years old to use {name}.
          You sign in with a link sent to your email, so keep that inbox secure.
          The owner of a business decides who else can see or change it. You are responsible for what the people you add do there.
        </p>

        <h2>Connected social accounts</h2>
        <p>
          You connect each network on that network’s own screens, with an app password or a token or address the network gave you, or, for reminders only, with just the account’s handle. Connect only accounts you are allowed to post to. You can disconnect any account at any time.
          Each network has its own rules, and you agree to follow them for the posts you send. A network may refuse, limit or remove a post, or change its API, and that is outside our control.
          A TikTok post is sent only after you approve that exact post, and you choose who can see it.
        </p>

        <h2>Your content</h2>
        <p>
          You keep ownership of the captions, photos and videos you upload. You let us store them, make the copies a post needs (such as a resized photo), and send them to the networks you choose.
          You confirm you have the rights to everything you post, including people’s photos, music and stock pictures, and you add any label a network requires.
          Do not post a photo of a child without the consent of the child’s parent or guardian.
        </p>

        <h2>Things you may not do</h2>
        <ul>
          <li>Break the law, or post something you do not have the rights to.</li>
          <li>Post to an account you do not control, or try to see another business’s data.</li>
          <li>Send spam, or use {name} for fake engagement such as mass likes, follows, comments or messages.</li>
          <li>Get around our limits, probe the service for weaknesses without our written permission, or overload it.</li>
          <li>Share an API key, or resell {name} without our written permission.</li>
        </ul>
        <p>We may pause or close an account that does these things, or when a network requires it.</p>

        <h2>API keys and connected apps</h2>
        <p>
          Treat an API key like a password. You are responsible for what is done with a key you make and with the access you give a connected app. Revoke either at any time under Settings, API and webhooks.
          Posts made through a key, an app or the extension wait for a person on the business to approve them. No key or app can approve a post, delete one, or disconnect an account.
        </p>

        <h2>Price</h2>
        <p>{name} is free for now. If that changes, the price will be on the site before you are charged, and these terms will be updated.</p>

        <h2>Ending</h2>
        <p>
          You can stop using {name} at any time and ask us to delete your data, as the <Link href="/privacy">privacy page</Link> describes.
          We may end the service or any part of it. If we do, we will try to give you time to save your posts and media.
        </p>

        <h2>No guarantee</h2>
        <p>
          {name} is provided as it is, without promises that it will always work or never lose data.
          To the extent the law allows, we are not liable for lost posts, lost profits, missed timing, or a network’s decision to refuse, limit or remove a post or an account.
        </p>

        <h2>Law</h2>
        <p>These terms are governed by the laws of the State of <Fill value={LEGAL.governingLaw} blank="state" />, United States.</p>

        <h2>Changes</h2>
        <p>When these terms change, the date at the top changes too. If you keep using {name} after a change, the new terms apply.</p>

        <h2>Contact</h2>
        <p><SupportContact email={supportEmail} /></p>
      </main>
      <SiteFooter />
    </div>
  );
}

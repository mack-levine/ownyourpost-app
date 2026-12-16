import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { requireUser } from '@/lib/auth';
import { appOrigin, callbackUrl, isOperator, META_PROVIDERS, platformAppId, type MetaProvider } from '@/lib/platform-apps';
import { xMonthlyCap } from '@/lib/x-connect';
import { saveLinkedInApp, saveMetaApp, saveXApp, saveYouTubeApp } from './actions';

export const metadata: Metadata = { title: 'Sign-in setup' };
export const dynamic = 'force-dynamic';

const APPS = { ...META_PROVIDERS, pinterest: { platform: 'pinterest', label: 'Pinterest' } } as const;
type SetupProvider = keyof typeof APPS;

function noticeFor(notice: unknown, label: string): { kind: 'ok' | 'bad'; text: string } | undefined {
  switch (notice) {
    case 'saved': return { kind: 'ok', text: `Saved. Now open a business, go to Accounts, and press Connect with ${label} on its ${label} account.` };
    case 'bad_app_id': return { kind: 'bad', text: `The ${label} app ID is numbers only. Copy it again from the dashboard.` };
    case 'bad_secret': return { kind: 'bad', text: `That does not look like the ${label} app secret. Press Show next to it in the dashboard, then copy all of it.` };
    case 'bad_config_id': return { kind: 'bad', text: 'The configuration ID is numbers only. Copy it again from the configuration in the dashboard. Nothing changed.' };
    case 'not_live': return { kind: 'bad', text: 'Switch the app to Live first and tick the box. Until then the public cannot see posts Own Your Post makes on Facebook.' };
    case 'not_ready': return { kind: 'bad', text: 'Automatic posting is not switched on for this site yet. Nothing changed.' };
    case 'failed': return { kind: 'bad', text: 'That did not save. Nothing changed. Try again.' };
    default: return undefined;
  }
}

// One-time setup, for the person who runs this copy of Own Your Post: the Meta app that every business here
// signs in to Threads, Instagram and Facebook through. Anyone else gets "not found". The steps follow Meta's
// pages as read on 2026-11-10 (Threads), 2026-12-02 (Facebook) and 2026-12-03 (Instagram's Unified login, and
// the dashboard as it looked that day).
export default async function SetupPage({ searchParams }: PageProps<'/setup'>) {
  const { user } = await requireUser();
  if (!(await isOperator(user.id))) notFound();
  const { notice, p } = await searchParams;
  const [origin, threads, instagram, facebook, pinterest, youtube, xId, xCap, linkedinId] = await Promise.all([
    appOrigin(), platformAppId('threads'), platformAppId('instagram'), platformAppId('facebook'), platformAppId('pinterest'), platformAppId('youtube'),
    platformAppId('x'), xMonthlyCap(), platformAppId('linkedin'),
  ]);
  const yn = p === 'youtube' ? (notice === 'bad_client_id'
    ? { kind: 'bad' as const, text: 'That does not look like a Google client ID. It ends in .apps.googleusercontent.com. Copy it again.' }
    : noticeFor(notice, 'YouTube')) : undefined;
  const xNotice = p === 'x'
    ? notice === 'bad_app_id' ? { kind: 'bad', text: 'That does not look like the X client ID. Copy the OAuth 2.0 Client ID again. Nothing changed.' }
      : notice === 'bad_secret' ? { kind: 'bad', text: 'That does not look like the X client secret. Copy the OAuth 2.0 Client Secret again. Nothing changed.' }
      : notice === 'saved' ? { kind: 'ok', text: 'Saved. Now open a business, go to Accounts, and press Connect with X on its X account.' }
      : noticeFor(notice, 'X')
    : undefined;
  const liNotice = p === 'linkedin'
    ? notice === 'bad_app_id' ? { kind: 'bad', text: 'That does not look like a LinkedIn client ID. Copy it again from the Auth tab. Nothing changed.' }
      : notice === 'bad_secret' ? { kind: 'bad', text: 'That does not look like the LinkedIn primary client secret. Copy it again. Nothing changed.' }
      : notice === 'saved' ? { kind: 'ok', text: 'Saved. Now open a business, go to Accounts, and press Connect with LinkedIn on its LinkedIn account.' }
      : noticeFor(notice, 'LinkedIn')
    : undefined;
  const removed = (provider: MetaProvider) => `${origin}/api/connect/${provider}/removed`;
  const shown = typeof p === 'string' && p in APPS ? (p as SetupProvider) : null;

  const section = (provider: SetupProvider, appId: string | null, intro: string, steps: ReactNode, after: string, extra?: ReactNode) => {
    const { platform, label } = APPS[provider];
    const n = shown === provider ? noticeFor(notice, label) : undefined;
    return (
      <section className="card" id={platform}>
        <h2>{appId ? `${label} is set up` : `Set up ${label}, once`}</h2>
        {n && <p className={`notice ${n.kind}`} role="status">{n.text}</p>}
        <p className="muted">{appId ? `Using ${label} app ${appId}. To change it, paste a new ID and secret below.` : intro}</p>
        <ol className="plain">{steps}</ol>
        <form action={saveMetaApp.bind(null, provider)} className="stack">
          <label>
            {label} app ID
            <input name="app_id" required inputMode="numeric" pattern="[0-9]{5,25}" autoComplete="off" spellCheck={false} />
          </label>
          <label>
            {label} app secret
            <input name="app_secret" type="password" required minLength={16} maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </label>
          {extra}
          <div className="row"><button type="submit">Save {label}</button></div>
        </form>
        <p className="muted">{after}</p>
      </section>
    );
  };

  const createApp = (
    <li>
      Open{' '}
      <a href="https://developers.facebook.com/apps/creation/" target="_blank" rel="noopener noreferrer">Meta’s Create an app page</a>{' '}
      and sign in with your Facebook account. The first time, Meta asks you to register as a developer. One app can hold Threads,
      Instagram and Facebook: if you already made it, open it and add the next use case.
    </li>
  );

  return (
    <main id="main" className="shell">
      <Link href="/" className="muted back">← All businesses</Link>
      <h1>Threads, Instagram, Facebook, YouTube, Pinterest and X setup</h1>
      <p><Link href="/setup/waitlist">Waitlist and who can sign up</Link></p>
      {section('instagram', instagram,
        'Meta gives Own Your Post an app ID, a secret and a login configuration ID. You make them in Meta’s developer dashboard and paste them here. It takes about 15 minutes and is free.',
        <>
          {createApp}
          <li>
            For the use case choose the one for <strong>managing messaging and content on Instagram</strong>. Instagram’s sign-in needs the app to
            belong to a business portfolio of its own: make one named for this site, not one of the businesses that will post through it.
          </li>
          <li>Under <strong>Permissions and features</strong>, make sure <code>instagram_basic</code>, <code>instagram_content_publish</code> and <code>instagram_manage_insights</code> are added. The last one lets Own Your Post read each post’s views, reach, shares and saves.</li>
          <li>
            Open <strong>API setup with Unified login</strong> and press <strong>Create new configuration</strong>. Choose a system-user token that
            never expires, with Instagram accounts as the assets, and add <code>instagram_manage_insights</code> to its permissions. Then
            register this redirect URL and save: <code>{callbackUrl(origin, 'instagram')}</code>
          </li>
          <li>
            Open <strong>App roles</strong>, then <strong>Roles</strong>, and add each Instagram account Own Your Post should publish to as an{' '}
            <strong>Instagram Tester</strong>. Then, signed in to Instagram on the web as that account, open Settings, Website permissions, Apps and
            websites, Tester invites, and accept. It must be a business or creator account, in a business portfolio you fully control.
          </li>
          <li>Under <strong>App settings</strong>, <strong>Basic</strong>, copy the <strong>App ID</strong> and <strong>App secret</strong>. Copy the configuration’s ID from the configuration you made. Paste all three here.</li>
        </>,
        'The secret is encrypted before it is saved and is never shown again. Meta says people with a role on the app can test without app review. When you connect, Meta asks you to pick a business portfolio and its Instagram accounts: pick the one that holds this account. After the first post, open its link while signed out of Instagram to check that everyone can see it.',
        <label>
          Configuration ID
          <input name="config_id" required inputMode="numeric" pattern="[0-9]{5,25}" autoComplete="off" spellCheck={false} />
        </label>)}
      {section('facebook', facebook,
        'Meta gives Own Your Post an app ID and a secret. Facebook also needs the app switched to Live, and that needs a privacy policy address.',
        <>
          {createApp}
          <li>Add the use case for <strong>managing everything on your Page</strong>, and make sure <code>pages_show_list</code>, <code>pages_read_engagement</code>, <code>pages_manage_posts</code> and <code>read_insights</code> are all added. The last one lets Own Your Post read each post’s views and reach.</li>
          <li>
            In the Facebook Login settings, paste this under Valid OAuth Redirect URIs: <code>{callbackUrl(origin, 'facebook')}</code>
            <br />If it asks for a deauthorize address: <code>{removed('facebook')}</code>
          </li>
          <li>
            Under <strong>App settings</strong>, <strong>Basic</strong>, fill in the privacy policy ({origin}/privacy), the terms ({origin}/terms),
            the data deletion address <code>{removed('facebook')}?kind=delete</code>, an icon and a category. The privacy policy and terms are
            drafts until a lawyer has read them.
          </li>
          <li>Switch the app to <strong>Live</strong>. While it is in development, Facebook hides its posts from the public.</li>
          <li>Copy the <strong>App ID</strong> and <strong>App secret</strong> from the same screen and paste them here.</li>
        </>,
        'The secret is encrypted before it is saved and is never shown again. Until Meta reviews the app, it can post only to Pages run by people with a role on it. Meta does not say whether the public sees those posts, so check the first one while signed out.',
        <label className="check">
          <input type="checkbox" name="live" required /> <span>The app is switched to Live</span>
        </label>)}
      {section('threads', threads,
        'Meta gives Own Your Post an app ID and a secret. You make them in Meta’s developer dashboard and paste them here. It takes about 15 minutes and is free.',
        <>
          {createApp}
          <li>For the use case choose <strong>Access the Threads API</strong>. You can skip the business portfolio.</li>
          <li>
            In the app, open <strong>Use cases</strong>, then <strong>Customize</strong> on Access the Threads API. Make sure{' '}
            <code>threads_basic</code>, <code>threads_content_publish</code> and <code>threads_manage_insights</code> are all added. The last one lets Own Your Post read each post’s numbers.
          </li>
          <li>
            On that screen open <strong>Settings</strong> and paste these three addresses, then save:
            <br />Redirect Callback URLs: <code>{callbackUrl(origin, 'threads')}</code>
            <br />Uninstall Callback URL: <code>{removed('threads')}</code>
            <br />Delete Callback URL: <code>{removed('threads')}?kind=delete</code>
          </li>
          <li>
            Open <strong>App roles</strong>, then <strong>Roles</strong>, press <strong>Add People</strong>, choose <strong>Threads Tester</strong> and
            enter each Threads account Own Your Post should publish to. Then, signed in to Threads as that account, open{' '}
            <a href="https://www.threads.com/settings/account" target="_blank" rel="noopener noreferrer">Settings, Account, Website permissions</a>{' '}
            and accept the invite.
          </li>
          <li>Back in the dashboard, under <strong>App settings</strong>, <strong>Basic</strong>, copy the <strong>Threads app ID</strong> and the <strong>Threads app secret</strong> (not the plain App ID and secret above them) and paste them here.</li>
        </>,
        'The secret is encrypted before it is saved and is never shown again. Until Meta reviews the app, it can post only for the Threads accounts you add as testers, which is all your own accounts need.')}
      <section className="card" id="youtube">
        <h2>{youtube ? 'YouTube is set up' : 'Set up YouTube, once'}</h2>
        {yn && <p className={`notice ${yn.kind}`} role="status">{yn.text}</p>}
        <p className="muted">
          {youtube ? `Using Google client ${youtube}. To change it, paste a new client ID and secret below.`
            : 'Google gives Own Your Post a client ID and a secret. You make them in the Google Cloud console and paste them here. It is free.'}
        </p>
        <ol className="plain">
          <li>In the <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noopener noreferrer">Google Cloud console</a>, make a project for this site.</li>
          <li>Under <strong>APIs and services</strong>, <strong>Library</strong>, turn on the <strong>YouTube Data API v3</strong>.</li>
          <li>
            Under <strong>Google Auth Platform</strong> (the OAuth consent screen), choose <strong>External</strong>, fill in the app name, support
            email, the privacy policy ({origin}/privacy) and the terms ({origin}/terms), and add the scopes <code>youtube.upload</code> and{' '}
            <code>youtube.readonly</code>. While it is in <strong>Testing</strong>, add each Google account that owns a channel as a test user;
            Google ends those sign-ins after 7 days, so they need connecting again until the app is published and verified.
          </li>
          <li>
            Under <strong>Clients</strong>, make an OAuth client of type <strong>Web application</strong> and add this authorized redirect URI:{' '}
            <code>{callbackUrl(origin, 'youtube')}</code>
          </li>
          <li>Copy the <strong>Client ID</strong> and <strong>Client secret</strong> and paste them here.</li>
        </ol>
        <form action={saveYouTubeApp} className="stack">
          <label>
            Google client ID
            <input name="app_id" required autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </label>
          <label>
            Google client secret
            <input name="app_secret" type="password" required minLength={16} maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </label>
          <div className="row"><button type="submit">Save YouTube</button></div>
        </form>
        <p className="muted">
          The secret is encrypted before it is saved and is never shown again. Every YouTube upload waits for a person to approve it in Own
          Your Post. Google allows 100 uploads a day for the whole site until it passes YouTube&apos;s quota audit, and asks for its app
          verification before people outside the test list can connect.
        </p>
      </section>
      {section('pinterest', pinterest,
        'Pinterest gives Own Your Post an app ID and a secret. You make them on Pinterest’s developer site and paste them here. The app is free.',
        <>
          <li>Sign in to Pinterest with a business account. A personal account can be switched to a free business account in its settings.</li>
          <li>
            Open{' '}
            <a href="https://developers.pinterest.com/apps/" target="_blank" rel="noopener noreferrer">Pinterest’s My apps page</a>{' '}
            and ask for a new app. Pinterest asks for the app’s name, a clear description of what it does, and its website and privacy policy
            ({origin}/privacy). Pinterest approves it for Trial access.
          </li>
          <li>In the app’s settings, add this redirect URI and save: <code>{callbackUrl(origin, 'pinterest')}</code></li>
          <li>Copy the <strong>App ID</strong> and the <strong>App secret key</strong> and paste them here.</li>
          <li>
            Trial access makes Pins that only the account that made them can see. For Pins everyone sees, press <strong>Upgrade</strong> on the
            app in My apps and send Pinterest a short screen recording: connecting a Pinterest account here, then a Pin being made.
          </li>
        </>,
        'The secret is encrypted before it is saved and is never shown again. Until Pinterest grants Standard access, the Pins Own Your Post makes are visible only to the account that made them.')}
      <section className="card" id="x">
        <h2>{xId ? 'X is set up' : 'Set up X, once'}</h2>
        {xNotice && <p className={`notice ${xNotice.kind}`} role="status">{xNotice.text}</p>}
        <p className="muted">
          {xId ? `Using X client ${xId}. To change it, paste a new client ID and secret below.` : 'X gives Own Your Post a client ID and a client secret. X charges for every post, from credit you buy in advance.'}
          {' '}This site’s own monthly X post limit: {xCap === null ? 'none set, so X’s credit and spending limit decide.' : xCap === 0 ? '0, so X posting is off and nothing is spent.' : `${xCap} posts.`} It is the optional engine setting <code>x_monthly_post_cap</code>; 0 switches X posting off.
        </p>
        <ol className="plain">
          <li>Open <a href="https://console.x.com" target="_blank" rel="noopener noreferrer">X’s developer console</a>, sign in, and accept the developer agreement.</li>
          <li>Make an app. Under user authentication settings choose <strong>OAuth 2.0</strong>, app type <strong>Web App</strong>, and <strong>Read and write</strong>.</li>
          <li>Paste this as the callback address: <code>{callbackUrl(origin, 'x')}</code>. Use {origin} as the website.</li>
          <li>Copy the <strong>OAuth 2.0 Client ID</strong> and <strong>Client Secret</strong> (not the API key and secret) and paste them here.</li>
          <li>Buy credit in the console, and set a spending limit there. X stops posting when the credit or that limit runs out, so that is what keeps the bill in check.</li>
        </ol>
        <form action={saveXApp} className="stack">
          <label>
            X client ID
            <input name="app_id" required minLength={10} maxLength={100} pattern="[A-Za-z0-9_\-]{10,100}" autoComplete="off" spellCheck={false} />
          </label>
          <label>
            X client secret
            <input name="app_secret" type="password" required minLength={16} maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </label>
          <div className="row"><button type="submit">Save X</button></div>
        </form>
        <p className="muted">The secret is encrypted before it is saved and is never shown again.</p>
      </section>
      <section className="card" id="linkedin">
        <h2>{linkedinId ? 'LinkedIn is set up' : 'Set up LinkedIn, once'}</h2>
        {liNotice && <p className={`notice ${liNotice.kind}`} role="status">{liNotice.text}</p>}
        <p className="muted">
          {linkedinId ? `Using LinkedIn app ${linkedinId}. To change it, paste a new client ID and secret below.` : 'LinkedIn gives Own Your Post a client ID and a client secret. Posting to your own profile is free and needs no review.'}
          {' '}LinkedIn’s sign-in lasts 60 days and cannot be renewed by itself, so each profile is connected again every 60 days; an alert comes a week before.
        </p>
        <ol className="plain">
          <li>Open <a href="https://www.linkedin.com/developers/apps/new" target="_blank" rel="noopener noreferrer">LinkedIn’s Developer Portal</a> and create an app. LinkedIn asks for a Company Page to attach it to.</li>
          <li>On the app’s <strong>Products</strong> tab, add <strong>Share on LinkedIn</strong> and <strong>Sign In with LinkedIn using OpenID Connect</strong>.</li>
          <li>On the <strong>Auth</strong> tab, add this under Authorized redirect URLs: <code>{callbackUrl(origin, 'linkedin')}</code></li>
          <li>Copy the <strong>Client ID</strong> and <strong>Primary Client Secret</strong> from the Auth tab and paste them here.</li>
        </ol>
        <form action={saveLinkedInApp} className="stack">
          <label>
            LinkedIn client ID
            <input name="app_id" required minLength={8} maxLength={40} pattern="[A-Za-z0-9]{8,40}" autoComplete="off" spellCheck={false} />
          </label>
          <label>
            LinkedIn client secret
            <input name="app_secret" type="password" required minLength={8} maxLength={128} autoComplete="off" autoCapitalize="none" spellCheck={false} />
          </label>
          <div className="row"><button type="submit">Save LinkedIn</button></div>
        </form>
        <p className="muted">The secret is encrypted before it is saved and is never shown again. Company Pages need LinkedIn’s separate, reviewed Community Management API and are not posted to.</p>
      </section>
    </main>
  );
}

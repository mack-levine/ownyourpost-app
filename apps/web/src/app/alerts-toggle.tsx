'use client';

import { useEffect, useState } from 'react';

type State = 'checking' | 'unsupported' | 'ios_needs_home_screen' | 'blocked' | 'dismissed' | 'off' | 'on' | 'working' | 'failed';
type Test = 'idle' | 'sending' | 'sent' | 'none' | 'failed';

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

const save = (sub: PushSubscription) =>
  fetch('/api/push/subscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(sub) });

// "Time to post" alerts on this phone or computer, through the browser's own push service (free).
export function AlertsToggle() {
  const [state, setState] = useState<State>('checking');
  const [test, setTest] = useState<Test>('idle');

  useEffect(() => {
    (async () => {
      const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
      const standalone = window.matchMedia('(display-mode: standalone)').matches;
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        setState(ios && !standalone ? 'ios_needs_home_screen' : 'unsupported');
        return;
      }
      if (Notification.permission === 'denied') return setState('blocked');
      const reg = await navigator.serviceWorker.getRegistration('/');
      const sub = await reg?.pushManager.getSubscription();
      setState(sub ? 'on' : 'off');
      // Tell the server again in case it forgot this device (a push that failed removes it there).
      if (sub) void save(sub).catch(() => undefined);
    })().catch(() => setState('unsupported'));
  }, []);

  async function turnOn() {
    setState('working');
    try {
      const key = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      if (!key) throw new Error('no key');
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const answer = await Notification.requestPermission();
      // "default" means the browser's question was closed or never seen, which is not the same as blocked.
      if (answer !== 'granted') return setState(answer === 'denied' ? 'blocked' : 'dismissed');
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      setState((await save(sub)).ok ? 'on' : 'failed');
    } catch {
      setState('failed');
    }
  }

  async function turnOff() {
    setState('working');
    setTest('idle');
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sub = await reg?.pushManager.getSubscription();
    if (sub) {
      await fetch('/api/push/subscribe', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe();
    }
    setState('off');
  }

  async function sendTest() {
    setTest('sending');
    try {
      const res = await fetch('/api/push/test', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as { sent?: number };
      setTest(!res.ok ? 'failed' : data.sent ? 'sent' : 'none');
    } catch {
      setTest('failed');
    }
  }

  return (
    <section className="card">
      <h2>Alerts on this device</h2>
      {state === 'checking' && <p className="muted">Checking…</p>}
      {state === 'on' && (
        <>
          <p className="notice ok">On. This device buzzes when it&apos;s time to post or a post fails.</p>
          <div className="row">
            <button type="button" className="secondary" onClick={sendTest} disabled={test === 'sending'}>
              {test === 'sending' ? 'Sending…' : 'Send a test alert'}
            </button>
            <button type="button" className="secondary" onClick={turnOff}>Turn off</button>
          </div>
          <div role="status" aria-live="polite">
            {test === 'sent' && <p className="muted">Sent. It should pop up within a few seconds. Nothing? Check that this browser is allowed to show notifications in your computer or phone settings, and that Do Not Disturb is off.</p>}
            {test === 'none' && <p className="notice warn">The server had lost track of this device. Turn alerts off, then on again.</p>}
            {test === 'failed' && <p className="notice bad">The test did not send. Try again in a minute.</p>}
          </div>
        </>
      )}
      {(state === 'off' || state === 'failed' || state === 'dismissed') && (
        <>
          <p className="muted">Get a buzz on this phone or computer when it&apos;s time to post. Do this once on each device you use.</p>
          {state === 'failed' && <p className="notice bad">That didn&apos;t work. Try again, or try another browser.</p>}
          {state === 'dismissed' && (
            <p className="notice warn">
              The browser&apos;s question was closed before you answered. Press the button again and choose Allow. If no
              question appears, click the bell or lock icon in the address bar and allow notifications there.
            </p>
          )}
          <div className="row"><button type="button" onClick={turnOn}>Turn on alerts</button></div>
        </>
      )}
      {state === 'working' && <p className="muted">One moment… If your browser asks, choose Allow.</p>}
      {state === 'blocked' && (
        <p className="notice warn">
          This browser is blocking alerts for Own Your Post. Click the lock icon at the left of the address bar, set
          Notifications to Allow, then reload this page.
        </p>
      )}
      {state === 'ios_needs_home_screen' && (
        <p className="notice warn">On iPhone: tap Share, then Add to Home Screen. Open Own Your Post from the new icon and turn alerts on there.</p>
      )}
      {state === 'unsupported' && <p className="muted">This browser can&apos;t show alerts. Chrome, Edge, Firefox or Safari can.</p>}
    </section>
  );
}

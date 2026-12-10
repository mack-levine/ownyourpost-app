'use client';

import { useActionState } from 'react';
import { addWebhook, createApiKey, type ShowOnce } from './actions';
import { EVENT_HELP, WEBHOOK_EVENTS } from '@/lib/webhook-events';

const empty: ShowOnce = { value: null, error: null };

function Reveal({ state, what }: { state: ShowOnce; what: string }) {
  return (
    <>
      {state.error && <p className="notice bad" role="alert">{state.error}</p>}
      {state.value && (
        <div className="notice warn" role="status">
          <p>Copy this {what} now. Own Your Post will not show it again.</p>
          <p><code style={{ wordBreak: 'break-all', userSelect: 'all' }}>{state.value}</code></p>
        </div>
      )}
    </>
  );
}

export function NewKeyForm({ workspaceId }: { workspaceId: string }) {
  const [state, action, pending] = useActionState(createApiKey.bind(null, workspaceId), empty);
  return (
    <form action={action} className="stack">
      <label>
        Name
        <input name="label" required maxLength={60} placeholder="Zapier" autoComplete="off" />
        <span className="muted">So you can tell your keys apart later.</span>
      </label>
      <fieldset>
        <legend>What it may do</legend>
        <label className="check"><input type="radio" name="scope" value="read" defaultChecked /> Read posts and accounts only</label>
        <label className="check"><input type="radio" name="scope" value="read_write" /> Also write drafts, propose posts, cancel waiting posts and add photos</label>
      </fieldset>
      <div className="row"><button type="submit" disabled={pending}>{pending ? 'Making…' : 'Make a key'}</button></div>
      <Reveal state={state} what="key" />
    </form>
  );
}

export function NewWebhookForm({ workspaceId }: { workspaceId: string }) {
  const [state, action, pending] = useActionState(addWebhook.bind(null, workspaceId), empty);
  return (
    <form action={action} className="stack">
      <label>
        Address
        <input name="url" type="url" required maxLength={500} placeholder="https://hooks.example.com/sentstamp" autoComplete="off" spellCheck={false} />
      </label>
      <p className="muted">A Slack incoming-webhook address gets each event as a plain message in its channel.</p>
      <fieldset>
        <legend>Send these events</legend>
        {WEBHOOK_EVENTS.map((e) => (
          <label key={e} className="check"><input type="checkbox" name="event" value={e} defaultChecked /> <code>{e}</code> {EVENT_HELP[e]}</label>
        ))}
      </fieldset>
      <div className="row"><button type="submit" disabled={pending}>{pending ? 'Checking the address…' : 'Add address'}</button></div>
      <Reveal state={state} what="signing secret" />
    </form>
  );
}

'use client';

import { useActionState } from 'react';
import { mintMcpToken, type MintState } from '../more-actions';

const empty: MintState = { token: null, error: null };

export function MintToken({ workspaceId }: { workspaceId: string }) {
  const [state, action, pending] = useActionState(mintMcpToken.bind(null, workspaceId), empty);
  return (
    <form action={action} className="stack">
      <label>Label<input name="label" defaultValue="Claude Code" maxLength={40} /></label>
      <button type="submit" disabled={pending}>{pending ? 'Creating…' : 'Create an agent token'}</button>
      {state.error && <p className="notice bad" role="alert">{state.error}</p>}
      {state.token && (
        <p className="notice warn" role="status">
          Copy this token now. It will not be shown again.
          <br />
          <code>{state.token}</code>
        </p>
      )}
    </form>
  );
}

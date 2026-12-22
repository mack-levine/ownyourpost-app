// The post page's Follow-up reply card (migration 0072): the reply's words, when it goes, and what happened on
// each account. Owners and admins change it here; once it went out anywhere only "off for the rest" is left.
import { Pf, handleText, platformLabel } from '@/app/ui/platform';
import { loadFollowUp, type FollowUpSend } from '@/lib/follow-up';
import { FOLLOW_UP_DELAYS, FOLLOW_UP_MAX, followUpWhyNot } from '@/lib/follow-up-shared';
import { formatInZone } from '@/lib/status';
import { setFollowUp } from './follow-up-actions';

export interface FollowUpTarget { id: string; platform: string; handle: string; auto: boolean; status: string }

const SEND: Record<FollowUpSend['status'], [string, string]> = {
  waiting: ['amber', 'Waiting to retry'], sending: ['amber', 'Sending'], sent: ['green', 'Replied'], failed: ['red', 'Didn’t go out'], unknown: ['amber', 'Check it'],
};

export async function FollowUpCard({ workspaceId, postId, targets, mayChange, tz, notice, problem }: {
  workspaceId: string; postId: string; targets: FollowUpTarget[]; mayChange: boolean; tz: string; notice?: string; problem?: string;
}) {
  const { followUp, sends, sendingOn, tooEarly } = await loadFollowUp(workspaceId, postId);
  if (!followUp && !mayChange) return null;
  // Mirrors follow_up_went_out() in migration 0072: only then are the words and time locked.
  const started = sends.some((s) => ['sending', 'sent', 'unknown'].includes(s.status) || (s.status === 'failed' && (s.reply_ids?.length ?? 0) > 0));
  const delayLabel = FOLLOW_UP_DELAYS.find((d) => d.minutes === followUp?.delay_minutes)?.label ?? `${followUp?.delay_minutes} minutes later`;
  const live = targets.filter((t) => t.status !== 'cancelled');
  const action = setFollowUp.bind(null, workspaceId, postId);

  return (
    <section className="card" id="follow-up" aria-labelledby="follow-up-title">
      <div className="card-head"><h2 id="follow-up-title">Follow-up reply</h2><span className="muted">{followUp?.enabled ? delayLabel : 'Off'}</span></div>
      {notice === 'saved' && <p className="notice ok" role="status">Saved. The reply goes out {delayLabel.toLowerCase()} on each account that can take it.</p>}
      {notice === 'off' && <p className="notice ok" role="status">Turned off. Nothing more goes out.</p>}
      {problem && <p className="notice bad" role="alert">{problem.slice(0, 400)}</p>}
      {!sendingOn && <p className="notice warn" role="status">Follow-up replies are switched off for now, so none goes out. What you save here waits until they are switched on.</p>}
      {followUp && <p style={{ whiteSpace: 'pre-wrap' }}>{followUp.body}</p>}
      {followUp && (
        <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
          {live.map((t) => {
            const s = sends.find((x) => x.target_id === t.id);
            const why = followUpWhyNot(t.platform, t.auto);
            return (
              <li key={t.id}>
                <Pf platform={t.platform} /> {platformLabel(t.platform)} {handleText(t.platform, t.handle)}:{' '}
                {s ? (
                  <>
                    <span className={`chip ${SEND[s.status][0]}`}>{SEND[s.status][1]}</span>
                    {s.permalink && <> <a href={s.permalink} target="_blank" rel="noreferrer">Open the reply</a></>}
                    {s.status === 'waiting' && <span className="muted"> next try {formatInZone(s.due_at, tz, { hour: 'numeric', minute: '2-digit' })}</span>}
                    {s.error && s.status !== 'sent' && <span className="muted"> {s.error}</span>}
                  </>
                ) : why ? <span className="muted">not here ({why})</span>
                  : tooEarly.has(t.id) ? <span className="muted">not here (this post was already out before replies began on {platformLabel(t.platform)})</span>
                  : <span className="muted">{!followUp.enabled ? 'off' : !sendingOn ? 'waits until follow-ups are switched on' : t.status === 'published' ? 'goes out soon' : 'goes out after the post'}</span>}
              </li>
            );
          })}
        </ul>
      )}
      {mayChange && (
        <form action={action} className="stack">
          <input type="hidden" name="follow_up_present" value="1" />
          {started ? (
            <>
              <input type="hidden" name="follow_up_body" value={followUp?.body ?? ''} />
              <input type="hidden" name="follow_up_delay" value={followUp?.delay_minutes ?? 0} />
              {followUp?.enabled && <div className="row"><button type="submit" className="secondary">Turn it off for the rest</button></div>}
              <span className="muted">It already went out on at least one account, so its words and time stay as they are.</span>
            </>
          ) : (
            <>
              <label className="check"><input type="checkbox" name="follow_up_on" defaultChecked={followUp?.enabled ?? false} /> Also post a reply under this post</label>
              <label>
                <span>The reply <span className="hint">(same words on every account)</span></span>
                <textarea name="follow_up_body" rows={3} maxLength={FOLLOW_UP_MAX} defaultValue={followUp?.body ?? ''} placeholder="Link’s here: https://…" />
              </label>
              <label>
                <span>When</span>
                <select name="follow_up_delay" defaultValue={followUp?.delay_minutes ?? 0}>
                  {FOLLOW_UP_DELAYS.map((d) => <option key={d.minutes} value={d.minutes}>{d.label}</option>)}
                </select>
              </label>
              <span className="muted">If the post is already out, the time counts from when you save. Saving also tries again where it didn’t go out.</span>
              <div className="row"><button type="submit">Save follow-up</button></div>
            </>
          )}
        </form>
      )}
    </section>
  );
}

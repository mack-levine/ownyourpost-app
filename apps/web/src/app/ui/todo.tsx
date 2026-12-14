import Link from 'next/link';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { approvePost, cancelTarget, markPosted, retryTarget } from '@/app/w/[workspaceId]/posts/[postId]/actions';
import { CopyButton } from '@/app/w/[workspaceId]/posts/[postId]/copy-button';
import { PostItYourself } from '@/app/w/[workspaceId]/posts/[postId]/post-it-yourself';
import { formatInZone } from '@/lib/status';
import { Icon } from './icons';
import { Pf, handleText, platformLabel } from './platform';

export interface TodoItem {
  targetId: string; status: string; postId: string; workspaceId: string; business: string; color: string; timezone: string;
  platform: string; handle: string; caption: string; scheduledAt: string | null; photos: number;
  error: string | null; errorAction: string | null; mayPost: boolean; mayRetry: boolean; mayApprove: boolean; version: number;
  /** Other platforms the same post is waiting on (one approval covers them all). */
  also: string[];
}

const ago = (iso: string, now: number) => {
  const min = Math.round((now - new Date(iso).getTime()) / 60_000);
  if (min < 1) return 'due now';
  if (min < 60) return `${min} min late`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h late`;
  return `${Math.round(min / 1440)} days late`;
};

/**
 * One thing waiting on a person, with everything needed to finish it right here: open the platform with
 * the words filled in, copy them, mark it posted, or skip it. `back` is the page to return to.
 */
export function Todo({ item, back, showBusiness, now }: { item: TodoItem; back: string; showBusiness: boolean; now: number }) {
  const href = `/w/${item.workspaceId}/posts/${item.postId}`;
  const tone = item.status === 'failed' ? 'red' : item.status === 'pending_approval' ? 'blue' : '';
  const what = item.status === 'awaiting_owner' ? 'Your turn to post' : item.status === 'failed' ? 'Didn’t go out'
    : item.status === 'at_risk' ? 'Needs a look' : 'Waiting for your approval';
  return (
    <li className={`todo ${tone}`}>
      <div className="todo-head">
        <span className="pfs"><Pf platform={item.platform} />{item.also.map((p, i) => <Pf key={`${p}${i}`} platform={p} />)}</span>
        <strong>{item.also.length ? `${item.also.length + 1} accounts` : platformLabel(item.platform)}</strong>
        {!item.also.length && <span className="muted">{handleText(item.platform, item.handle)}</span>}
        {showBusiness && <span className="chip"><span className="dot" style={{ ['--biz' as string]: item.color, width: 8, height: 8 }} />{item.business}</span>}
        <span className={`chip ${tone === 'red' ? 'red' : tone === 'blue' ? 'blue' : 'amber'}`}>{what}</span>
        {item.scheduledAt && (
          <span className="when">
            {formatInZone(item.scheduledAt, item.timezone, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
            {item.status === 'awaiting_owner' ? ` · ${ago(item.scheduledAt, now)}` : ''}
          </span>
        )}
      </div>
      <Link href={href} className="caption clamp3" style={{ color: 'inherit', textDecoration: 'none' }}>{item.caption}</Link>
      {item.photos > 0 && <span className="muted">{item.photos === 1 ? '1 photo' : `${item.photos} photos`} to add{item.status === 'awaiting_owner' && item.mayPost ? `: Open ${platformLabel(item.platform)} saves ${item.photos === 1 ? 'it' : 'them'}` : <>: <Link href={href}>open the post to save {item.photos === 1 ? 'it' : 'them'}</Link></>}</span>}
      {item.error && <p className="notice warn small">{item.error} <strong>{item.errorAction}</strong></p>}

      {item.status === 'awaiting_owner' && item.mayPost && (
        <>
          <div className="row">
            <PostItYourself small workspaceId={item.workspaceId} postId={item.postId} targetId={item.targetId} caption={item.caption} platform={platformLabel(item.platform)} label={`Open ${platformLabel(item.platform)}`} />
            <CopyButton text={item.caption} small />
          </div>
          <form action={markPosted.bind(null, item.workspaceId, item.postId, item.targetId)} className="inline">
            <input type="hidden" name="back" value={back} />
            <input name="link" type="url" inputMode="url" placeholder="Link to the live post (optional)" autoComplete="off" aria-label="Link to the live post, optional" />
            <button type="submit" className="sm"><Icon name="check" size={15} /> Mark posted</button>
          </form>
          <form action={cancelTarget.bind(null, item.workspaceId, item.postId, item.targetId)}>
            <input type="hidden" name="back" value={back} />
            <ConfirmSubmit small label="Skip this one" confirmLabel="Yes, skip it" keepLabel="Keep" question="Skip it? It will show as cancelled for this account." />
          </form>
        </>
      )}
      {item.status === 'failed' && (
        <div className="row">
          {item.mayRetry && (
            <form action={retryTarget.bind(null, item.workspaceId, item.postId, item.targetId)}>
              <input type="hidden" name="back" value={back} />
              <button type="submit" className="sm">Retry now</button>
            </form>
          )}
          <Link className="button secondary sm" href={href}>Open the post</Link>
        </div>
      )}
      {item.status === 'pending_approval' && (
        <div className="row">
          {item.mayApprove && (
            <form action={approvePost.bind(null, item.workspaceId, item.postId, item.version)}>
              <input type="hidden" name="back" value={back} />
              <button type="submit" className="sm"><Icon name="check" size={15} /> Approve for {item.scheduledAt ? formatInZone(item.scheduledAt, item.timezone, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : 'its time'}</button>
            </form>
          )}
          <Link className="button secondary sm" href={`${href}/edit`}>Edit first</Link>
          <Link className="button ghost sm" href={href}>Open</Link>
        </div>
      )}
      {item.status === 'at_risk' && (
        <div className="row">
          {item.mayPost && <Link className="button sm" href={`${href}/edit`}><Icon name="edit" size={15} /> Fix it</Link>}
          <Link className={`button sm ${item.mayPost ? 'secondary' : ''}`} href={href}>Open the post</Link>
        </div>
      )}
    </li>
  );
}

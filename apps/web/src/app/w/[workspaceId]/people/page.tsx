import type { Metadata } from 'next';
import { HANDLE_EXAMPLES, mentionText, TAG_PLATFORMS, type TagPlatform } from '@sentstamp/connectors/tags';
import { ConfirmSubmit } from '@/app/confirm-submit';
import { Pf, platformLabel } from '@/app/ui/platform';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { loadPeople, type Person } from '@/lib/people';
import { deletePerson, savePerson } from './actions';

export const metadata: Metadata = { title: 'People' };

const PLATFORMS = Object.keys(TAG_PLATFORMS) as TagPlatform[];

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  saved: { kind: 'ok', text: 'Saved. Posts that tag them use these handles from now on, including posts already scheduled.' },
  deleted: { kind: 'ok', text: 'Removed. Posts that already tag them go out with their plain name.' },
  name: { kind: 'bad', text: 'Give them a name of up to 60 characters, without [ or ].' },
  exists: { kind: 'bad', text: 'Someone with that name is already on the list. Change them instead, or use a different name.' },
  handle: { kind: 'bad', text: 'One handle doesn’t look right. Nothing was saved.' },
  failed: { kind: 'bad', text: 'That did not save. Nothing changed. Try again.' },
};

/** What a handle in the words does there, in plain words. */
const DOES: Record<TagPlatform, string> = {
  x: 'tags them (a link, and they’re notified)',
  instagram: 'tags them in the caption (up to 20 a post)',
  threads: 'tags them',
  bluesky: 'tags them (Own Your Post makes it a real Bluesky mention)',
  tiktok: 'tags them',
  mastodon: 'tags them (write it as name@server)',
  youtube: 'shows their @handle in the description; YouTube usually links it',
  telegram: 'shows their @username, which Telegram links',
  reddit: 'writes u/name (you post Reddit by hand)',
};

function PersonFields({ person }: { person?: Person }) {
  return (
    <>
      <label>
        Name
        <input name="name" required maxLength={60} defaultValue={person?.name ?? ''} placeholder="Jane Doe" autoComplete="off" />
      </label>
      <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
        {PLATFORMS.map((p) => (
          <label key={p}>
            <span className="row" style={{ gap: 6 }}><Pf platform={p} /> {platformLabel(p)}</span>
            <input
              name={`handle_${p}`} defaultValue={person?.handles[p] ?? ''} placeholder={HANDLE_EXAMPLES[p]}
              autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={100}
            />
          </label>
        ))}
      </div>
    </>
  );
}

export default async function PeoplePage({ params, searchParams }: PageProps<'/w/[workspaceId]/people'>) {
  const { workspaceId } = await params;
  const { notice, platform } = await searchParams;
  const { role } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const people = await loadPeople(workspaceId);
  const editor = can(role, 'post.draft');
  const n = typeof notice === 'string' ? NOTICES[notice] : undefined;
  const badPlatform = notice === 'handle' && typeof platform === 'string' && platform in TAG_PLATFORMS ? platform as TagPlatform : null;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>People</h1>
          <p className="sub">People you tag, with their handle on each platform</p>
        </div>
      </div>
      {n && (
        <p className={`notice ${n.kind}`} role="status">
          {n.text}{badPlatform ? ` Check the ${platformLabel(badPlatform)} handle: it should look like ${HANDLE_EXAMPLES[badPlatform]}.` : ''}
        </p>
      )}

      <section className="card">
        <h2>How tagging works</h2>
        <p>
          In a post, pick <strong>Tag someone</strong> under the words. It adds <code>@[Their name]</code>. When the post goes out,
          each platform gets that person’s own handle there. Where they have no handle, or the platform can’t tag (Facebook, LinkedIn,
          Pinterest, Substack, Discord, Slack), it’s just their name. Everything else in the post stays the same everywhere.
        </p>
        <details>
          <summary>What the handle does on each platform</summary>
          <ul className="plain">
            {PLATFORMS.map((p) => <li key={p}><Pf platform={p} /> <strong>{platformLabel(p)}</strong> ({mentionText(p, HANDLE_EXAMPLES[p])}): {DOES[p]}</li>)}
          </ul>
        </details>
      </section>

      <section className="card">
        <h2>People ({people.length})</h2>
        {people.length === 0 && <p className="muted">Nobody yet. Add the first person below.</p>}
        <ul className="plain stack">
          {people.map((p) => (
            <li key={p.id}>
              <details>
                <summary>
                  <strong>{p.name}</strong>{' '}
                  <span className="muted">
                    {PLATFORMS.filter((pl) => p.handles[pl]).map((pl) => `${platformLabel(pl)} ${mentionText(pl, p.handles[pl]!)}`).join(' · ') || 'No handles yet'}
                  </span>
                </summary>
                {editor ? (
                  <div className="stack" style={{ marginTop: 10 }}>
                    <form action={savePerson.bind(null, workspaceId)} className="stack">
                      <input type="hidden" name="id" value={p.id} />
                      <PersonFields person={p} />
                      <div className="row"><button type="submit" className="sm">Save</button></div>
                    </form>
                    <form action={deletePerson.bind(null, workspaceId, p.id)}>
                      <ConfirmSubmit small label="Remove from the list" confirmLabel="Yes, remove" keepLabel="Keep"
                        question={`Remove ${p.name}? Posts that tag them go out with their plain name.`} />
                    </form>
                  </div>
                ) : null}
              </details>
            </li>
          ))}
        </ul>
      </section>

      {editor && (
        <section className="card">
          <h2>Add a person</h2>
          <p className="muted">Fill in only the platforms they’re on. You can paste a profile link; the handle is taken from it.</p>
          <form action={savePerson.bind(null, workspaceId)} className="stack">
            <PersonFields />
            <div className="row"><button type="submit">Add</button></div>
          </form>
        </section>
      )}
    </>
  );
}

import type { Metadata } from 'next';
import Link from 'next/link';
import { requireWorkspaceAction } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { signedMediaUrls } from '@/lib/media-server';
import { loadBrand, loadShow } from '@/lib/slideshow';
import { userClient } from '@/lib/supabase/server';
import { notFound } from 'next/navigation';
import { SlideEditor, type EditorSlide } from './editor';
import { practiceMode } from '@/lib/dev/fixture-client';
import { loadTikTokCreator, type CreatorState } from '@/lib/tiktok-creator';
import { duplicateSlideshow, scheduleSlideshow } from '../actions';
import { TikTokScheduleFields } from './tiktok-fields';

export const metadata: Metadata = { title: 'Edit slideshow' };

const NOTICES: Record<string, { kind: 'ok' | 'bad'; text: string }> = {
  wrote: { kind: 'ok', text: 'Slides are written. Change anything, then save.' },
  no_credit: { kind: 'bad', text: 'The writing account is out of credit, so these slides were written without it: your idea was not used, and anything the brand brief does not say is a [Fill in] blank. Fill them in, or add credit and write a new one.' },
  blanks: { kind: 'ok', text: 'Slides are started from your brand brief. Your idea was not used, and anything the brief does not say is a [Fill in] blank. Fill them in, then save.' },
  unfilled: { kind: 'bad', text: 'Some slides or the caption are still blank. Fill them in and save, then schedule. Nothing was scheduled.' },
  ready_made: { kind: 'bad', text: 'The writer did not give a usable answer, so these slides were written without it: your idea was not used, and anything the brand brief does not say is a [Fill in] blank. Fill them in, or write a new one.' },
  copied: { kind: 'ok', text: 'Copied. This one is a new draft.' },
  practice_copy: { kind: 'bad', text: 'Practice mode does not keep a copy. On a real database, Make a copy starts a new draft.' },
  account: { kind: 'bad', text: 'Pick an account.' },
  time: { kind: 'bad', text: 'Pick a date and time that has not passed, or save it as a draft.' },
  consent: { kind: 'bad', text: 'Tick the box to approve this exact post before TikTok can send it.' },
  privacy: { kind: 'bad', text: 'Choose who can see a direct post. TikTok does not allow a default.' },
  unsaved: { kind: 'bad', text: 'Save your changes first, then schedule. Nothing was scheduled.' },
  tiktok_reminder: { kind: 'bad', text: 'This TikTok account posts from Own Your Post, so it has no reminders. Send it to your TikTok inbox, post it directly, or download the slides.' },
  commercial: { kind: 'bad', text: 'You need to indicate if your content promotes yourself, a third party, or both.' },
  owner: { kind: 'bad', text: 'Only an owner or admin can send a post through TikTok. You can still save a reminder and post it yourself.' },
  child: { kind: 'bad', text: 'Tick the box about children in the pictures first.' },
  render: { kind: 'bad', text: 'The slides could not be drawn. Nothing was scheduled.' },
  shape: { kind: 'bad', text: 'These slides are too tall to post to Instagram automatically: it takes nothing taller than 4:5. Make the slides 4:5, or leave Instagram out.' },
  changed: { kind: 'bad', text: 'The slideshow changed while it was being drawn, or is already on the calendar. Nothing was scheduled. Check it and schedule again.' },
  picture: { kind: 'bad', text: 'A picture on one of the slides could not be read. Pick it again. Nothing was scheduled.' },
  failed: { kind: 'bad', text: 'That did not schedule. Nothing changed.' },
};

export default async function SlideshowPage({ params, searchParams }: PageProps<'/w/[workspaceId]/studio/[slideshowId]'>) {
  const { workspaceId, slideshowId } = await params;
  const sp = await searchParams;
  const { workspace, role } = await requireWorkspaceAction(workspaceId, 'workspace.read');
  const [loaded, brand] = await Promise.all([loadShow(workspaceId, slideshowId), loadBrand(workspaceId)]);
  if (!loaded) notFound();
  const { show, slides } = loaded;
  const writer = can(role, 'post.draft');
  const owner = can(role, 'post.schedule_without_approval');
  const supabase = await userClient();
  const assetIds = slides.map((s) => s.media_asset_id).filter((id): id is string => !!id);
  const [{ data: accounts }, { data: holds }, assetResult, { data: libraryRows }] = await Promise.all([
    supabase.from('social_accounts').select('id, platform, handle, publish_mode').eq('workspace_id', workspaceId).is('removed_at', null).in('platform', ['tiktok', 'instagram']),
    supabase.from('workspace_holds').select('require_child_consent').eq('workspace_id', workspaceId).maybeSingle(),
    assetIds.length ? supabase.from('media_assets').select('id, r2_key').in('id', assetIds) : Promise.resolve({ data: [] as { id: string; r2_key: string }[] }),
    supabase.from('media_assets').select('id, r2_key, alt_text, mime').eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(24),
  ]);
  const assets = assetResult.data ?? [];
  const libraryAssets = (libraryRows ?? []).filter((a) => String(a.mime ?? '').startsWith('image/')).slice(0, 12);
  const keys = [...assets.map((a) => a.r2_key), ...libraryAssets.map((a) => a.r2_key as string)];
  const signed = await signedMediaUrls(keys);
  const urlById = new Map(assets.map((a) => [a.id, signed.get(a.r2_key) ?? null]));
  const library = libraryAssets.flatMap((a) => {
    const url = signed.get(a.r2_key as string);
    return url ? [{ id: a.id as string, url, alt: String(a.alt_text ?? '') }] : [];
  });
  const editorSlides: EditorSlide[] = slides.map((s) => ({
    id: s.id, role: s.role, text: s.body, style: s.text_style, color: s.text_color, align: s.align,
    y: s.y_percent, darken: s.darken, plateFrom: s.plate_from, plateTo: s.plate_to,
    imageUrl: s.media_asset_id ? urlById.get(s.media_asset_id) ?? null : null,
    credit: s.image_credit,
  }));
  const notice = typeof sp.notice === 'string' ? NOTICES[sp.notice] : undefined;
  const tiktokReady = !!(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET);
  const accountRows = (accounts ?? []) as { id: string; platform: string; handle: string; publish_mode: string }[];
  const creators: Record<string, CreatorState> = {};
  for (const account of accountRows.filter((a) => a.platform === 'tiktok')) {
    if (practiceMode()) {
      creators[account.id] = {
        ok: true, nickname: 'Pine Hill', username: account.handle, sample: true, commentDisabled: false, maxVideoPostDurationSec: 600,
        privacyOptions: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'],
      };
    } else if (account.publish_mode === 'auto') {
      creators[account.id] = await loadTikTokCreator(account.id);
    } else {
      creators[account.id] = { ok: false, message: 'This account is posted by hand. Connect TikTok to load its live settings for a direct post.' };
    }
  }

  return (
    <>
      <div className="page-head">
        <div>
          <Link className="crumb" href={`/w/${workspaceId}/studio`}>Slideshows</Link>
          <h1>{show.title || show.format_name}</h1>
          <p className="sub">{show.format_name}. The preview uses the same line breaks as the file you download.</p>
        </div>
        <div className="row">
          {writer && <form action={duplicateSlideshow.bind(null, workspaceId, slideshowId)}><button className="secondary" type="submit">Make a copy</button></form>}
          <a className="button secondary" href={`/w/${workspaceId}/studio/${slideshowId}/export`}>Download slides</a>
        </div>
      </div>
      {notice && <p className={`notice ${notice.kind}`} role="status">{notice.text}</p>}

      <SlideEditor
        workspaceId={workspaceId}
        slideshowId={slideshowId}
        initialAspect={show.aspect}
        initialRevision={show.revision ?? 0}
        initialCaption={show.caption}
        initialTags={(show.hashtags ?? []).map((t) => `#${t}`).join(' ')}
        slides={editorSlides}
        locked={!writer || !!show.post_id}
        imagePolicy={brand?.image_policy ?? 'real_photos'}
        canSearch={(brand?.image_policy ?? 'real_photos') !== 'illustrated' && !!(process.env.UNSPLASH_ACCESS_KEY || process.env.PEXELS_API_KEY)}
        canGenerate={(brand?.image_policy ?? 'real_photos') !== 'real_photos' && !!process.env.OPENAI_API_KEY}
        library={library}
      />

      {writer && !show.post_id && (
        <form id="slideshow-schedule" action={scheduleSlideshow.bind(null, workspaceId, slideshowId)} className="card">
          <h2>Put it on the calendar</h2>
          <p className="muted">Save the slides first. The file that goes out is drawn from what is saved. TikTok pulls photos from a public address you verify in the developer app. Until that audit and domain are done, download the slides or save a reminder and post them yourself. Instagram is a reminder too: Own Your Post does not publish Instagram carousels yet.</p>
          {accountRows.length === 0 ? (
            <p>Link a TikTok or Instagram account on the <Link href={`/w/${workspaceId}/accounts`}>Accounts</Link> page, or just download the slides.</p>
          ) : (
            <TikTokScheduleFields
              accounts={accountRows}
              creators={creators}
              owner={owner}
              tiktokReady={tiktokReady}
              timezone={workspace.timezone}
              requireChild={!!holds?.require_child_consent}
            />
          )}
          {!tiktokReady && <p className="muted">TikTok posting from this site is not set up yet. The reminder and the download still work. Setup is in the Slideshow Studio readme.</p>}
        </form>
      )}
      {show.post_id && <p><Link href={`/w/${workspaceId}/posts/${show.post_id}`}>Open it on the calendar</Link></p>}
    </>
  );
}

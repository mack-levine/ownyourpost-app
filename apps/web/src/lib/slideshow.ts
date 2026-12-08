import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  composeSlideshow, formatFromReference, providersFromEnv, referenceVisionPrompt, slideSvg,
  type Aspect, type BrandBrief, type ImagePolicy, type PlugMode, type SlideshowDraft, type SlideshowFormat, type TextStyle,
} from '@sentstamp/slideshow';
import { svgToJpeg } from '@sentstamp/slideshow/raster';
import { zipStore } from '@sentstamp/slideshow/zip';
import { pictureAllowed, type PictureSource } from '@sentstamp/slideshow';
import { originalKey } from '@sentstamp/media/storage';
import { practiceMode } from '@/lib/dev/fixture-client';
import { mediaStore, signedMediaUrls } from '@/lib/media-server';
import { imageInfo } from '@/lib/image-size';
import { safeImage } from '@/lib/safe-fetch';
import { adminClient } from '@/lib/supabase/admin';
import { userClient } from '@/lib/supabase/server';

export interface BrandRow {
  workspace_id: string;
  product_name: string;
  product_url: string | null;
  description: string;
  voice: string;
  audience: string;
  niche: string;
  image_policy: ImagePolicy;
  image_keywords: string[];
  plug_mode: PlugMode;
  shows_children: boolean;
  extra_banned: string[];
  research_opt_in?: boolean;
}

export interface SlideRow {
  id: string;
  slideshow_id: string;
  workspace_id: string;
  position: number;
  role: string;
  body: string;
  text_style: TextStyle;
  text_color: string;
  align: 'left' | 'center';
  y_percent: number;
  darken: number;
  image_source: string;
  image_credit: string | null;
  plate_from: string;
  plate_to: string;
  media_asset_id: string | null;
}

export interface ShowRow {
  id: string;
  workspace_id: string;
  format_key: string | null;
  format_name: string;
  title: string;
  hook: string;
  caption: string;
  hashtags: string[];
  aspect: Aspect;
  status: string;
  post_id: string | null;
  revision?: number;
  updated_at: string;
}

export function briefFromRow(row: BrandRow | null, fallbackName: string): BrandBrief {
  return {
    productName: row?.product_name?.trim() || fallbackName,
    productUrl: row?.product_url ?? '',
    description: row?.description ?? '',
    voice: row?.voice ?? '',
    audience: row?.audience ?? '',
    niche: row?.niche || 'general',
    imagePolicy: row?.image_policy ?? 'real_photos',
    imageKeywords: row?.image_keywords ?? [],
    plugMode: row?.plug_mode ?? 'caption',
    showsChildren: row?.shows_children === true,
    extraBanned: row?.extra_banned ?? [],
  };
}

// The pages read as the signed-in person. The agent route has no browser session, so after checking
// its token it passes the service client; every read here is still limited to that one business.
type Reader = Awaited<ReturnType<typeof userClient>> | ReturnType<typeof adminClient>;

export async function loadBrand(workspaceId: string, db?: Reader): Promise<BrandRow | null> {
  const { data } = await (db ?? await userClient()).from('slideshow_brands').select('*').eq('workspace_id', workspaceId).maybeSingle();
  return (data as BrandRow | null) ?? null;
}

export async function loadShows(workspaceId: string): Promise<ShowRow[]> {
  const { data } = await (await userClient()).from('slideshows').select('id, workspace_id, format_key, format_name, title, hook, caption, hashtags, aspect, status, post_id, updated_at')
    .eq('workspace_id', workspaceId).order('updated_at', { ascending: false }).limit(40);
  return (data ?? []) as ShowRow[];
}

export async function loadShow(workspaceId: string, id: string, db?: Reader): Promise<{ show: ShowRow; slides: SlideRow[] } | null> {
  const supabase = db ?? await userClient();
  const { data: show } = await supabase.from('slideshows').select('*').eq('workspace_id', workspaceId).eq('id', id).maybeSingle();
  if (!show) return null;
  const { data: slides } = await supabase.from('slideshow_slides').select('*').eq('slideshow_id', id).eq('workspace_id', workspaceId).order('position');
  return { show: show as ShowRow, slides: (slides ?? []) as SlideRow[] };
}

const STOCK_HOSTS = new Set(['images.unsplash.com', 'plus.unsplash.com', 'images.pexels.com']);

async function storeBytes(workspaceId: string, userId: string, orgId: string, bytes: Uint8Array, mime: string, alt: string, source: 'upload' | 'imported' | 'agent_generated', width: number, height: number): Promise<string> {
  const assetId = randomUUID();
  const key = originalKey(workspaceId, assetId, `slide.jpg`);
  await mediaStore().put(key, bytes, { contentType: mime });
  const { error } = await adminClient().from('media_assets').insert({
    id: assetId, workspace_id: workspaceId, r2_key: key, checksum_sha256: createHash('sha256').update(bytes).digest('hex'),
    mime, width, height, bytes: bytes.length, alt_text: alt.slice(0, 1000), source,
  });
  if (error) throw new Error('The picture did not save.');
  await adminClient().from('audit_log').insert({
    org_id: orgId, workspace_id: workspaceId, actor_kind: 'user', actor_id: userId,
    action: 'slideshow.media', subject_type: 'media_asset', subject_id: assetId, after: { bytes: bytes.length, mime },
  });
  return assetId;
}

async function downloadAllowed(url: string): Promise<Uint8Array | null> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'https:' || !STOCK_HOSTS.has(parsed.hostname)) return null;
  return (await safeImage(parsed.toString(), { maxBytes: 8_000_000, totalMs: 15_000 }))?.bytes ?? null;
}

export async function persistDraft(opts: {
  workspaceId: string; userId: string; orgId: string; draft: SlideshowDraft; aspect: Aspect;
}): Promise<string> {
  const id = randomUUID();
  const db = adminClient();
  const { error } = await db.from('slideshows').insert({
    id, workspace_id: opts.workspaceId, format_key: opts.draft.formatId, format_name: opts.draft.formatName,
    title: opts.draft.title, hook: opts.draft.hook, caption: opts.draft.caption, hashtags: opts.draft.hashtags,
    aspect: opts.aspect, status: 'draft', created_by: opts.userId,
  });
  if (error) throw new Error('The slideshow did not save.');
  const slides = [];
  for (let i = 0; i < opts.draft.slides.length; i++) {
    const s = opts.draft.slides[i]!;
    let media: string | null = null;
    let source = 'plate';
    let credit: string | null = null;
    if (s.image?.kind === 'remote') {
      const bytes = await downloadAllowed(s.image.url);
      if (bytes) {
        media = await storeBytes(opts.workspaceId, opts.userId, opts.orgId, bytes, 'image/jpeg', s.text, 'imported', opts.aspect === '9:16' ? 1080 : 1080, opts.aspect === '9:16' ? 1920 : 1350);
        source = s.image.source;
        credit = s.image.credit;
      }
    } else if (s.image?.kind === 'bytes') {
      media = await storeBytes(opts.workspaceId, opts.userId, opts.orgId, s.image.bytes, s.image.mime, s.text, 'agent_generated', 1024, opts.aspect === '9:16' ? 1536 : 1024);
      source = 'generated';
    }
    slides.push({
      slideshow_id: id, workspace_id: opts.workspaceId, position: i, role: s.role, body: s.text,
      text_style: s.style, text_color: s.color, align: s.align, y_percent: s.y, darken: s.darken,
      image_source: source, image_credit: credit, plate_from: s.plateFrom, plate_to: s.plateTo, media_asset_id: media,
    });
  }
  const saved = await db.from('slideshow_slides').insert(slides);
  if (saved.error) throw new Error('The slides did not save.');
  return id;
}

export async function writeForBrand(brand: BrandBrief, format: SlideshowFormat, angle: string, aspect: Aspect, providers = providersFromEnv()): Promise<SlideshowDraft> {
  const images = brand.imagePolicy === 'real_photos' ? null : providers.images;
  const stock = brand.imagePolicy === 'illustrated' ? null : providers.stock;
  return composeSlideshow({ brand, format, angle, aspect, text: providers.text, stock, images });
}

async function bytesOf(stream: Readable): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return new Uint8Array(Buffer.concat(chunks));
}

// The picture on a slide as a data URL. A slide with a picture whose file cannot be read throws, so
// a download or a scheduled post never goes out with a color plate in place of the chosen photo.
export async function slideImageHref(assetId: string | null, workspaceId: string): Promise<string | undefined> {
  if (!assetId || practiceMode()) return undefined;
  const { data } = await adminClient().from('media_assets').select('r2_key, mime').eq('id', assetId).eq('workspace_id', workspaceId).maybeSingle();
  if (!data?.r2_key) throw new Error('picture_missing');
  let bytes: Uint8Array;
  try {
    bytes = await bytesOf(await mediaStore().get(data.r2_key as string));
  } catch {
    throw new Error('picture_missing');
  }
  // The renderer quietly draws the color plate for an image it cannot decode, so check the file first.
  const info = imageInfo(bytes);
  const webp = bytes.length > 16 && Buffer.from(bytes.subarray(0, 4)).toString('latin1') === 'RIFF' && Buffer.from(bytes.subarray(8, 12)).toString('latin1') === 'WEBP'
    && bytes.length >= Buffer.from(bytes).readUInt32LE(4) + 8;
  if (!webp && (!info || info.width < 1 || info.height < 1 || !complete(bytes, info.mime))) throw new Error('picture_missing');
  return `data:${webp ? 'image/webp' : info!.mime};base64,${Buffer.from(bytes).toString('base64')}`;
}

// A whole file ends with its end marker: IEND for PNG, FFD9 for JPEG (some writers pad a few bytes after it).
function complete(b: Uint8Array, mime: 'image/png' | 'image/jpeg'): boolean {
  const tail = Buffer.from(b.subarray(Math.max(0, b.length - 32)));
  return mime === 'image/png' ? tail.includes(Buffer.from('IEND', 'latin1')) : tail.includes(Buffer.from([0xff, 0xd9]));
}

export async function renderShowZip(workspaceId: string, slides: SlideRow[], aspect: Aspect, title: string): Promise<Uint8Array> {
  const files = [];
  const credits: string[] = [];
  for (let i = 0; i < slides.length; i++) {
    const s = slides[i]!;
    const href = await slideImageHref(s.media_asset_id, workspaceId);
    const svg = slideSvg({
      text: s.body, style: s.text_style, color: s.text_color, align: s.align, y: s.y_percent, darken: s.darken,
      plateFrom: s.plate_from, plateTo: s.plate_to, ...(href ? { imageHref: href } : {}),
      ...(s.image_credit ? { credit: s.image_credit } : {}),
    }, aspect);
    const jpg = svgToJpeg(svg, aspect);
    files.push({ name: `slide-${String(i + 1).padStart(2, '0')}.jpg`, data: jpg });
    if (s.image_credit) credits.push(`Slide ${i + 1}: ${s.image_credit}`);
  }
  files.push({
    name: 'credits.txt',
    data: new TextEncoder().encode([title, '', credits.length ? credits.join('\n') : 'No outside photos. The color plates were drawn in Slideshow Studio.', ''].join('\n')),
  });
  return zipStore(files);
}

export async function renderShowAssets(opts: {
  workspaceId: string; userId: string; orgId: string; slides: SlideRow[]; aspect: Aspect;
}): Promise<string[]> {
  const ids: string[] = [];
  const height = opts.aspect === '9:16' ? 1920 : 1350;
  for (const s of opts.slides) {
    const href = await slideImageHref(s.media_asset_id, opts.workspaceId);
    const svg = slideSvg({
      text: s.body, style: s.text_style, color: s.text_color, align: s.align, y: s.y_percent, darken: s.darken,
      plateFrom: s.plate_from, plateTo: s.plate_to, ...(href ? { imageHref: href } : {}),
      ...(s.image_credit ? { credit: s.image_credit } : {}),
    }, opts.aspect);
    const jpg = svgToJpeg(svg, opts.aspect);
    ids.push(await storeBytes(opts.workspaceId, opts.userId, opts.orgId, jpg, 'image/jpeg', s.body || 'Slideshow slide', 'imported', 1080, height));
  }
  return ids;
}

async function signedAsset(assetId: string): Promise<string | null> {
  const { data } = await adminClient().from('media_assets').select('r2_key').eq('id', assetId).maybeSingle();
  const key = data?.r2_key as string | undefined;
  if (!key) return null;
  return (await signedMediaUrls([key])).get(key) ?? null;
}

/**
 * Points one slide at a new picture, or back at its color plate.
 * The brand rule is enforced here, not only in the editor.
 */
export async function replaceSlidePicture(opts: {
  workspaceId: string; userId: string; orgId: string; slideshowId: string; slideId: string;
  policy: ImagePolicy; source: PictureSource;
  bytes?: Uint8Array; mime?: string; width?: number; height?: number;
  credit?: string | null; existingAssetId?: string; remoteUrl?: string; revision: number;
}): Promise<{ imageUrl: string | null; credit: string | null; revision: number }> {
  if (!pictureAllowed(opts.policy, opts.source)) {
    throw new Error('That picture is not allowed for this brand.');
  }
  const db = adminClient();
  const { data: show } = await db.from('slideshows').select('id, post_id').eq('id', opts.slideshowId).eq('workspace_id', opts.workspaceId).maybeSingle();
  if (!show) throw new Error('That slideshow is not here.');
  if (show.post_id) throw new Error('This slideshow is already on the calendar.');
  const { data: slide } = await db.from('slideshow_slides').select('id, body').eq('id', opts.slideId).eq('slideshow_id', opts.slideshowId).eq('workspace_id', opts.workspaceId).maybeSingle();
  if (!slide) throw new Error('That slide is not here.');

  let assetId: string | null = null;
  let credit: string | null = null;
  if (opts.source !== 'plate') {
    if (opts.source === 'upload' && opts.existingAssetId) {
      const { data: asset } = await db.from('media_assets').select('id').eq('id', opts.existingAssetId).eq('workspace_id', opts.workspaceId).maybeSingle();
      if (!asset) throw new Error('That photo is not in this business.');
      assetId = opts.existingAssetId;
    } else if ((opts.source === 'unsplash' || opts.source === 'pexels') && opts.remoteUrl) {
      const bytes = await downloadAllowed(opts.remoteUrl);
      if (!bytes) throw new Error('That photo could not be saved. Search again.');
      assetId = await storeBytes(opts.workspaceId, opts.userId, opts.orgId, bytes, 'image/jpeg', String(slide.body || 'Slideshow slide'), 'imported', opts.width || 1080, opts.height || 1920);
      credit = opts.credit ?? null;
    } else if (opts.bytes && opts.mime) {
      const stored = opts.source === 'generated' ? 'agent_generated' : 'imported';
      assetId = await storeBytes(
        opts.workspaceId, opts.userId, opts.orgId, opts.bytes, opts.mime,
        String(slide.body || 'Slideshow slide'), stored, opts.width ?? 1080, opts.height ?? 1920,
      );
      credit = opts.credit ?? null;
    } else {
      throw new Error('No picture was sent.');
    }
  }

  const { data: revision, error } = await db.rpc('slideshow_set_picture', {
    p_actor: opts.userId, p_workspace_id: opts.workspaceId, p_slideshow_id: opts.slideshowId, p_slide_id: opts.slideId,
    p_asset_id: assetId, p_source: opts.source, p_credit: credit, p_revision: opts.revision,
  });
  if (error) {
    throw new Error(/slides_changed/.test(error.message) ? 'Someone changed this slideshow since you opened it. Reload, then pick the picture again.'
      : /already_scheduled/.test(error.message) ? 'This slideshow is already on the calendar.' : 'The picture did not save.');
  }
  const imageUrl = assetId ? await signedAsset(assetId) : null;
  return { imageUrl, credit, revision: Number(revision) };
}

export async function copySlideshow(opts: { workspaceId: string; userId: string; slideshowId: string }): Promise<string> {
  const db = adminClient();
  const loaded = await loadShow(opts.workspaceId, opts.slideshowId);
  if (!loaded) throw new Error('That slideshow is not here.');
  const id = randomUUID();
  const { error } = await db.from('slideshows').insert({
    id, workspace_id: opts.workspaceId, format_key: loaded.show.format_key, format_name: loaded.show.format_name,
    title: loaded.show.title, hook: loaded.show.hook, caption: loaded.show.caption, hashtags: loaded.show.hashtags ?? [],
    aspect: loaded.show.aspect, status: 'draft', created_by: opts.userId,
  });
  if (error) throw new Error('The copy did not save.');
  if (loaded.slides.length) {
    const rows = loaded.slides.map((s) => ({
      slideshow_id: id, workspace_id: opts.workspaceId, position: s.position, role: s.role, body: s.body,
      text_style: s.text_style, text_color: s.text_color, align: s.align, y_percent: s.y_percent, darken: s.darken,
      image_source: s.image_source, image_credit: s.image_credit, plate_from: s.plate_from, plate_to: s.plate_to,
      media_asset_id: s.media_asset_id,
    }));
    const saved = await db.from('slideshow_slides').insert(rows);
    if (saved.error) throw new Error('The slides did not copy.');
  }
  return id;
}

export async function formatFromOwner(caption: string, note: string, images: { mediaType: string; base64: string }[]): Promise<SlideshowFormat> {
  const id = `ref-${randomUUID()}`;
  const providers = providersFromEnv();
  if (providers.text && (images.length || caption.trim())) {
    try {
      const prompt = referenceVisionPrompt(caption, note);
      const raw = await providers.text.complete({ ...prompt, ...(images.length ? { images } : {}) });
      const start = raw.indexOf('{');
      const end = raw.lastIndexOf('}');
      if (start >= 0 && end > start) {
        const json = JSON.parse(raw.slice(start, end + 1)) as { name?: string; kind?: SlideshowFormat['kind']; summary?: string; slides?: { role?: string; guidance?: string }[] };
        const slides = (json.slides ?? []).filter((s) => s && typeof s.guidance === 'string').slice(0, 8);
        if (slides.length >= 3) {
          const kinds = new Set(['listicle', 'story', 'before_after', 'tips', 'first_person', 'ranking', 'how_to', 'myth', 'countdown']);
          return {
            id,
            name: (json.name || 'Reference').slice(0, 80),
            niche: 'general',
            kind: kinds.has(String(json.kind)) ? json.kind as SlideshowFormat['kind'] : 'story',
            summary: (json.summary || note || 'From a reference the owner added.').slice(0, 180),
            slides: slides.map((s) => ({
              role: (['hook', 'point', 'step', 'before', 'after', 'closer', 'plug'].includes(String(s.role)) ? s.role : 'point') as SlideshowFormat['slides'][number]['role'],
              guidance: String(s.guidance).slice(0, 240),
              line: '{detail}',
            })),
          };
        }
      }
    } catch { /* the caption still makes a format */ }
  }
  return formatFromReference({ caption, note, imageCount: images.length }, id);
}


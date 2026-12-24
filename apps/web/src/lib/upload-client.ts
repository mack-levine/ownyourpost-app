// Browser side of media upload: shrink a photo, then ask the server where to put it, PUT it there and confirm.
// Used by the media library and the composer.

type Plan =
  | { method: 'single'; url: string; ticket: string }
  | { method: 'multipart'; partSize: number; partCount: number; ticket: string };

export const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp,image/heic,image/heif,image/gif';
/** Photos, and videos Own Your Post keeps for posting by hand (MP4, MOV, WebM). */
export const MEDIA_ACCEPT = `${PHOTO_ACCEPT},video/mp4,video/quicktime,video/webm`;
/** Supabase's free plan takes files up to 50 MB. */
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

const PART_CONCURRENCY = 3;
const PART_RETRIES = 3;
const MAX_EDGE = 2048;       // long side in pixels; every platform we post to takes this
const JPEG_QUALITIES = [0.88, 0.8, 0.72, 0.64];
// Under 1 MB, so Bluesky and Threads take the photo when Own Your Post publishes it itself (migration 0015).
const MAX_BYTES = 950_000;

const COMPLETE_RETRIES = 3;

/** Posts JSON; a 502 (storage stumbled, nothing saved) is tried again up to `retries` more times, a second apart. */
export async function postJson<T>(url: string, body: unknown, retries = 0): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (res.status === 502 && attempt < retries) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    if (!res.ok) throw new Error((data as { error?: string }).error ?? 'Upload failed. Try again.');
    return data as T;
  }
}

async function putWithRetry(url: string, blob: Blob, headers: Record<string, string> = {}): Promise<Response> {
  let last: unknown;
  for (let i = 0; i < PART_RETRIES; i++) {
    try {
      const res = await fetch(url, { method: 'PUT', body: blob, headers });
      if (res.ok) return res;
      last = new Error(`storage answered ${res.status}`);
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 500 * 2 ** i));
  }
  throw last instanceof Error ? last : new Error('Upload failed.');
}

export interface ReadyFile { blob: Blob; name: string; type: string; width?: number; height?: number; durationMs?: number }

/** A video the browser can play, measured (size and length) and sent as it is. */
async function readyVideo(file: File): Promise<ReadyFile> {
  if (file.size > MAX_VIDEO_BYTES) {
    throw new Error(`${file.name} is ${Math.round(file.size / 1048576)} MB; videos can be up to 50 MB here. Export a smaller copy and try again.`);
  }
  const url = URL.createObjectURL(file);
  try {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    await new Promise<void>((resolve, reject) => {
      v.onloadedmetadata = () => resolve();
      v.onerror = () => reject(new Error(`${file.name} isn't a video this browser can play. MP4 works everywhere.`));
      v.src = url;
    });
    const durationMs = Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : undefined;
    return { blob: file, name: file.name, type: file.type, width: v.videoWidth || undefined, height: v.videoHeight || undefined, durationMs };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A photo is shrunk (shrinkPhoto); a video is measured and sent as it is. */
export async function prepareMedia(file: File): Promise<ReadyFile> {
  return file.type.startsWith('video/') ? readyVideo(file) : shrinkPhoto(file);
}

/**
 * Redraws a photo at up to 2048 px on the long side as a JPEG under 950 KB. That keeps it inside every
 * platform's size limit and the free storage plan, and drops the camera's hidden details, including the GPS location.
 * GIFs stay as they are (redrawing would stop the animation).
 */
export async function shrinkPhoto(file: File): Promise<ReadyFile> {
  if (file.type === 'image/gif') return { blob: file, name: file.name, type: file.type };
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    if (/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name)) {
      throw new Error(`${file.name}: this browser can't open iPhone HEIC photos. Use Safari, or save the photo as a JPEG first.`);
    }
    throw new Error(`${file.name} isn't a photo this browser can open.`);
  }
  let edge = Math.min(MAX_EDGE, Math.max(bitmap.width, bitmap.height));
  // Lower the quality first, then the size, until the photo is under MAX_BYTES.
  for (let round = 0; round < 6; round++) {
    const scale = edge / Math.max(bitmap.width, bitmap.height);
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser could not prepare the photo. Try another browser.');
    ctx.fillStyle = '#fff'; // JPEG has no transparency; see-through parts of a PNG turn white, not black
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    for (const q of JPEG_QUALITIES) {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', q));
      if (!blob) throw new Error('This browser could not prepare the photo. Try another browser.');
      if (blob.size <= MAX_BYTES) {
        bitmap.close();
        const stem = file.name.replace(/\.[^.]*$/, '') || 'photo';
        return { blob, name: `${stem}.jpg`, type: 'image/jpeg', width, height };
      }
    }
    edge = Math.round(edge * 0.8);
  }
  bitmap.close();
  throw new Error(`${file.name} could not be made small enough. Try a smaller photo.`);
}

/** Uploads one prepared file to the workspace's media library and returns its asset id. */
export async function uploadMedia(workspaceId: string, f: ReadyFile, onProgress?: (percent: number) => void): Promise<string> {
  const base = `/api/w/${workspaceId}/media/uploads`;
  const plan = await postJson<Plan>(base, { filename: f.name, mime: f.type, bytes: f.blob.size });
  let parts: { partNumber: number; etag: string }[] | undefined;
  if (plan.method === 'single') {
    // Without cache-control, storage marks the file "no-cache" and the browser asks about it on every view.
    await putWithRetry(plan.url, f.blob, { 'content-type': f.type, 'cache-control': 'max-age=3600' });
  } else {
    parts = [];
    const numbers = Array.from({ length: plan.partCount }, (_, i) => i + 1);
    for (let i = 0; i < numbers.length; i += 100) {
      const batch = numbers.slice(i, i + 100);
      const { urls } = await postJson<{ urls: Record<number, string> }>(`${base}/parts`, { ticket: plan.ticket, partNumbers: batch });
      for (let j = 0; j < batch.length; j += PART_CONCURRENCY) {
        const done = await Promise.all(batch.slice(j, j + PART_CONCURRENCY).map(async (n) => {
          const res = await putWithRetry(urls[n]!, f.blob.slice((n - 1) * plan.partSize, n * plan.partSize));
          // R2's bucket CORS rule must expose the ETag header for this to work.
          const etag = res.headers.get('etag');
          if (!etag) throw new Error('Storage did not confirm a part. Check the bucket CORS settings.');
          return { partNumber: n, etag };
        }));
        parts.push(...done);
        onProgress?.(Math.round((parts.length / plan.partCount) * 100));
      }
    }
  }
  // Completing reads the whole file back; if storage stumbles (502) the same ticket is tried again, so a hiccup doesn't
  // leave the uploaded file behind under a second upload.
  const body = { ticket: plan.ticket, parts, width: f.width, height: f.height, durationMs: f.durationMs };
  const done = await postJson<{ assetId: string }>(`${base}/complete`, body, COMPLETE_RETRIES);
  return done.assetId;
}

import 'server-only';
// "Export everything": every part of one business, as the export page downloads it piece by piece and zips it in
// the browser. Owners and admins only (the route checks). Nothing secret leaves: sign-ins, API keys, webhook
// secrets, model keys and push subscriptions are never read here, and each table lists the columns it gives.
import { PLATFORM_LABELS } from '@/lib/platforms';
import { csvCell, latestResults, RESULT_LABELS, RESULT_METRICS, type Snapshot } from '@/lib/results';
import { SENT_SELECT, sentRowOf, type Row as SentReadRow } from '@/lib/results-data';
import { MEDIA_BUCKET } from '@/lib/media-server';
import { adminClient } from '@/lib/supabase/admin';
import { TABLE_PARTS, type Scope, type TablePart } from '@/lib/export-parts';

export { TABLE_PARTS };

type Db = ReturnType<typeof adminClient>;
type Row = Record<string, unknown>;
type Answer = { data: Row[] | null; error: { message: string; code?: string } | null };
/** The few query-builder calls used here, without supabase-js's deep generic types (no schema types in this app). */
interface Q extends PromiseLike<Answer> { eq(c: string, v: unknown): Q; in(c: string, v: readonly unknown[]): Q; order(c: string): Q; range(a: number, b: number): Q }
const query = (db: Db, table: string, columns: string) => db.from(table).select(columns) as unknown as Q;
const ordered = (q: Q, order: string) => order.split(',').reduce((acc, c) => acc.order(c.trim()), q);
export const PAGE_ROWS = 1000;
const CHUNK = 150;

/** Every row's id under a scope, read once per request. */
async function idsOf(db: Db, workspaceId: string, scope: Scope): Promise<string[]> {
  const page = async (table: string, col: string, filter: (q: Q) => Q) => {
    const out: string[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await filter(query(db, table, col).order(col).range(from, from + 999));
      if (error) throw new Error(`${table}: ${error.message}`);
      out.push(...(data ?? []).map((r) => String(r[col])));
      if ((data ?? []).length < 1000) return out;
    }
  };
  if (scope === 'post') return page('posts', 'id', (q) => q.eq('workspace_id', workspaceId));
  if (scope === 'account') return page('social_accounts', 'id', (q) => q.eq('workspace_id', workspaceId));
  const posts = await page('posts', 'id', (q) => q.eq('workspace_id', workspaceId));
  const targets: string[] = [];
  for (let i = 0; i < posts.length; i += CHUNK) targets.push(...(await page('post_targets', 'id', (q) => q.in('post_id', posts.slice(i, i + CHUNK)))));
  if (scope === 'target') return targets;
  const links: string[] = [];
  for (let i = 0; i < targets.length; i += CHUNK) links.push(...(await page('links', 'id', (q) => q.in('target_id', targets.slice(i, i + CHUNK)))));
  return links;
}

const SCOPE_COLUMN: Record<Exclude<Scope, 'workspace' | 'key'>, string> = { post: 'post_id', target: 'target_id', account: 'account_id', link: 'link_id' };

/** Where the next page of a table starts: `<chunk of ids>:<row offset in it>`, or null when the table is done. */
export type Cursor = string | null;
const parseCursor = (c: string | null): [number, number] => {
  const m = /^(\d{1,7}):(\d{1,9})$/.exec(c ?? '');
  return m ? [Number(m[1]), Number(m[2])] : [0, 0];
};
/** Most reads one request makes while skipping chunks of ids that have no rows. */
const MAX_READS = 40;

/**
 * One page (at most 1,000 rows) of one table, and the cursor for the next page. Each request reads only its own page,
 * so a long table costs one read per page, not a reread of the whole table. A table this database doesn't have yet
 * (an optional feature) comes back empty, with a note.
 */
export async function tablePage(workspaceId: string, part: TablePart, cursor: string | null): Promise<{ rows: Row[]; next: Cursor; missing?: boolean }> {
  const db = adminClient();
  const read = async (apply: (q: Q) => Q, from: number, to: number): Promise<Answer> => apply(ordered(query(db, part.table, part.columns), part.order).range(from, to));
  const fail = (error: { message: string; code?: string }) =>
    missingTable(error) ? { rows: [], next: null, missing: true } : Promise.reject(new Error(`${part.table}: ${error.message}`));
  let [chunk, from] = parseCursor(cursor);
  if (part.scope === 'workspace' || part.scope === 'key') {
    const col = part.scope === 'key' ? 'id' : 'workspace_id';
    const { data, error } = await read((q) => q.eq(col, workspaceId), from, from + PAGE_ROWS - 1);
    if (error) return fail(error);
    const rows = data ?? [];
    return { rows, next: rows.length === PAGE_ROWS ? `0:${from + PAGE_ROWS}` : null };
  }
  // Rows hanging off ids (a post's destinations, a destination's numbers): read in chunks of ids, one page at a time.
  const ids = await idsOf(db, workspaceId, part.scope);
  const col = SCOPE_COLUMN[part.scope];
  for (let reads = 0; chunk * CHUNK < ids.length; reads++) {
    const { data, error } = await read((q) => q.in(col, ids.slice(chunk * CHUNK, (chunk + 1) * CHUNK)), from, from + PAGE_ROWS - 1);
    if (error) return fail(error);
    const rows = data ?? [];
    if (rows.length === PAGE_ROWS) return { rows, next: `${chunk}:${from + PAGE_ROWS}` };
    chunk += 1;
    from = 0;
    const next = chunk * CHUNK < ids.length ? `${chunk}:0` : null;
    // An empty chunk: try the next one in this request, up to a limit, instead of sending back an empty page.
    if (rows.length > 0 || !next || reads + 1 >= MAX_READS) return { rows, next };
  }
  return { rows: [], next: null };
}

const missingTable = (e: { message: string; code?: string }) => e.code === '42P01' || e.code === 'PGRST205' || /does not exist|Could not find the table/i.test(e.message);

/** Each photo and video with a one-hour download address, named media/<id>.<ext>. */
export async function mediaFiles(workspaceId: string): Promise<{ media: { path: string; url: string; bytes: number | null }[]; failed: string[] }> {
  const db = adminClient();
  const rows: { id: string; r2_key: string; mime: string; bytes: number | null }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('media_assets').select('id, r2_key, mime, bytes').eq('workspace_id', workspaceId).order('created_at').order('id').range(from, from + 999);
    if (error) throw new Error(`media_assets: ${error.message}`);
    rows.push(...((data ?? []) as typeof rows));
    if ((data ?? []).length < 1000) break;
  }
  const out: { path: string; url: string; bytes: number | null }[] = [];
  // A file whose link could not be made is named, so the export lists it as not included instead of dropping it.
  const failed: string[] = [];
  for (let i = 0; i < rows.length; i += 100) {
    const batch = rows.slice(i, i + 100);
    const { data, error } = await db.storage.from(MEDIA_BUCKET).createSignedUrls(batch.map((r) => r.r2_key), 3600);
    if (error) throw new Error(`storage: ${error.message}`);
    const byKey = new Map((data ?? []).filter((s) => s.path && s.signedUrl && !s.error).map((s) => [s.path!, s.signedUrl]));
    for (const r of batch) {
      const path = `media/${r.id}.${extensionOf(r.r2_key, r.mime)}`;
      const url = byKey.get(r.r2_key);
      if (url) out.push({ path, url, bytes: r.bytes });
      else failed.push(path);
    }
  }
  return { media: out, failed };
}

export function extensionOf(key: string, mime: string): string {
  const fromKey = /\.([a-z0-9]{2,5})$/i.exec(key)?.[1];
  if (fromKey) return fromKey.toLowerCase();
  return ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/quicktime': 'mov' } as Record<string, string>)[mime] ?? 'bin';
}

/** Destinations per spreadsheet page: each page is one request, with its own numbers. */
export const CSV_PAGE = 500;
/** Saved numbers read per 100 destinations at most (newest first, as on the Results page). */
const SNAPSHOT_LIMIT = 20_000;

/**
 * One page of the posts spreadsheet: every post that went out, one row per account, newest first, with its latest
 * numbers (the same columns as the Results spreadsheet). The first page carries the header. `next` is the offset of
 * the next page, or null at the end. A failed read throws: it must never look like an empty business.
 */
export async function sentCsvPage(workspaceId: string, tz: string, from: number): Promise<{ csv: string; next: number | null }> {
  const db = adminClient();
  const { data, error } = await (db.from('post_targets').select(SENT_SELECT)
    .eq('status', 'published').eq('posts.workspace_id', workspaceId)
    .order('published_at', { ascending: false }).order('id', { ascending: false })
    .range(from, from + CSV_PAGE - 1) as unknown as PromiseLike<{ data: SentReadRow[] | null; error: { message: string } | null }>);
  if (error) throw new Error(`post_targets: ${error.message}`);
  const read = data ?? [];
  const sent = read.map((r) => sentRowOf(r, workspaceId)).filter((r) => r !== null);
  // Only the newest saved value of each measure is kept as pages come in, so memory stays small.
  const kept: Snapshot[] = [];
  for (let i = 0; i < sent.length; i += 100) {
    const ids = sent.slice(i, i + 100).map((s) => s.id);
    const newest = new Map<string, string>();
    for (let at = 0; at < SNAPSHOT_LIMIT; at += 1000) {
      const { data: rows, error: e } = await (db.from('metrics_snapshots').select('target_id, metric, value, captured_at, source_field')
        .in('target_id', ids).order('captured_at', { ascending: false }).order('id', { ascending: false })
        .range(at, at + 999) as unknown as PromiseLike<{ data: Snapshot[] | null; error: { message: string } | null }>);
      if (e) throw new Error(`metrics_snapshots: ${e.message}`);
      for (const r of rows ?? []) {
        const key = `${r.target_id}|${r.metric}`;
        const seen = newest.get(key);
        if (seen !== undefined && seen !== r.captured_at) continue;
        kept.push(r);
        if (seen === undefined && r.value !== null && Number.isFinite(Number(r.value))) newest.set(key, r.captured_at);
      }
      if ((rows ?? []).length < 1000) break;
    }
  }
  const results = latestResults(kept);
  const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(iso)).replace(',', '') : '');
  const head = ['Posted', 'Scheduled for', 'Platform', 'Account', 'Posted by', 'Label', 'Caption', 'Link', ...RESULT_METRICS.map((m) => RESULT_LABELS[m]), 'Numbers from', 'Post id'];
  const rows = sent.map((s) => {
    const r = results.get(s.id);
    return [
      when(s.published_at), when(s.scheduled_at), PLATFORM_LABELS[s.platform as keyof typeof PLATFORM_LABELS] ?? s.platform, s.handle,
      s.hand ? 'by hand' : 'Own Your Post', s.campaign, s.caption, s.permalink, ...RESULT_METRICS.map((m) => r?.values[m]), r?.source, s.postId,
    ];
  });
  const lines = (from === 0 ? [head, ...rows] : rows).map((row) => row.map(csvCell).join(',') + '\r\n').join('');
  return { csv: (from === 0 ? String.fromCharCode(0xfeff) : '') + lines, next: read.length === CSV_PAGE ? from + CSV_PAGE : null };
}

export function readme(business: string, at: string, missing: string[]): string {
  return [
    `Own Your Post export: ${business}`,
    `Made ${at}.`,
    '',
    'Everything Own Your Post keeps for this business, in plain files you can open anywhere.',
    'JSON files open in any text editor or code; the .csv opens in Excel, Numbers or Google Sheets.',
    'Ids tie the files together: a destination’s post_id is a post’s id, an account_id is an account’s id, and so on.',
    '',
    'results/posts_sent.csv: every post that went out, one row per account, with its latest numbers.',
    ...TABLE_PARTS.map((p) => `${p.file}: ${p.note}${missing.includes(p.file) ? ' (Not used in this business yet.)' : ''}`),
    '',
    'Not included, on purpose: sign-ins and tokens for your accounts, API keys, webhook secrets, AI model keys,',
    'and other members’ email addresses. You can reconnect your accounts anywhere with your own logins.',
    '',
  ].join('\r\n');
}

#!/usr/bin/env node
// Own Your Post from a terminal: a thin layer over the public API (docs/api.md). No dependencies.
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const HELP = `Own Your Post from the command line.

  ownyourpost accounts                          List this business's accounts.
  ownyourpost posts [--from TIME] [--to TIME]   List posts (default: 7 days back to 30 ahead).
  ownyourpost post ID                           Show one post.
  ownyourpost draft "CAPTION" --account ID [--account ID ...] [--photo MEDIA_ID ...] [--at TIME]
                                                Save a draft. With --at it waits for a person to approve it.
  ownyourpost upload FILE.jpg|png --alt "TEXT"  Add a photo; prints the media id for --photo.
  ownyourpost cancel ID                         Cancel what is still waiting on a post.

  --json   Print the API's answer as JSON.

TIME is ISO 8601 with a zone, like 2027-01-15T09:00:00-05:00.
Set OWNYOURPOST_KEY to a key from Own Your Post (Settings, API and webhooks).
Running your own copy? Set OWNYOURPOST_URL to its address.
Nothing is published without a person approving it in Own Your Post.`;

const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

class CliError extends Error {
  constructor(message, body) { super(message); this.body = body; }
}

/** The API's address. The key is never sent over plain http except to this computer. */
export function baseUrl(env) {
  const raw = (env.OWNYOURPOST_URL || 'https://ownyourpost.io').replace(/\/+$/, '');
  let url;
  try { url = new URL(raw); } catch { throw new CliError(`OWNYOURPOST_URL is not an address: ${raw}`); }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL.has(url.hostname))) {
    throw new CliError('OWNYOURPOST_URL must start with https:// (http:// only for localhost).');
  }
  return `${url.origin}/api/v1`;
}

async function call(ctx, method, path, body, contentType = 'application/json') {
  const res = await ctx.fetch(`${ctx.base}${path}`, {
    method,
    headers: { authorization: `Bearer ${ctx.key}`, ...(body !== undefined ? { 'content-type': contentType } : {}) },
    body: body === undefined ? undefined : contentType === 'application/json' ? JSON.stringify(body) : body,
  });
  // Take the key out before anything is cut short or printed, in case a server echoes it.
  const text = (await res.text()).split(ctx.key).join('[key]');
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (res.ok && (!data || typeof data !== 'object')) {
    throw new CliError(`${ctx.base} did not answer like the Own Your Post API (HTTP ${res.status}). Check OWNYOURPOST_URL.`);
  }
  data ??= {};
  if (!res.ok) {
    const e = data.error ?? {};
    const lines = [`${e.code ?? `http_${res.status}`}: ${e.message ?? (text.slice(0, 200) || res.statusText)}`];
    for (const p of e.problems ?? []) lines.push(`  - ${p}`);
    if (res.status === 429 && res.headers.get('retry-after')) lines.push(`  Try again in ${res.headers.get('retry-after')} seconds.`);
    throw new CliError(lines.join('\n'), data.error ? data : undefined);
  }
  return data;
}

// After a write the API may answer with the id alone when its follow-up read failed.
const showPost = (p) => (!p.status ? `${p.id}  (open it in Own Your Post for details)` : [
  `${p.id}  ${p.status}${p.scheduledAt ? `  ${p.scheduledAt}` : ''}`,
  `  ${(p.caption ?? '').replace(/\s+/g, ' ').slice(0, 100)}`,
  ...(p.accounts ?? []).map((a) => `  ${a.platform} ${a.handle ?? ''}: ${a.status}${a.link ? `  ${a.link}` : ''}${a.problem ? `  (${a.problem})` : ''}`),
].join('\n'));

// Options each command takes; anything else is refused so a write never runs with a flag it ignored.
const OPTIONS = { accounts: [], posts: ['from', 'to'], post: [], draft: ['account', 'photo', 'at'], upload: ['alt'], cancel: [] };
const TAKES_ARG = new Set(['post', 'draft', 'upload', 'cancel']);

/** Runs one command. Returns the exit code; writes through out and err so tests can read them. */
export async function run(argv, { env = process.env, fetch = globalThis.fetch, read = readFile, out: rawOut, err: rawErr }) {
  // Never print the key, even if a server echoes it back.
  const hide = (s) => (env.OWNYOURPOST_KEY ? String(s).split(env.OWNYOURPOST_KEY).join('[key]') : String(s));
  const out = (s) => rawOut(hide(s));
  const err = (s) => rawErr(hide(s));
  let parsed;
  try {
    parsed = parseArgs({
      args: argv, allowPositionals: true,
      options: {
        json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
        from: { type: 'string' }, to: { type: 'string' }, at: { type: 'string' }, alt: { type: 'string' },
        account: { type: 'string', multiple: true }, photo: { type: 'string', multiple: true },
      },
    });
  } catch (e) { err(e.message); err('Run ownyourpost --help.'); return 2; }
  const { values: o, positionals: [cmd, arg, ...extra] } = parsed;
  if (o.help || !cmd || cmd === 'help') { out(HELP); return cmd || o.help ? 0 : 2; }

  try {
    if (!OPTIONS[cmd]) throw new CliError(`Unknown command: ${cmd}. Run ownyourpost --help.`);
    const stray = Object.keys(o).filter((k) => k !== 'json' && !OPTIONS[cmd].includes(k));
    if (stray.length) throw new CliError(`${cmd} does not take --${stray.join(', --')}. Run ownyourpost --help.`);
    if (extra.length || (arg && !TAKES_ARG.has(cmd))) {
      throw new CliError(`Unexpected: ${(TAKES_ARG.has(cmd) ? extra : [arg, ...extra]).join(' ')}. Put the caption in quotes; for one post use ownyourpost post ID.`);
    }
    if (!env.OWNYOURPOST_KEY) throw new CliError('Set OWNYOURPOST_KEY to a key from Own Your Post (Settings, API and webhooks).');
    const ctx = { base: baseUrl(env), key: env.OWNYOURPOST_KEY, fetch };
    const need = (what) => { if (!arg) throw new CliError(`Missing ${what}. Run ownyourpost --help.`); return arg; };
    let data;
    let text;
    switch (cmd) {
      case 'accounts': {
        data = await call(ctx, 'GET', '/accounts');
        text = data.accounts.length
          ? data.accounts.map((a) => `${a.id}  ${a.platform}  ${a.handle ?? a.name ?? ''}  ${a.postedBy === 'by_hand' ? 'reminder (you post it)' : 'posts automatically'}${a.needsReconnect ? '  NEEDS RECONNECT' : ''}`).join('\n')
          : 'No accounts connected yet.';
        break;
      }
      case 'posts': {
        const q = new URLSearchParams();
        if (o.from) q.set('from', o.from);
        if (o.to) q.set('to', o.to);
        data = await call(ctx, 'GET', `/posts${q.size ? `?${q}` : ''}`);
        text = data.posts.length ? data.posts.map(showPost).join('\n\n') : 'No posts in that window.';
        if (data.truncated) text += '\n\nMore posts were left out. Narrow --from and --to.';
        break;
      }
      case 'post':
        data = await call(ctx, 'GET', `/posts/${encodeURIComponent(need('the post id'))}`);
        text = showPost(data.post);
        break;
      case 'draft': {
        if (!o.account?.length) throw new CliError('Add at least one --account ID (see ownyourpost accounts).');
        data = await call(ctx, 'POST', '/posts', {
          caption: need('the caption'), scheduledAt: o.at ?? null,
          accounts: o.account.map((id) => ({ id })), media: o.photo ?? [],
        });
        text = `${showPost(data.post)}\n\n${o.at ? 'Saved. It waits for a person to approve it in Own Your Post.' : 'Draft saved. Open it in Own Your Post to check it and give it a time.'}`;
        break;
      }
      case 'upload': {
        const file = need('the photo file');
        const type = TYPES[extname(file).toLowerCase()];
        if (!type) throw new CliError('Only .jpg, .jpeg and .png photos can be uploaded.');
        if (!o.alt) throw new CliError('Add --alt "what the photo shows" so people who cannot see it know.');
        const bytes = await read(file).catch(() => { throw new CliError(`Cannot read ${file}.`); });
        data = await call(ctx, 'POST', `/media?${new URLSearchParams({ alt: o.alt })}`, bytes, type);
        text = `Photo added: ${data.media.id}\nUse it with: --photo ${data.media.id}`;
        break;
      }
      case 'cancel':
        data = await call(ctx, 'POST', `/posts/${encodeURIComponent(need('the post id'))}/cancel`);
        text = `Cancelled what was waiting.\n\n${showPost(data.post)}`;
        break;
      default:
        throw new CliError(`Unknown command: ${cmd}. Run ownyourpost --help.`);
    }
    out(o.json ? JSON.stringify(data, null, 2) : text);
    return 0;
  } catch (e) {
    if (!(e instanceof CliError)) throw e;
    err(o.json && e.body ? JSON.stringify(e.body, null, 2) : e.message);
    return 1;
  }
}

// npm links the command to this file, so compare real paths, not the link's.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run(process.argv.slice(2), { out: (s) => process.stdout.write(`${s}\n`), err: (s) => process.stderr.write(`${s}\n`) })
    .then((code) => { process.exitCode = code; })
    .catch((e) => {
      const msg = process.env.OWNYOURPOST_KEY ? String(e.message).split(process.env.OWNYOURPOST_KEY).join('[key]') : e.message;
      process.stderr.write(`Could not reach Own Your Post: ${msg}\n`);
      process.exitCode = 1;
    });
}

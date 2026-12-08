// Plain helpers for the Own Your Post Chrome extension. Nothing here touches chrome.* or the page, so the
// tests run it directly (lib.test.ts). The extension talks only to Own Your Post's own API (docs/api.md).

export const KEY_PATTERN = /^sst_[A-Za-z0-9_-]{43}$/;
export const DEFAULT_BASE = 'https://ownyourpost.io';
export const MAX_CAPTION = 10_000;
export const MAX_IDEAS = 500;
export const MAX_ACCOUNTS = 20;

const PLATFORM_NAMES = {
  instagram: 'Instagram', facebook_page: 'Facebook', threads: 'Threads', tiktok: 'TikTok', youtube: 'YouTube',
  pinterest: 'Pinterest', linkedin: 'LinkedIn', x: 'X', bluesky: 'Bluesky', google_business: 'Google',
  mastodon: 'Mastodon', telegram: 'Telegram', discord: 'Discord', slack: 'Slack',
};

export const cleanKey = (raw) => String(raw ?? '').trim();
export const isKey = (raw) => KEY_PATTERN.test(cleanKey(raw));

/** The site address a person typed, as an origin. Null unless it is https (http is allowed for localhost only). */
export function normalizeBase(raw) {
  const text = String(raw ?? '').trim() || DEFAULT_BASE;
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.username || url.password) return null;
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
  return url.origin;
}

/** The Chrome match pattern that lets the extension call this site. Match patterns leave the port out. */
export function hostPattern(origin) {
  const url = new URL(origin);
  return `${url.protocol}//${url.hostname}/*`;
}

export function platformName(platform) {
  return PLATFORM_NAMES[platform] ?? String(platform ?? '');
}

export function accountLabel(account) {
  const who = String(account?.handle || account?.name || '');
  const name = platformName(account?.platform);
  // Discord, Slack and Telegram accounts are channels, not @ names.
  const bare = ['discord', 'slack', 'telegram'].includes(account?.platform) || who.startsWith('@');
  return who ? `${name} ${bare ? who : `@${who}`}` : name;
}

/** What to tell the person when a call fails. Own Your Post's own message comes first when it sent one. */
export function errorMessage(status, body) {
  const e = body && typeof body === 'object' ? body.error : null;
  if (e && typeof e.message === 'string' && e.message) {
    const more = Array.isArray(e.problems) ? e.problems.filter((p) => typeof p === 'string' && p !== e.message) : [];
    return [e.message, ...more].join(' ');
  }
  if (status === 0) return 'Own Your Post could not be reached. Check the internet connection and the site address.';
  return `Own Your Post answered with an error (${status}). Nothing was saved. Try again.`;
}

/** The body for POST /api/v1/posts: always a draft (no time), so nothing goes out from the extension. */
export function draftBody(caption, accountIds) {
  return { caption: String(caption ?? '').trim(), scheduledAt: null, accounts: accountIds.map((id) => ({ id })) };
}

/** Why a draft can't be saved yet, or null when it can. */
export function draftProblem(caption, accountIds) {
  const text = String(caption ?? '').trim();
  if (!text) return 'Write something first.';
  if (text.length > MAX_CAPTION) return `That is over ${MAX_CAPTION.toLocaleString('en-US')} characters.`;
  if (!accountIds.length) return 'Pick at least one account.';
  if (accountIds.length > MAX_ACCOUNTS) return `A post goes to at most ${MAX_ACCOUNTS} accounts.`;
  return null;
}

/** An http or https link, or null. */
export function safeLink(raw) {
  try {
    const url = new URL(String(raw ?? ''));
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** A saved idea: the words the person selected and where they were. Null when there is nothing to keep. */
export function makeIdea({ text, url, title, now = new Date(), id = crypto.randomUUID() }) {
  const words = String(text ?? '').trim().slice(0, MAX_CAPTION);
  const link = safeLink(url);
  if (!words && !link) return null;
  return { id, text: words, url: link, title: String(title ?? '').trim().slice(0, 300), savedAt: now.toISOString() };
}

/** Newest first, at most MAX_IDEAS, the same words from the same page kept once. */
export function addIdea(list, idea) {
  const same = (i) => i.id === idea.id || (i.text === idea.text && i.url === idea.url);
  return [idea, ...list.filter((i) => !same(i))].slice(0, MAX_IDEAS);
}

/** The date in the person's own time zone, as YYYY-MM-DD. */
export function localDay(when) {
  const d = new Date(when);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function ideasToMarkdown(ideas, now = new Date()) {
  const lines = ['# Saved ideas', '', `Downloaded from Own Your Post on ${localDay(now)}.`, ''];
  for (const idea of ideas) {
    lines.push(`## ${localDay(idea.savedAt)}${idea.title ? `: ${idea.title.replace(/\s+/g, ' ')}` : ''}`, '');
    if (idea.text) lines.push(...idea.text.split(/\r?\n/).map((l) => `> ${l}`), '');
    if (idea.url) lines.push(`Link: ${idea.url}`, '');
  }
  return lines.join('\n');
}

/** Puts selected words into the composer: replaces an empty one, or adds them below what is there. */
export function mergeIntoCaption(current, text) {
  const add = String(text ?? '').trim();
  const now = String(current ?? '');
  if (!add) return now;
  return now.trim() ? `${now.replace(/\s+$/, '')}\n\n${add}` : add;
}

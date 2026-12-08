// The side panel: write a draft and save it to Own Your Post, keep selected lines as ideas, and connect a
// business with its API key. It calls only Own Your Post's public API (docs/api.md) and saves drafts only,
// so nothing goes out from here: a person gives the draft a time in Own Your Post.
import {
  DEFAULT_BASE, MAX_CAPTION, accountLabel, addIdea, cleanKey, draftBody, draftProblem, errorMessage, hostPattern,
  ideasToMarkdown, isKey, localDay, makeIdea, mergeIntoCaption, normalizeBase, safeLink,
} from './lib.js';

const app = document.getElementById('app');
const local = chrome.storage.local;
const HANDOFF_MAX_AGE_MS = 120_000;
const BUILT_IN_SITES = [DEFAULT_BASE, 'https://www.ownyourpost.io'];

const state = {
  tab: 'post',
  connections: [], // { id, name, base, key }
  activeId: null,
  ideas: [],
  caption: '',
  picked: {}, // connection id -> account ids
  accounts: null, // the active business's accounts; null while loading
  accountsError: '',
  note: null, // { kind: 'ok' | 'bad', text, link? }
  busy: false,
};

// ---------- Small DOM helper (text only, never HTML strings) ----------

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'for') el.htmlFor = v;
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'href') el[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

const active = () => state.connections.find((c) => c.id === state.activeId) ?? null;
const persist = (patch) => local.set(patch).catch((error) => console.error(error));
const say = (kind, text, link) => { state.note = { kind, text, ...(link ? { link } : {}) }; };

// ---------- Own Your Post API ----------

const UNREADABLE = 'Own Your Post sent an answer this panel could not read. Check the site address.';
const UNREADABLE_SAVE = 'Own Your Post answered, but this panel could not read the answer. Look in Own Your Post before you save again, in case the draft was made.';
const hasAccounts = (b) => Array.isArray(b?.accounts);
const hasPost = (b) => typeof b?.post?.id === 'string';

/** Calls the API. A 2xx counts only when the body has what `looksRight` expects, so a stray HTML page is not a success. */
async function api(conn, path, init, looksRight) {
  let res;
  try {
    res = await fetch(`${conn.base}/api/v1${path}`, {
      ...init,
      headers: { authorization: `Bearer ${conn.key}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      credentials: 'omit',
      cache: 'no-store',
    });
  } catch {
    return { ok: false, message: errorMessage(0, null) };
  }
  let body;
  try { body = await res.json(); } catch { body = null; }
  if (!res.ok) return { ok: false, message: errorMessage(res.status, body) };
  return looksRight(body) ? { ok: true, body } : { ok: false, message: init.method === 'POST' ? UNREADABLE_SAVE : UNREADABLE };
}

async function loadAccounts() {
  const conn = active();
  state.accounts = null;
  state.accountsError = '';
  if (!conn) return render();
  render();
  const res = await api(conn, '/accounts', {}, hasAccounts);
  if (active()?.id !== conn.id) return; // the person switched business meanwhile
  if (res.ok) {
    state.accounts = res.body.accounts.filter((a) => a && typeof a.id === 'string');
    const ids = new Set(state.accounts.map((a) => a.id));
    state.picked[conn.id] = (state.picked[conn.id] ?? []).filter((id) => ids.has(id));
  } else {
    state.accounts = [];
    state.accountsError = res.message;
  }
  render();
}

async function saveDraft() {
  const conn = active();
  if (!conn || state.busy) return;
  const ids = state.picked[conn.id] ?? [];
  const problem = draftProblem(state.caption, ids);
  if (problem) { say('bad', problem); return render(); }
  state.busy = true; // the composer is read-only until the answer comes back
  state.note = null;
  render();
  const sent = state.caption;
  const res = await api(conn, '/posts', { method: 'POST', body: JSON.stringify(draftBody(sent, ids)) }, hasPost);
  state.busy = false;
  if (res.ok) {
    // Words added meanwhile (from the right-click menu) were not in the draft, so they stay.
    if (state.caption === sent) {
      state.caption = '';
      // The saved composer text is shared by every window's panel; clear it only if nobody changed it since.
      await changeStored('caption', (v) => (typeof v === 'string' ? v : ''), (v) => (v === sent ? '' : v)).catch(() => undefined);
    }
    say('ok', `Saved as a draft for ${conn.name}. Nothing goes out until you schedule it in Own Your Post.`, conn.base);
  } else {
    say('bad', res.message);
  }
  render();
}

async function connect(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const name = form.elements.namedItem('name').value.trim().slice(0, 80) || 'My business';
  const key = cleanKey(form.elements.namedItem('key').value);
  const base = normalizeBase(form.elements.namedItem('base').value);
  if (!isKey(key)) { say('bad', 'That does not look like an Own Your Post key. Keys start with sst_ and are 47 characters long.'); return render(); }
  if (!base) { say('bad', 'The site address must start with https://.'); return render(); }
  if (state.connections.some((c) => c.key === key && c.base === base)) { say('bad', 'That key is already connected.'); return render(); }
  // Chrome asks the person before the extension may reach any site other than ownyourpost.io. The request must
  // come straight from the click, so it runs before anything else is awaited.
  if (!BUILT_IN_SITES.includes(base)) {
    let granted;
    try { granted = await chrome.permissions.request({ origins: [hostPattern(base)] }); } catch { granted = false; }
    if (!granted) { say('bad', 'Chrome needs your OK to reach that site. Nothing was saved.'); return render(); }
  }
  state.busy = true;
  render();
  const conn = { id: crypto.randomUUID(), name, base, key };
  const res = await api(conn, '/accounts', {}, hasAccounts);
  state.busy = false;
  if (!res.ok) { say('bad', res.message); return render(); }
  try {
    state.connections = await changeStored('connections', validConnections, (list) => [...list, conn]);
  } catch {
    say('bad', 'Chrome could not save the connection. Try again.');
    return render();
  }
  state.activeId = conn.id;
  persist({ activeId: conn.id });
  const count = res.body.accounts.length;
  say('ok', `Connected ${name}, with ${count} ${count === 1 ? 'account' : 'accounts'}.`);
  state.tab = 'post';
  loadAccounts();
}

async function removeConnection(conn) {
  const sure = window.confirm(`Take ${conn.name} out of this browser? To connect it again you will need a new key from Own Your Post.`);
  if (!sure) return;
  try {
    state.connections = await changeStored('connections', validConnections, (list) => list.filter((c) => c.id !== conn.id));
  } catch {
    say('bad', 'Chrome could not save that change. Try again.');
    return render();
  }
  delete state.picked[conn.id];
  if (state.activeId === conn.id) state.activeId = state.connections[0]?.id ?? null;
  persist({ activeId: state.activeId, picked: state.picked });
  say('ok', `${conn.name} is no longer connected in this browser. Its key still works until you revoke it in Own Your Post.`);
  loadAccounts();
}

// ---------- Shared storage ----------

const validIdeas = (list) => (Array.isArray(list) ? list.filter((i) => i && typeof i.id === 'string' && typeof i.savedAt === 'string') : []);
const validConnections = (list) => (Array.isArray(list) ? list.filter((c) => c && typeof c.id === 'string' && isKey(c.key) && normalizeBase(c.base)) : []);

// Every window can have its own panel open. A change reads what is stored now, not this panel's copy, so one
// panel can't undo another's; and this panel's changes run one at a time.
let storageQueue = Promise.resolve();
function changeStored(key, validate, change) {
  const run = storageQueue.then(async () => {
    const { [key]: now } = await local.get(key);
    const next = change(validate(now));
    await local.set({ [key]: next });
    return next;
  });
  storageQueue = run.catch(() => undefined);
  return run;
}

// ---------- Ideas ----------

async function changeIdeas(change) {
  try {
    state.ideas = await changeStored('ideas', validIdeas, change);
    return true;
  } catch (error) {
    console.error(error);
    say('bad', 'Chrome could not save your ideas. It may be out of space: remove a few ideas and try again.');
    return false;
  }
}

async function removeIdea(id) {
  await changeIdeas((list) => list.filter((i) => i.id !== id));
  render();
}

function downloadIdeas() {
  const blob = new Blob([ideasToMarkdown(state.ideas)], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: `own-your-post-ideas-${new Date().toISOString().slice(0, 10)}.md` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function useInDraft(text) {
  state.caption = mergeIntoCaption(state.caption, text);
  persist({ caption: state.caption });
  state.tab = 'post';
  say('ok', 'Added to your draft. Make it your own before you save it.');
  render();
}

// ---------- What the right-click menu hands over ----------

// Each window has its own slot (background.js), so a panel open in another window never takes this one's words.
let handoffKey = 'handoff:none';

async function takeHandoff() {
  const { [handoffKey]: handoff } = await chrome.storage.session.get(handoffKey);
  if (!handoff) return;
  await chrome.storage.session.remove(handoffKey);
  if (typeof handoff.at !== 'number' || Date.now() - handoff.at > HANDOFF_MAX_AGE_MS) return;
  if (handoff.kind === 'start') {
    if (!String(handoff.text ?? '').trim()) return;
    state.caption = mergeIntoCaption(state.caption, handoff.text);
    persist({ caption: state.caption });
    state.tab = 'post';
    say('ok', 'Added the words you selected. Check them, then save the draft.');
  } else {
    const idea = makeIdea({ text: handoff.text, url: handoff.url, title: handoff.title });
    if (!idea) return;
    state.tab = 'ideas';
    if (await changeIdeas((list) => addIdea(list, idea))) {
      say('ok', idea.text.length === MAX_CAPTION ? `Saved to your ideas. Only the first ${MAX_CAPTION.toLocaleString('en-US')} characters were kept.` : 'Saved to your ideas.');
    }
  }
  render();
}

// ---------- Views ----------

function tabButton(id, label) {
  return h('button', { type: 'button', class: 'tab', 'aria-pressed': String(state.tab === id), onclick: () => { state.tab = id; state.note = null; render(); } }, label);
}

function noteView() {
  if (!state.note) return null;
  const { kind, text, link } = state.note;
  return h('p', { class: `notice ${kind}`, role: kind === 'bad' ? 'alert' : 'status' },
    text, link ? [' ', h('a', { href: link, target: '_blank', rel: 'noopener noreferrer' }, 'Open Own Your Post')] : null);
}

function accountsView(conn) {
  if (state.accounts === null) return h('p', { class: 'muted' }, 'Loading accounts…');
  if (state.accountsError) {
    return h('div', { class: 'stack' }, h('p', { class: 'notice bad', role: 'alert' }, state.accountsError),
      h('button', { type: 'button', class: 'quiet', onclick: loadAccounts }, 'Try again'));
  }
  if (!state.accounts.length) return h('p', { class: 'muted' }, 'This business has no accounts yet. Add them in Own Your Post.');
  const picked = new Set(state.picked[conn.id] ?? []);
  return h('div', { class: 'checks' }, state.accounts.map((a) => {
    const extra = a.needsReconnect ? 'needs reconnecting' : a.postedBy === 'by_hand' ? 'you post this one yourself' : '';
    return h('label', { class: 'check' },
      h('input', {
        type: 'checkbox', checked: picked.has(a.id),
        onchange: (e) => {
          const now = new Set(state.picked[conn.id] ?? []);
          if (e.target.checked) now.add(a.id); else now.delete(a.id);
          state.picked[conn.id] = [...now];
          persist({ picked: state.picked });
        },
      }),
      h('span', {}, accountLabel(a), extra ? h('small', { class: 'muted' }, ` (${extra})`) : null));
  }));
}

function postView() {
  const conn = active();
  if (!conn) {
    return h('section', { class: 'stack' },
      h('p', {}, 'Connect a business to save drafts to Own Your Post.'),
      h('button', { type: 'button', onclick: () => { state.tab = 'settings'; render(); } }, 'Connect a business'));
  }
  const count = h('p', { class: 'muted count', 'aria-live': 'polite' }, countText(state.caption));
  return h('section', { class: 'stack' },
    state.connections.length > 1
      ? h('label', { class: 'field' }, 'Business',
        h('select', {
          onchange: (e) => { state.activeId = e.target.value; persist({ activeId: state.activeId }); state.note = null; loadAccounts(); },
        }, state.connections.map((c) => h('option', { value: c.id, ...(c.id === state.activeId ? { selected: true } : {}) }, c.name))))
      : h('p', { class: 'muted' }, `Drafts go to ${conn.name}.`),
    h('label', { class: 'field' }, 'Post',
      h('textarea', {
        rows: 8, value: state.caption, spellcheck: 'true', readonly: state.busy,
        oninput: (e) => { state.caption = e.target.value; count.textContent = countText(state.caption); persist({ caption: state.caption }); },
      })),
    count,
    h('fieldset', {}, h('legend', {}, 'Accounts'), accountsView(conn)),
    h('button', { type: 'button', disabled: state.busy, onclick: saveDraft }, state.busy ? 'Saving…' : 'Save as a draft'),
    h('p', { class: 'muted' }, 'A draft has no time, so nothing goes out until you schedule it in Own Your Post.'));
}

// Counted the way the API counts its 10,000 limit (string length). Each platform's own limit is checked by
// Own Your Post when the draft is saved, and its message is shown here.
function countText(text) {
  const n = String(text ?? '').length;
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'character' : 'characters'}`;
}

function ideasView() {
  return h('section', { class: 'stack' },
    h('p', { class: 'muted' }, 'Select words on any page, right-click, and choose Save to my ideas. They stay in this browser.'),
    state.ideas.length ? h('button', { type: 'button', class: 'quiet', onclick: downloadIdeas }, 'Download as Markdown') : null,
    state.ideas.length
      ? h('ul', { class: 'ideas' }, state.ideas.map((idea) => {
        const link = safeLink(idea.url);
        return h('li', { class: 'idea' },
          idea.text ? h('blockquote', {}, idea.text) : null,
          h('p', { class: 'muted meta' }, localDay(idea.savedAt),
            link ? [' · ', h('a', { href: link, target: '_blank', rel: 'noopener noreferrer' }, idea.title || new URL(link).hostname)] : null),
          h('div', { class: 'row' },
            idea.text ? h('button', { type: 'button', class: 'quiet', onclick: () => useInDraft(idea.text) }, 'Use in a draft') : null,
            h('button', {
              type: 'button', class: 'quiet',
              onclick: () => removeIdea(idea.id),
            }, 'Remove')));
      }))
      : h('p', {}, 'No ideas saved yet.'));
}

function settingsView() {
  return h('section', { class: 'stack' },
    state.connections.length
      ? h('ul', { class: 'connections' }, state.connections.map((c) => h('li', { class: 'row spread' },
        h('span', {}, h('strong', {}, c.name), h('br'), h('small', { class: 'muted' }, `${new URL(c.base).host} · key ending ${c.key.slice(-4)}`)),
        h('button', { type: 'button', class: 'quiet', onclick: () => removeConnection(c) }, 'Remove'))))
      : null,
    h('form', { class: 'stack', onsubmit: connect },
      h('h2', {}, 'Connect a business'),
      h('p', { class: 'muted' }, 'In Own Your Post, open the business, then Settings, API and webhooks. Make a key that can read and write, and paste it here. Chrome keeps it on this computer.'),
      h('label', { class: 'field' }, 'Business name', h('input', { name: 'name', autocomplete: 'off', maxlength: '80', placeholder: 'As you want it shown here' })),
      h('label', { class: 'field' }, 'Key', h('input', { name: 'key', type: 'password', autocomplete: 'off', spellcheck: 'false', required: true })),
      h('details', {},
        h('summary', {}, 'Different site address'),
        h('label', { class: 'field' }, 'Site address', h('input', { name: 'base', type: 'url', placeholder: DEFAULT_BASE, autocomplete: 'off' }))),
      h('button', { type: 'submit', disabled: state.busy }, state.busy ? 'Checking…' : 'Connect')));
}

function render() {
  const focused = document.activeElement?.tagName === 'TEXTAREA';
  app.replaceChildren(...[
    h('header', { class: 'top' },
      h('h1', {}, 'Own Your Post'),
      h('nav', { class: 'tabs', 'aria-label': 'Sections' }, tabButton('post', 'Draft'), tabButton('ideas', 'Ideas'), tabButton('settings', 'Businesses'))),
    noteView(),
    state.tab === 'post' ? postView() : state.tab === 'ideas' ? ideasView() : settingsView(),
  ].filter(Boolean));
  if (focused) app.querySelector('textarea')?.focus();
}

// ---------- Start ----------

async function start() {
  const saved = await local.get(['connections', 'activeId', 'ideas', 'caption', 'picked']);
  state.connections = validConnections(saved.connections);
  state.activeId = state.connections.some((c) => c.id === saved.activeId) ? saved.activeId : (state.connections[0]?.id ?? null);
  state.ideas = validIdeas(saved.ideas);
  state.caption = typeof saved.caption === 'string' ? saved.caption : '';
  state.picked = saved.picked && typeof saved.picked === 'object' ? saved.picked : {};
  if (!state.connections.length) state.tab = 'settings';
  handoffKey = `handoff:${(await chrome.windows.getCurrent()).id}`;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes[handoffKey]?.newValue) takeHandoff();
    // Ideas saved or removed in another window's panel.
    if (area === 'local' && changes.ideas) {
      state.ideas = validIdeas(changes.ideas.newValue);
      if (state.tab === 'ideas') render();
    }
    // A business connected or removed in another window's panel.
    if (area === 'local' && changes.connections) {
      state.connections = validConnections(changes.connections.newValue);
      if (!state.connections.some((c) => c.id === state.activeId)) {
        state.activeId = state.connections[0]?.id ?? null;
        loadAccounts();
      } else if (state.tab !== 'post') {
        render();
      }
    }
  });
  // The right-click words first: saving an idea needs no network, so it must not wait for the accounts.
  await takeHandoff();
  render();
  loadAccounts();
}

start().catch((error) => {
  console.error(error);
  app.replaceChildren(h('p', { class: 'notice bad', role: 'alert' }, 'The panel could not start. Close it and open it again.'));
});

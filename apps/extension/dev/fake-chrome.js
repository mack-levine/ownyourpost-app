// Preview only (dev/preview.html): stands in for chrome.* and for Own Your Post's API so the side panel can
// be looked at in an ordinary tab. Not part of the extension: nothing in it loads this, and the store package (README) leaves dev/ out.
(function () {
  const listeners = [];
  const area = (name) => {
    const data = {};
    return {
      async get(keys) {
        const list = typeof keys === 'string' ? [keys] : keys ?? Object.keys(data);
        return Object.fromEntries(list.filter((k) => k in data).map((k) => [k, structuredClone(data[k])]));
      },
      async set(patch) {
        const changes = {};
        for (const [k, v] of Object.entries(patch)) { changes[k] = { oldValue: data[k], newValue: structuredClone(v) }; data[k] = structuredClone(v); }
        listeners.forEach((fn) => fn(changes, name));
      },
      async remove(key) { delete data[key]; },
    };
  };
  window.chrome = {
    storage: { local: area('local'), session: area('session'), onChanged: { addListener: (fn) => listeners.push(fn) } },
    permissions: { request: async () => true },
    windows: { getCurrent: async () => ({ id: 1 }) },
  };

  const accounts = [
    { id: '11111111-1111-4111-8111-111111111111', platform: 'threads', handle: 'testbakery', name: 'Test Bakery', postedBy: 'sentstamp', needsReconnect: false },
    { id: '22222222-2222-4222-8222-222222222222', platform: 'x', handle: 'testbakery', name: 'Test Bakery', postedBy: 'by_hand', needsReconnect: false },
    { id: '33333333-3333-4333-8333-333333333333', platform: 'bluesky', handle: 'testbakery.bsky.social', name: 'Test Bakery', postedBy: 'sentstamp', needsReconnect: true },
  ];
  window.sentPosts = [];
  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, init = {}) => {
    const path = new URL(String(url)).pathname;
    if (!path.startsWith('/api/v1/')) return realFetch(url, init);
    await new Promise((r) => setTimeout(r, 300));
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (!/^Bearer sst_/.test(init.headers?.authorization ?? '')) return json({ error: { code: 'unknown_key', message: 'This key is not valid. It may have been revoked.' } }, 401);
    if (path === '/api/v1/accounts') return json({ accounts });
    if (path === '/api/v1/posts' && init.method === 'POST') {
      const body = JSON.parse(init.body);
      if (body.caption.includes('too long')) return json({ error: { code: 'invalid_post', message: 'x @testbakery: The caption is over 280 characters.', problems: ['x @testbakery: The caption is over 280 characters.'] } }, 422);
      window.sentPosts.push(body);
      return json({ post: { id: '44444444-4444-4444-8444-444444444444', status: 'draft', caption: body.caption } }, 201);
    }
    return json({ error: { code: 'bad_request', message: 'Not in the preview.' } }, 400);
  };
  window.fakeHandoff = (kind, text, url, title = '') => window.chrome.storage.session.set({ 'handoff:1': { kind, text, url, title, at: Date.now() } });
})();

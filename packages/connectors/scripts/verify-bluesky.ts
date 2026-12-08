// One real post to a Bluesky test account, run by the account owner.
//
//   1. In the Bluesky app: Settings > Privacy and security > App passwords > Add. Copy it.
//   2. In your own terminal (not in a file, not in chat):
//        PowerShell:  $env:BSKY_HANDLE = 'yourtest.bsky.social'; $env:BSKY_APP_PASSWORD = 'xxxx-xxxx-xxxx-xxxx'
//   3. npm run verify:bluesky
//   4. Afterwards delete the app password in Bluesky's settings.
//
// It logs in, posts one short test post, sends the same attempt again to prove Bluesky refuses a duplicate,
// reads the post back, finds it by caption, reads its counts, and records sanitized responses as fixtures.
// It never deletes anything unless you run it again with --delete <at://...>.
import { mkdirSync, writeFileSync } from 'node:fs';
import { appPasswordSession, BlueskyConnector, captionHash, idempotencyKey, loginWithAppPassword, type Fetch } from '../src/index';

const RECORDED = new URL('../src/bluesky/fixtures/recorded/', import.meta.url);
const SHAPE_FOR: Record<string, string> = {
  'com.atproto.server.createSession': 'createSession',
  'com.atproto.repo.createRecord': 'createRecord',
  'com.atproto.repo.getRecord': 'getRecord',
  'app.bsky.actor.getProfile': 'profileView',
};

function sanitize(v: unknown, did: string, handle: string): unknown {
  const text = JSON.stringify(v)
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '<jwt>')
    .replaceAll(did, 'did:plc:recorded')
    .replaceAll(handle, 'recorded.example')
    .replace(/"email":"[^"]*"/g, '"email":"<email>"');
  return JSON.parse(text);
}

async function main() {
  const handle = process.env.BSKY_HANDLE;
  const password = process.env.BSKY_APP_PASSWORD;
  if (!handle || !password) {
    console.error('Set BSKY_HANDLE and BSKY_APP_PASSWORD in this terminal first (see the top of this file).');
    process.exit(1);
  }

  const recordings: { nsid: string; status: number; body: unknown; rateHeaders: Record<string, string> }[] = [];
  const recordingFetch: Fetch = async (input, init) => {
    const res = await fetch(input, init);
    const nsid = new URL(input).pathname.replace('/xrpc/', '');
    const rateHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => { if (/^(ratelimit|retry-after|x-ratelimit)/i.test(k)) rateHeaders[k] = v; });
    const body = await res.clone().json().catch(() => null);
    recordings.push({ nsid, status: res.status, body, rateHeaders });
    return res;
  };

  const tokens = await loginWithAppPassword(handle, password, { fetch: recordingFetch });
  const session = appPasswordSession(tokens, { fetch: recordingFetch });
  const conn = new BlueskyConnector({ sessions: async () => session, fetch: recordingFetch });
  const creds = { accountId: 'verify', accessToken: async () => '' };

  const deleteArg = process.argv.indexOf('--delete');
  if (deleteArg > 0) {
    const uri = process.argv[deleteArg + 1];
    if (!uri?.startsWith(`at://${tokens.did}/`)) throw new Error('Pass the at:// address of a post on this account.');
    await conn.deletePost(creds, uri);
    console.log(`Deleted ${uri}`);
    return;
  }

  const startedAt = Date.now();
  const caption = `Test post from a scheduling tool, ${new Date(startedAt).toISOString().slice(0, 16)} UTC. Safe to ignore. #test`;
  const key = idempotencyKey(`verify-${startedAt}`, 0);
  const target = {
    targetId: 'verify', accountId: 'verify', postType: 'text' as const, caption, overrides: {}, media: [], disclosure: {},
    scheduledAt: new Date(startedAt).toISOString(),
  };

  const results: [string, boolean, string][] = [];
  const first = await conn.publish(creds, target, key);
  if (!first.ok) throw new Error(`Publish failed: ${first.error.code}: ${first.error.ownerMessage}`);
  results.push(['posted', true, first.permalink ?? first.platformPostId]);

  const again = await conn.publish(creds, target, key);
  const dupRecording = recordings.filter((r) => r.nsid === 'com.atproto.repo.createRecord').at(-1);
  results.push(['same attempt again gives the same post, no duplicate', again.ok && again.platformPostId === first.platformPostId,
    `Bluesky answered ${dupRecording?.status} ${JSON.stringify(dupRecording?.body)}`]);

  const back = await conn.readBack(creds, first.platformPostId);
  results.push(['read back', back !== null, back?.permalink ?? 'not found']);

  const found = await conn.findExisting(creds, {
    captionHash: captionHash(caption), windowStart: new Date(startedAt - 60_000).toISOString(), windowEnd: new Date(Date.now() + 60_000).toISOString(),
  });
  results.push(['found by caption', found?.platformPostId === first.platformPostId, found?.platformPostId ?? 'not found']);

  const metrics = await conn.fetchPostMetrics(creds, [first.platformPostId]).catch((e: Error) => ({ error: e.message }));
  results.push(['public counts readable', !('error' in metrics), JSON.stringify(metrics)]);

  // Sanitized fixtures for the contract tests.
  mkdirSync(RECORDED, { recursive: true });
  const recordedAt = new Date().toISOString();
  for (const r of recordings) {
    const shape = SHAPE_FOR[r.nsid];
    if (shape && r.status === 200) {
      writeFileSync(new URL(`${shape}.json`, RECORDED), JSON.stringify({ shape, recordedAt, body: sanitize(r.body, tokens.did, tokens.handle) }, null, 2) + '\n');
    }
  }
  if (dupRecording) {
    writeFileSync(new URL('duplicate-rkey.txt', RECORDED), `Recorded ${recordedAt}: createRecord with an existing rkey answered HTTP ${dupRecording.status} ${JSON.stringify(dupRecording.body)}\n`);
  }
  const headerNames = [...new Set(recordings.flatMap((r) => Object.keys(r.rateHeaders)))].sort();
  writeFileSync(new URL('rate-limit-headers.txt', RECORDED), `Recorded ${recordedAt}: ${headerNames.join(', ') || 'none seen'}\n`);

  console.log('\nBluesky verification');
  for (const [what, ok, detail] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}  ${detail}`);
  console.log(`\nRate-limit headers seen: ${headerNames.join(', ') || 'none'}`);
  console.log(`\nThe test post stays up. To delete it:\n  npm run verify:bluesky -- --delete ${first.platformPostId}`);
  if (results.some(([, ok]) => !ok)) process.exit(1);
}

main().catch((e: Error) => {
  console.error(e.message);
  process.exit(1);
});

// Real responses recorded by scripts/verify-bluesky.ts must carry every key our lexicon-shaped fakes rely on.
// Until the script has run against a real account there is nothing recorded and this checks only the fakes.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import shapes from './fixtures/lexicon-shapes.json' with { type: 'json' };

const DIR = new URL('./fixtures/recorded/', import.meta.url);
const recorded = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith('.json')) : [];

const keysOf = (v: unknown, prefix = ''): string[] =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.entries(v).flatMap(([k, x]) => [`${prefix}${k}`, ...keysOf(x, `${prefix}${k}.`)])
    : [];

describe('recorded Bluesky responses', () => {
  it('lexicon shapes are present', () => {
    expect(Object.keys(shapes)).toEqual(expect.arrayContaining(['createSession', 'createRecord', 'blob', 'getRecord', 'postView', 'profileView']));
  });

  it.runIf(recorded.length > 0).each(recorded)('%s has the keys the fake PDS uses', (file) => {
    const { shape, body } = JSON.parse(readFileSync(new URL(file, DIR), 'utf8')) as { shape: keyof typeof shapes; body: unknown };
    const required = keysOf(shapes[shape]).filter((k) => !k.startsWith('didDoc') && !k.includes('Count') && k !== 'commit.rev' && k !== 'validationStatus');
    expect(keysOf(body)).toEqual(expect.arrayContaining(required));
  });

  it('recorded files hold no tokens', () => {
    for (const f of recorded) expect(readFileSync(new URL(f, DIR), 'utf8')).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}\./);
  });
});

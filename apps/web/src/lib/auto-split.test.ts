import { captionRule } from '@sentstamp/connectors/thread';
import { describe, expect, it } from 'vitest';
import { AUTO, editPart, resolveSplit, savedSplit, setNumbered, type SplitState } from './auto-split';

const bsky = captionRule('bluesky')!;
const long = (n: number) => Array.from({ length: n }, (_, i) => `Pine Hill Pottery kiln note number ${i + 1}.`).join(' ');

describe('auto split', () => {
  it('splits a post that is too long, live, with numbering off, and re-splits as the words change', () => {
    const a = resolveSplit(long(20), bsky, true);
    expect(a.parts!.length).toBeGreaterThan(1);
    expect(a).toMatchObject({ manual: false, stale: false });
    expect(a.parts!.some((p) => /\n\d+\/\d+$/.test(p))).toBe(false);
    expect(resolveSplit(long(40), bsky, true).parts!.length).toBeGreaterThan(a.parts!.length);
    expect(resolveSplit('Short enough.', bsky, true).parts).toBeNull();
  });

  it('never splits where a thread can’t go, or after the person undid it', () => {
    expect(resolveSplit(long(20), bsky, false).parts).toBeNull();
    expect(resolveSplit(long(20), bsky, true, { ...AUTO, mode: 'off' }).parts).toBeNull();
    expect(resolveSplit(long(20), null, true).parts).toBeNull();
  });

  it('stops following the words once a part is edited, so edits are never lost', () => {
    const text = long(20);
    const parts = resolveSplit(text, bsky, true).parts!;
    const st = editPart(AUTO, parts, 1, 'My own second part.', text);
    expect(resolveSplit(text, bsky, true, st)).toMatchObject({ manual: true, stale: false });
    const later = resolveSplit(`${text} One more line.`, bsky, true, st);
    expect(later.parts![1]).toBe('My own second part.');
    expect(later).toMatchObject({ manual: true, stale: true });
    // "Split again from the full text" goes back to auto.
    const again: SplitState = { ...AUTO, numbered: st.numbered };
    expect(resolveSplit(`${text} One more line.`, bsky, true, again).parts![1]).not.toBe('My own second part.');
  });

  it('numbers parts, and adds or takes off the numbers on edited parts without touching their words', () => {
    const auto = resolveSplit(long(20), bsky, true, setNumbered(AUTO, true)).parts!;
    expect(auto.every((p, i) => p.endsWith(`\n${i + 1}/${auto.length}`))).toBe(true);
    const st = editPart(AUTO, ['First, edited.', 'Second.'], 0, 'First, edited.', 'x');
    const on = setNumbered(st, true);
    expect(on.parts).toEqual(['First, edited.\n1/2', 'Second.\n2/2']);
    expect(setNumbered(on, false).parts).toEqual(['First, edited.', 'Second.']);
  });

  it('moves a link to a reply even when the post fits', () => {
    const text = 'New mugs are in https://pinehillpottery.example/shop';
    expect(resolveSplit(text, bsky, true).parts).toBeNull();
    expect(resolveSplit(text, bsky, true, { ...AUTO, links: true }).parts).toEqual(['New mugs are in', 'https://pinehillpottery.example/shop']);
  });

  it('opens a saved thread as edited parts, so reopening a post never changes it', () => {
    const st = savedSplit(['One.\n1/2', 'Two.\n2/2'], 'One. Two.');
    expect(st).toMatchObject({ mode: 'manual', numbered: true });
    expect(resolveSplit('One. Two.', bsky, true, st).parts).toEqual(['One.\n1/2', 'Two.\n2/2']);
  });

  it('reopens a thread the splitter made as auto, so editing the words re-splits it (and drops it once it fits)', () => {
    const parts = resolveSplit(long(20), bsky, true).parts!;
    const st = savedSplit(parts, long(20), bsky, true);
    expect(st).toMatchObject({ mode: 'auto' });
    expect(resolveSplit(long(20), bsky, true, st).parts).toEqual(parts);
    expect(resolveSplit('Short enough now.', bsky, true, st).parts).toBeNull();
  });

  it('keeps a hand-edited thread as edited parts, even with the rule known', () => {
    const parts = resolveSplit(long(20), bsky, true).parts!.map((p, i) => (i === 0 ? `${p} (edited)` : p));
    const st = savedSplit(parts, long(20), bsky, true);
    expect(st).toMatchObject({ mode: 'manual' });
    expect(resolveSplit('Short enough now.', bsky, true, st)).toMatchObject({ parts, stale: true });
  });
});

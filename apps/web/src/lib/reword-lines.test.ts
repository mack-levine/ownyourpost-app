import { describe, expect, it, vi } from 'vitest';
import { MODEL_WAIT_MS, readReworded, rewordLines } from './reword-lines';

const LINE = 'Pinehill.com gives every mug a number';
const POST = `Kiln day\n${LINE}\nWant in? pinehill.com`;
const says = (answer: string) => ({ id: 'fake', complete: vi.fn(async () => answer) });

describe('rewording a line without its link', () => {
  it('asks only about the lines that break, and takes the answer', async () => {
    const model = says('["Pine Hill gives every mug a number"]');
    expect(await rewordLines(POST, model)).toEqual({ [LINE]: 'Pine Hill gives every mug a number' });
    expect(model.complete).toHaveBeenCalledWith(expect.objectContaining({ user: JSON.stringify({ post: POST, lines: [LINE] }) }));
    expect(await rewordLines(POST, says('```json\n["Pine Hill gives every mug a number"]\n```'))).toEqual({ [LINE]: 'Pine Hill gives every mug a number' });
  });
  it('asks nothing when no line breaks', async () => {
    const model = says('[]');
    expect(await rewordLines('Kiln day\nWant in? pinehill.com', model)).toEqual({});
    expect(model.complete).not.toHaveBeenCalled();
  });
  it('never takes words that still have a link, the wrong number of lines, or junk', async () => {
    for (const bad of ['["Go to pinehill.com for a number"]', '["a","b"]', '["Music: \\"Promo\\" CC BY https://pinehill.com"]', '[]', '[1]', 'Sorry, no.', '{"a":1}']) expect(await rewordLines(POST, says(bad)), bad).toBeNull();
    expect(await rewordLines(POST, null)).toBeNull();
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await rewordLines(POST, { id: 'down', complete: async () => { throw new Error('no credit'); } })).toBeNull();
    quiet.mockRestore();
  });
  it('gives up on a model that never answers', async () => {
    vi.useFakeTimers();
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const got = rewordLines(POST, { id: 'stuck', complete: () => new Promise<string>(() => {}) });
    await vi.advanceTimersByTimeAsync(MODEL_WAIT_MS);
    expect(await got).toBeNull();
    quiet.mockRestore();
    vi.useRealTimers();
  });
  it('reads back only this post’s lines, without links', () => {
    expect(readReworded(POST, JSON.stringify({ [LINE]: 'Pine Hill numbers every mug', 'Kiln day': 'Something else' }))).toEqual({ [LINE]: 'Pine Hill numbers every mug' });
    for (const bad of [null, undefined, '', 'x', '[]', JSON.stringify({ [LINE]: 'See pinehill.com' }), JSON.stringify({ [LINE]: 4 })]) expect(readReworded(POST, bad)).toEqual({});
  });
});

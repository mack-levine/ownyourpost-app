import { describe, expect, it } from 'vitest';
import { businessColor, colorForPlace } from './business-color';

describe('business colors', () => {
  it('worked out from the id alone, two of the owner\u2019s businesses shared a color; by place they do not', () => {
    const ids = ['eb81cbac-3dd5-4d56-a842-a888570c01d6', '4848b4e5-a69f-4bd8-be34-f8db1db50be5', '89ac5032-e9da-4bc6-856a-0cf5e8a51b5f'];
    expect(businessColor(ids[0]!)).toBe(businessColor(ids[2]!));
    expect(new Set([0, 1, 2].map(colorForPlace)).size).toBe(3);
  });

  it('gives the first eight places eight colors, then starts again', () => {
    expect(new Set([0, 1, 2, 3, 4, 5, 6, 7].map(colorForPlace)).size).toBe(8);
    expect(colorForPlace(8)).toBe(colorForPlace(0));
  });
});

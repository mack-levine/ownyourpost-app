import { captionRule } from '@sentstamp/connectors/thread';
import { describe, expect, it } from 'vitest';
import { resolveSplit } from './auto-split';
import { followMain, matchedText, withoutLinks, wordingOf } from './match-wording';

const MAIN = 'Tuesday kiln notes\nTwo glazes, one shelf\nWant in? pinehill.com/join?src=bluesky';

describe('leaving links out', () => {
  it('takes a line that only leads up to its link with it', () => {
    expect(withoutLinks(MAIN)).toBe('Tuesday kiln notes\nTwo glazes, one shelf');
    expect(withoutLinks('Kiln notes\n\nTry it: https://pinehill.com/try/\nCode: https://github.com/pine/hill')).toBe('Kiln notes');
    expect(withoutLinks('Kiln notes\n\nJoin for FREE here ➡️ pinehill.com')).toBe('Kiln notes');
    expect(withoutLinks('Kiln notes\npinehill.com\n\nSee you there')).toBe('Kiln notes\n\nSee you there');
  });
  it('keeps a line that says something of its own', () => {
    expect(withoutLinks('Its open source so u can run ur own: github.com/pine/hill')).toBe('Its open source so u can run ur own');
    expect(withoutLinks('Free if you host it yourself. pinehill.app')).toBe('Free if you host it yourself.');
    expect(withoutLinks('Read https://pinehill.com/a today, then fire the kiln.')).toBe('Read today, then fire the kiln.');
  });
  it('knows any real web address, not only the common endings', () => {
    expect(withoutLinks('Kiln day\nSee pinehill.art')).toBe('Kiln day');
    expect(withoutLinks('Kiln day\nWant in? pinehill.studio/join')).toBe('Kiln day');
    for (const url of ['café.fr', 'pinehill.xn--p1ai', 'пример.рф/a', 'Pinehill.ART']) expect(withoutLinks(`Kiln day\nSee ${url}`)).toBe('Kiln day');
    for (const s of ['Sunday sweat szn..who else', 'Version 2.10 is out', 'Mail me: ana@pinehill.art', 'Runs on node.js']) expect(withoutLinks(s)).toBe(s);
  });
  it('changes nothing without a link, and keeps a licensed track’s credit whole', () => {
    expect(withoutLinks('No link here:  \n\n\n\nok ')).toBe('No link here:  \n\n\n\nok ');
    const credit = 'Music: "Rain" by ana (https://freesound.org/s/1/), edited, CC BY 4.0 https://creativecommons.org/licenses/by/4.0/';
    expect(withoutLinks(`Kiln notes\npinehill.com\n\n${credit}`)).toBe(`Kiln notes\n\n${credit}`);
  });
});

describe('matching the others', () => {
  it('gives every platform the main words, and X the main words without the link', () => {
    expect(matchedText('youtube', MAIN)).toBe(MAIN);
    expect(matchedText('x', MAIN)).toBe('Tuesday kiln notes\nTwo glazes, one shelf');
    expect(matchedText('x', 'https://pinehill.com')).toBeNull();
  });
  it('tells the main words, the main words without the link, and other words apart', () => {
    expect(wordingOf('youtube', MAIN, null).state).toBe('same');
    expect(wordingOf('youtube', MAIN, MAIN.replace(/\n/g, '\r\n')).state).toBe('same');
    expect(wordingOf('youtube', MAIN, 'A different title')).toEqual({ state: 'own', match: MAIN });
    expect(wordingOf('x', MAIN, 'Tuesday kiln notes\nTwo glazes, one shelf').state).toBe('no_link');
    // Only X leaves the link out; anywhere else that is a difference.
    expect(wordingOf('threads', MAIN, 'Tuesday kiln notes\nTwo glazes, one shelf').state).toBe('own');
  });
  it('sees a thread the splitter made as the same words, and an edited one as its own', () => {
    const rule = captionRule('bluesky')!;
    const long = Array.from({ length: 20 }, (_, i) => `Kiln note number ${i + 1} from the back room.`).join(' ');
    const parts = resolveSplit(long, rule, true).parts!;
    expect(wordingOf('bluesky', long, null, parts, rule).state).toBe('same');
    expect(wordingOf('bluesky', long, null, [parts[0]!, 'Something else'], rule).state).toBe('own');
  });
  it('keeps X matching while the main words change, and leaves its own words alone', () => {
    const x = withoutLinks(MAIN);
    expect(followMain('x', x, MAIN, `New first line\n${MAIN}`)).toBe(`New first line\n${x}`);
    expect(followMain('x', 'Its own', MAIN, 'New')).toBe('Its own');
    expect(followMain('youtube', MAIN, MAIN, 'New')).toBe(MAIN);
    // Matched while the main words had no link; the link typed later still stays out.
    expect(followMain('x', 'Kiln day', 'Kiln day', 'Kiln day https://pinehill.com')).toBe('Kiln day');
    // Never emptied, which would send the main words, link and all.
    expect(followMain('x', x, MAIN, 'https://pinehill.com')).toBe(x);
  });
});

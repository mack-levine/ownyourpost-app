import { captionRule } from '@sentstamp/connectors/thread';
import { describe, expect, it } from 'vitest';
import { resolveSplit } from './auto-split';
import { brokenLines, cutShort, followMain, linksOf, matchedText, withoutLinks, wordingOf } from './match-wording';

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
    expect(withoutLinks('Kiln day\nSee: pinehill.art')).toBe('Kiln day');
    expect(withoutLinks('Kiln day\nWant in? pinehill.studio/join')).toBe('Kiln day');
    for (const url of ['café.fr', 'pinehill.xn--p1ai', 'пример.рф/a', 'Pinehill.ART']) expect(withoutLinks(`Kiln day\nSee: ${url}`)).toBe('Kiln day');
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

describe('a link that is part of a sentence', () => {
  it('is told apart from one that can just go', () => {
    for (const line of [
      'Smackfantasy.com gives every team a luck number', 'Come see yours @ Smackfantasy.com', 'or just use smackfantasy.com',
      'I built OwnYourEmail.io to get my inbox back', 'Sign up at zipsmailboxclub.com (link in bio)!', 'Sign up at zipsmailboxclub.com #penpalforkids',
      'Just open sourced Ownyourpost.io, and more, including zipsmailboxclub.com, smackfantasy.com, and ownyourunderwriting.com.',
      'Why avoid pinehill.com?', 'Avoid (pinehill.com)', 'I prefer (pinehill.com) over (hillpine.com).', 'Introducing Own Your Post (ownyourpost.io)', 'Want in? pinehill.com!',
      'I want to learn more about ⚠️ pinehill.com', 'Learn about ⚠️ pinehill.com', 'Avoid pinehill.com', 'pinehill.com beats hillpine.com', 'pinehill.com or hillpine.com?', 'See pinehill.com', 'Sending Zip as gift? Sign up as a gift: https://zipsmailboxclub.com/join?',
    ]) expect(brokenLines(line), line).toEqual([line]);
    for (const line of [
      'Want in? pinehill.com', 'Sign up: pinehill.com', 'pinehill.com', '👉 pinehill.com', 'Join for FREE here ➡️ pinehill.com', 'No link here', 'Mail me: ana@pinehill.art',
      'Free if you host it yourself. pinehill.app',
      'Its open source so u can run ur own: github.com/pine/hill',
      'Music: "Rain" by ana (https://freesound.org/s/1/), edited, CC BY 4.0 https://creativecommons.org/licenses/by/4.0/',
    ]) expect(brokenLines(line), line).toEqual([]);
  });
  const POST = 'Kiln day\nPinehill.com gives every mug a number\nSee you Friday';
  const LINE = 'Pinehill.com gives every mug a number';
  const FIXED = { [LINE]: 'Pine Hill gives every mug a number' };
  const GOOD = 'Kiln day\nPine Hill gives every mug a number\nSee you Friday';
  it('is offered even when it is the whole post', () => {
    expect(wordingOf('x', 'Avoid pinehill.com', 'Its own')).toEqual({ state: 'own', match: 'Avoid' });
    expect(matchedText('x', 'Avoid pinehill.com', { 'Avoid pinehill.com': 'Avoid Pine Hill' })).toBe('Avoid Pine Hill');
    expect(matchedText('x', 'Avoid pinehill.com', { 'Avoid pinehill.com': '' })).toBeNull();
  });
  it('uses the reworded line, or drops it when nothing is left to say', () => {
    expect(withoutLinks(POST, FIXED)).toBe(GOOD);
    expect(withoutLinks(POST, { [LINE]: '' })).toBe('Kiln day\nSee you Friday');
    expect(brokenLines(POST, FIXED)).toEqual([]);
  });
  it('offers the match again for words with a hole in them, not for reworded ones', () => {
    const cut = withoutLinks(POST);
    expect(cutShort('x', POST, cut)).toBe(true);
    expect(cutShort('threads', POST, cut)).toBe(false);
    expect(wordingOf('x', POST, cut).state).toBe('own');
    expect(wordingOf('x', POST, GOOD, null, null, FIXED).state).toBe('no_link');
    // A rewording made for this line doesn't clear words that still have the hole; one that reads the same does.
    expect(cutShort('x', POST, cut, FIXED)).toBe(true);
    expect(cutShort('x', POST, GOOD, FIXED)).toBe(false);
    expect(cutShort('x', POST, cut, { [LINE]: 'gives every mug a number' })).toBe(false);
    // Any other words are its own, however close: a saved post doesn't keep what was a rewording.
    for (const own of [GOOD, GOOD.replace('gives', 'never gives'), 'Kiln day\nWe open at noon\nSee you Friday', 'Its own words', POST]) expect(wordingOf('x', POST, own).state, own).not.toBe('no_link');
  });
  it('keeps the reworded line while the rest of the post is typed', () => {
    expect(followMain('x', GOOD, POST, `${POST}!`, FIXED)).toBe(`${GOOD}!`);
  });
  it('lists the links it sees', () => {
    expect(linksOf(POST)).toEqual(['Pinehill.com']);
    expect(linksOf(GOOD)).toEqual([]);
  });
});

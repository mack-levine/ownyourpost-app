import { describe, expect, it } from 'vitest';
import { hasBlank } from '@sentstamp/slideshow';
import { draftCaption, FeedError, parseFeed } from './rss';

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel>
  <title>Pine Hill Pottery blog</title>
  <link>https://pinehillpottery.com/blog</link>
  <image><title>Logo</title></image>
  <item>
    <title><![CDATA[How we pack a box & why <em>it</em> matters]]></title>
    <link>https://pinehillpottery.com/blog/pack</link>
    <guid isPermaLink="false">post-12</guid>
    <pubDate>Tue, 01 Dec 2026 15:00:00 GMT</pubDate>
  </item>
  <!-- <item><title>Commented out</title></item> -->
  <item>
    <title>Older post &#8211; letters</title>
    <link>https://pinehillpottery.com/blog/letters</link>
    <pubDate>Mon, 23 Nov 2026 15:00:00 GMT</pubDate>
  </item>
  <item>
    <title>Newest post</title>
    <link>https://pinehillpottery.com/blog/newest</link>
    <pubDate>Wed, 02 Dec 2026 15:00:00 GMT</pubDate>
  </item>
  <item><description>No title, skipped</description></item>
</channel></rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title type="text">Atom blog</title>
  <entry>
    <title type="html">&lt;b&gt;Bold&lt;/b&gt; news</title>
    <link rel="self" href="/self/1"/>
    <link rel="alternate" href="/posts/1"/>
    <id>tag:example.com,2026:1</id>
    <updated>2026-12-01T10:00:00Z</updated>
  </entry>
  <entry>
    <title>Bad link</title>
    <link href="javascript:alert(1)"/>
    <id>tag:example.com,2026:2</id>
  </entry>
</feed>`;

describe('parseFeed', () => {
  it('reads an RSS 2.0 feed, newest first, with plain text titles', () => {
    const feed = parseFeed(RSS);
    expect(feed.title).toBe("Pine Hill Pottery blog");
    expect(feed.items.map((i) => i.title)).toEqual(['Newest post', 'How we pack a box & why it matters', 'Older post – letters']);
    expect(feed.items[1]).toEqual({
      key: 'post-12', title: 'How we pack a box & why it matters', link: 'https://pinehillpottery.com/blog/pack', publishedAt: '2026-12-01T15:00:00.000Z',
    });
    expect(feed.items[0]!.key).toBe('https://pinehillpottery.com/blog/newest');
  });

  it('reads an Atom feed, resolving relative links and dropping non-web ones', () => {
    const feed = parseFeed(ATOM, 'https://example.com/feed.xml');
    expect(feed.title).toBe('Atom blog');
    expect(feed.items[0]).toMatchObject({ title: 'Bold news', link: 'https://example.com/posts/1', key: 'tag:example.com,2026:1' });
    expect(feed.items[1]!.link).toBeNull();
  });

  it('refuses a page that is not a feed', () => {
    expect(() => parseFeed('<html><body>Hello</body></html>')).toThrow(FeedError);
  });

  it('never expands entities the feed declares', () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE r [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;">]><rss><channel><item><title>&b;</title><guid>1</guid></item></channel></rss>`;
    expect(parseFeed(bomb).items[0]!.title).toBe('&b;');
  });

  it('reads broken markup in one pass, well inside the fetch deadline', () => {
    const shapes = [
      '<rss>' + '<item>'.repeat(200_000),                                   // items that never close
      '<rss><item><title>' + '<'.repeat(1_000_000) + '</title></item>',     // tags that never close
      '<rss>' + '<!--'.repeat(300_000),                                      // comments that never close
      '<rss><item><title>x</title>' + '<link '.repeat(300_000) + '</item>', // links with no end
      '<rss><item><title><![CDATA[' + 'a'.repeat(1_000_000),                // CDATA that never closes
    ];
    for (const xml of shapes) {
      const started = Date.now();
      parseFeed(xml);
      expect(Date.now() - started).toBeLessThan(2000);
    }
  });

  it('keeps its place in text whose lower case is longer, and ignores extension tags that share a name', () => {
    const feed = parseFeed('<rss><item><title>İstanbul İzmir</title><item:rating>5</item:rating><guid>g1</guid><link>https://example.com/i</link></item></rss>');
    expect(feed.items).toEqual([{ key: 'g1', title: 'İstanbul İzmir', link: 'https://example.com/i', publishedAt: null }]);
  });

  it('considers every item, link and attribute, however many or long', () => {
    const many = Array.from({ length: 501 }, (_, n) =>
      `<item><title>Post ${n}</title><guid>${n}</guid><pubDate>${new Date(Date.UTC(2026, 0, 1) + n * 3_600_000).toUTCString()}</pubDate></item>`).join('');
    expect(parseFeed(`<rss>${many}</rss>`).items[0]!.title).toBe('Post 500');
    const enclosures = Array.from({ length: 21 }, (_, n) => `<link rel="enclosure" href="https://cdn.example.com/${n}.mp3"/>`).join('');
    const longHref = `https://example.com/${'a'.repeat(2500)}`;
    const atom = parseFeed(`<feed><entry><title>A</title><id>1</id>${enclosures}<link rel="alternate" href="https://example.com/a"/></entry>`
      + `<entry><title>B</title><id>2</id><link title="${'t'.repeat(1990)}" href="${longHref}"/></entry></feed>`);
    expect(atom.items.map((i) => i.link)).toEqual(['https://example.com/a', longHref]);
  });

  it('reads attributes as attributes: a > or an href inside a quoted value is just text', () => {
    const feed = parseFeed('<feed><entry><title>A</title><id>1</id><link title="2 > 1" href="https://example.org/a"/></entry>'
      + `<entry><title>B</title><id>2</id><link title="See href='https://example.org/b'" href="https://example.org/a2"/></entry></feed>`);
    expect(feed.items.map((i) => i.link)).toEqual(['https://example.org/a', 'https://example.org/a2']);
  });

  it('keeps a literal <!-- inside CDATA as text, and still drops real comments', () => {
    const feed = parseFeed('<rss><item><title>A</title><guid>1</guid><description><![CDATA[Literal <!-- marker]]></description></item>'
      + '<!-- <item><title>Hidden</title><guid>h</guid></item> --><item><title>B</title><guid>2</guid></item></rss>');
    expect(feed.items.map((i) => i.title)).toEqual(['A', 'B']);
  });

  it('never takes a tag written as text inside CDATA for a real one', () => {
    const feed = parseFeed('<rss><item><title>A</title><description><![CDATA[<!-- <link>https://example.org/wrong</link> --> </item>]]></description>'
      + '<link>https://example.org/right</link></item></rss>');
    expect(feed.items).toEqual([{ key: 'https://example.org/right', title: 'A', link: 'https://example.org/right', publishedAt: null }]);
  });

  it('decides what kind of feed it is from its tags, not from text inside CDATA', () => {
    const atom = parseFeed('<feed><title>Blog</title><entry><title>A</title><id>1</id><summary><![CDATA[an <item> here]]></summary></entry></feed>');
    expect(atom.items.map((i) => i.title)).toEqual(['A']);
    const rss = parseFeed('<rss><channel><description><![CDATA[about <item>s]]></description><title>Blog</title><item><title>A</title><guid>1</guid></item></channel></rss>');
    expect(rss.title).toBe('Blog');
    expect(() => parseFeed('<page><note><![CDATA[<rss>]]></note></page>')).toThrow(FeedError);
  });

  it('does not mistake extension tags that share a name for the feed’s own', () => {
    const atom = parseFeed('<feed><item:info>x</item:info><title>Blog</title><entry><title>A</title><id>1</id><item:rating>5</item:rating></entry></feed>');
    expect(atom.title).toBe('Blog');
    expect(atom.items.map((i) => i.title)).toEqual(['A']);
    expect(() => parseFeed('<rss-metadata/>')).toThrow(FeedError);
  });

  it('takes the kind of feed from its outermost tag, and refuses one cut off before its first >', () => {
    const atom = parseFeed('<feed><title>Blog</title><entry><title>A</title><id>1</id><content type="xml"><item xmlns="urn:inventory"/></content></entry></feed>');
    expect(atom.title).toBe('Blog');
    expect(atom.items.map((i) => i.title)).toEqual(['A']);
    expect(() => parseFeed('<rss')).toThrow(FeedError);
    expect(() => parseFeed('<feed ')).toThrow(FeedError);
    expect(() => parseFeed('<rss <channel><item><title>A</title></item></channel>')).toThrow(FeedError);
  });

  it('reads the root from the prolog the way XML defines it', () => {
    const items = (xml: string) => parseFeed(xml).items.map((i) => i.title);
    expect(items('<rss><channel><description><![CDATA[This mentions <!DOCTYPE]]></description><item><title>A</title><guid>1</guid></item></channel></rss>')).toEqual(['A']);
    expect(items('<!DOCTYPE rss [<!ENTITY c "<!--">]><rss><channel><item><title>A</title><guid>1</guid></item></channel></rss>')).toEqual(['A']);
    expect(items('<?xml version="1.0"?><?example <rss> ?><!-- note --><feed><entry><title>A</title><id>1</id></entry></feed>')).toEqual(['A']);
    expect(() => parseFeed('<page><feed><entry><title>A</title><id>1</id></entry></feed></page>')).toThrow(FeedError);
  });

  it('ignores markup written inside the DOCTYPE', () => {
    const feed = parseFeed('<?xml version="1.0"?><!DOCTYPE feed [<!ENTITY example "<rss>"><!ENTITY other "<entry>x]">]>'
      + '<feed><title>Blog</title><entry><title>A</title><id>1</id></entry></feed>');
    expect(feed.title).toBe('Blog');
    expect(feed.items.map((i) => i.title)).toEqual(['A']);
  });

  it('reads only the root element: nothing after its closing tag, and a nested one does not end it', () => {
    const items = (xml: string) => parseFeed(xml).items.map((i) => i.title);
    expect(items('<rss><channel><item><title>A</title><guid>1</guid></item></channel></rss><item><title>Outside</title><guid>2</guid></item>')).toEqual(['A']);
    expect(items('<feed><entry><title>A</title><id>1</id><content type="xml"><feed><title>x</title></feed></content></entry>'
      + '<entry><title>B</title><id>2</id></entry></feed><entry><title>Outside</title><id>3</id></entry>')).toEqual(['A', 'B']);
  });

  it('reads nothing after a self-closing root', () => {
    expect(parseFeed('<rss/><item><title>Outside</title><guid>1</guid></item>').items).toEqual([]);
  });

  it('drops an instruction inside a title or guid without leaving a gap', () => {
    const feed = parseFeed('<rss><item><title>We<?edit?>ekly</title><guid>g<?x?>1</guid><description><![CDATA[a <?b?> c]]></description></item></rss>');
    expect(feed.items[0]).toMatchObject({ title: 'Weekly', key: 'g1' });
    expect(parseFeed('<rss><item><title><?edit <![CDATA[?>Weekly</title><guid>1</guid></item></rss>').items[0]!.title).toBe('Weekly');
    const keys = parseFeed('<rss><item><title>A</title><guid><![CDATA[report<?one?>]]></guid></item><item><title>B</title><guid><![CDATA[report<?two?>]]></guid></item></rss>')
      .items.map((i) => i.key);
    expect(keys).toEqual(['report<?one?>', 'report<?two?>']);
  });

  it('never reads markup written inside a processing instruction', () => {
    const feed = parseFeed('<rss><channel><?example <item><title>Hidden</title><guid>h</guid></item> ?><title>Blog</title>'
      + '<item><title>A</title><guid>1</guid></item></channel></rss>');
    expect(feed.title).toBe('Blog');
    expect(feed.items.map((i) => i.title)).toEqual(['A']);
  });

  it('accepts one DOCTYPE only, and skips comments inside it whole', () => {
    expect(() => parseFeed('<!DOCTYPE feed><!DOCTYPE feed><feed><entry><title>A</title><id>1</id></entry></feed>')).toThrow(FeedError);
    const feed = parseFeed(`<!DOCTYPE feed [<!-- it's here --><?pi don't ?>]><feed><entry><title>A</title><id>1</id></entry></feed>`);
    expect(feed.items.map((i) => i.title)).toEqual(['A']);
  });

  it('does not take an item whose closing tag is cut off', () => {
    expect(parseFeed('<rss><item><title>A</title></item').items).toEqual([]);
  });

  it('decodes zero-padded character references', () => {
    expect(parseFeed('<rss><item><title>&#00000065;&#x0042;</title><guid>1</guid></item></rss>').items[0]!.title).toBe('AB');
  });

  it('still reads self-closing Atom links and items whose closing tag is missing at the end', () => {
    const feed = parseFeed('<feed><entry><title>A</title><id>1</id><link rel="alternate" href="https://example.com/a"/></entry><entry><title>B</title>', 'https://example.com/feed');
    expect(feed.items.map((i) => [i.title, i.link])).toEqual([['A', 'https://example.com/a']]);
  });
});

describe('draftCaption', () => {
  it('uses only the item’s title and link, with a blank for the rest', () => {
    const caption = draftCaption({ title: 'Newest post', link: 'https://pinehillpottery.com/blog/newest' });
    expect(caption).toBe('Newest post\n\n[Fill in: one line on why it is worth reading]\n\nhttps://pinehillpottery.com/blog/newest');
    expect(hasBlank(caption)).toBe(true);
    expect(draftCaption({ title: 'No link', link: null })).toBe('No link\n\n[Fill in: one line on why it is worth reading]');
  });
});

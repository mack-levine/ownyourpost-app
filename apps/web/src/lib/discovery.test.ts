import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AUTHOR_PROFILES, homeJsonLd, robotsFor, sitemapFor } from './discovery';
import { isPublicPath } from './public-paths';

const SITE = 'https://ownyourpost.io';

describe('crawlers can read the public site', () => {
  it('robots.txt, sitemap.xml and the share image open without signing in', () => {
    for (const p of ['/', '/robots.txt', '/sitemap.xml', '/llms.txt', '/og.png', '/waitlist', '/privacy', '/terms']) expect(isPublicPath(p), p).toBe(true);
  });

  it('the app itself still needs a sign-in', () => {
    for (const p of ['/w/abc', '/setup', '/setup/waitlist', '/calendar', '/robots.txt.bak', '/sitemap.xml/x', '/api/v0/x']) expect(isPublicPath(p), p).toBe(false);
  });

  it('robots allows the site, keeps the API out and points at the sitemap on the real domain', () => {
    const r = robotsFor(SITE);
    expect(r.rules).toEqual([{ userAgent: '*', allow: '/', disallow: ['/api/'] }]);
    expect(r.sitemap).toBe('https://ownyourpost.io/sitemap.xml');
  });

  it('the sitemap lists only pages that allow indexing', () => {
    expect(sitemapFor(SITE, false).map((p) => p.url)).toEqual(['https://ownyourpost.io/']);
    expect(sitemapFor(SITE, true).map((p) => p.url)).toEqual(['https://ownyourpost.io/', 'https://ownyourpost.io/privacy', 'https://ownyourpost.io/terms']);
  });
});

describe('home page structured data', () => {
  const json = homeJsonLd({ name: 'Own Your Post', site: SITE, description: 'Write it once </script><b>', sourceUrl: 'https://github.com/mack-levine/ownyourpost-app' });

  it('can never close its own script tag', () => {
    expect(json).not.toContain('<');
  });

  it('says only what the page says: free, open source, made by Mack Levine', () => {
    const app = (JSON.parse(json) as { '@graph': Record<string, unknown>[] })['@graph'].find((n) => n['@type'] === 'SoftwareApplication')!;
    expect(app).toMatchObject({
      name: 'Own Your Post',
      url: 'https://ownyourpost.io/',
      description: 'Write it once </script><b>',
      isAccessibleForFree: true,
      offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
      license: 'https://www.gnu.org/licenses/agpl-3.0.html',
      codeRepository: 'https://github.com/mack-levine/ownyourpost-app',
      author: { '@type': 'Person', name: 'Mack Levine', sameAs: AUTHOR_PROFILES.map((p) => p.url) },
    });
    expect(app).not.toHaveProperty('aggregateRating');
    // The profiles are Mack's own, so they never go on the product itself.
    expect(app).not.toHaveProperty('sameAs');
  });

  it('every hidden profile is also a visible link, because the page reads the same list', () => {
    const page = readFileSync(join(__dirname, '../app/marketing.tsx'), 'utf8');
    expect(page).toContain('AUTHOR_PROFILES.map(');
    expect(new Set(AUTHOR_PROFILES.map((p) => p.url)).size).toBe(AUTHOR_PROFILES.length);
    for (const p of AUTHOR_PROFILES) expect(p.url).toMatch(/^https:\/\/(?!.*twitter\.com)/);
  });
});

describe('the agent guide (public/llms.txt) matches the MCP server', () => {
  const guide = readFileSync(join(__dirname, '../../public/llms.txt'), 'utf8');
  const server = readFileSync(join(__dirname, 'posts-mcp.ts'), 'utf8');
  const tools = [...server.matchAll(/^ {4}name: '([a-z_]+)',$/gm)].map((m) => m[1]);

  it('names every tool the server offers', () => {
    expect(tools.length).toBeGreaterThanOrEqual(9);
    for (const t of tools) expect(guide, t).toContain(`\`${t}\``);
  });
});

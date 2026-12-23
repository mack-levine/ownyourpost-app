import type { MetadataRoute } from 'next';

// What search engines and AI answer engines read about the public site: robots.txt, sitemap.xml and the home page's
// structured data. Pure functions of the site's public address (appOrigin), so the tests need no database.

/** Every path is open to crawlers except the API: the app's own pages send signed-out visitors to /login anyway. */
export function robotsFor(site: string): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: ['/api/'] }],
    sitemap: `${site}/sitemap.xml`,
  };
}

/** Only pages that ask to be indexed. Privacy and Terms join once their text is approved (lib/legal.ts legalFinal). */
export function sitemapFor(site: string, legalReady: boolean): MetadataRoute.Sitemap {
  const pages: MetadataRoute.Sitemap = [{ url: `${site}/`, changeFrequency: 'weekly', priority: 1 }];
  if (legalReady) pages.push({ url: `${site}/privacy`, changeFrequency: 'yearly', priority: 0.2 }, { url: `${site}/terms`, changeFrequency: 'yearly', priority: 0.2 });
  return pages;
}

/**
 * Mack's own profiles. The home page shows every one of them ("Hey, I'm Mack") and its structured data lists the same
 * ones as the author's sameAs, so the two can't disagree. They are Mack's, not the product's, so they go on the Person.
 */
export const AUTHOR_PROFILES = [
  { platform: 'youtube', url: 'https://www.youtube.com/@macklevinebuilds' },
  { platform: 'linkedin', url: 'https://www.linkedin.com/in/mack-levine/' },
  { platform: 'x', url: 'https://x.com/Mack_Levine_' },
  { platform: 'bluesky', url: 'https://bsky.app/profile/mackbuilds.bsky.social' },
  { platform: 'threads', url: 'https://www.threads.com/@mack_levine' },
];

/**
 * schema.org facts for the home page, so search and AI answers can say what the product is, who makes it and what it
 * costs. Only facts the page itself states: free while new (FAQ), open source AGPL-3.0, made by Mack Levine.
 */
export function homeJsonLd(o: { name: string; site: string; description: string; sourceUrl: string }): string {
  const graph = {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'WebSite', '@id': `${o.site}/#website`, url: `${o.site}/`, name: o.name, description: o.description },
      {
        '@type': 'SoftwareApplication',
        '@id': `${o.site}/#app`,
        name: o.name,
        url: `${o.site}/`,
        description: o.description,
        applicationCategory: 'BusinessApplication',
        applicationSubCategory: 'Social media scheduler',
        operatingSystem: 'Web',
        image: `${o.site}/og.png`,
        license: 'https://www.gnu.org/licenses/agpl-3.0.html',
        isAccessibleForFree: true,
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        codeRepository: o.sourceUrl,
        author: { '@type': 'Person', name: 'Mack Levine', sameAs: AUTHOR_PROFILES.map((p) => p.url) },
      },
    ],
  };
  // "<" escaped so text in the JSON can never close the <script> tag it sits in.
  return JSON.stringify(graph).replace(/</g, '\\u003c');
}

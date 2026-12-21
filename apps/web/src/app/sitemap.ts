import type { MetadataRoute } from 'next';
import { brand } from '@/lib/brand';
import { sitemapFor } from '@/lib/discovery';
import { legalFinal } from '@/lib/legal';
import { appOrigin } from '@/lib/platform-apps';

// /sitemap.xml. Public without sign-in (proxy.ts PUBLIC_EXACT). Lists only pages that allow indexing.
export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  return sitemapFor(await appOrigin().catch(() => brand().origin), legalFinal());
}

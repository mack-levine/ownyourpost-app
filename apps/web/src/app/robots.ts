import type { MetadataRoute } from 'next';
import { brand } from '@/lib/brand';
import { robotsFor } from '@/lib/discovery';
import { appOrigin } from '@/lib/platform-apps';

// /robots.txt. Public without sign-in (proxy.ts PUBLIC_EXACT); before this it redirected to /login, so crawlers got no rules or sitemap.
// The site's public address (engine_config app_url), not this deployment's, because live deploys are preview builds aliased to the domain.
export const dynamic = 'force-dynamic';

export default async function robots(): Promise<MetadataRoute.Robots> {
  return robotsFor(await appOrigin().catch(() => brand().origin));
}

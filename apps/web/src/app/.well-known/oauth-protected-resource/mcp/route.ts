import { protectedResourceMetadata } from '@/lib/oauth-metadata';

// Named in the 401 that /mcp sends, so an app can find where to sign the person in (lib/oauth-metadata.ts).
export const dynamic = 'force-dynamic';
export const GET = (request: Request) => protectedResourceMetadata(request.url, '/mcp');

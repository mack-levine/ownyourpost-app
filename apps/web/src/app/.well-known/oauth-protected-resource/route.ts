import { protectedResourceMetadata } from '@/lib/oauth-metadata';

// The site-wide copy, for apps that look here before reading /mcp's 401 (lib/oauth-metadata.ts).
export const dynamic = 'force-dynamic';
export const GET = (request: Request) => protectedResourceMetadata(request.url, '/mcp');

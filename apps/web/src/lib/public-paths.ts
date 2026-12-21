// Which paths signed-out visitors can open without being sent to /login (proxy.ts). Kept apart from proxy.ts so it can be tested.

// /api/notify, /api/publish, /api/results and /api/rss are called by Supabase's scheduler and each check the scheduler's own secret itself.
// /api/connect/<threads, instagram, facebook>/removed are called by Meta and check Meta's signature themselves.
// /api/desk/media is called by the daily desk on the owner's PC and checks the desk's key itself.
// /api/feed/schedule is the read-only schedule feed for outside helpers and checks its own key.
// /api/mcp/studio is for agents and checks its own bearer token (lib/studio-mcp.ts).
// /mcp is the posting MCP server for agents and checks the public API key on every message (lib/posts-mcp.ts).
// /api/v1/ is the public API and checks its own key (lib/api-v1.ts, migration 0042).
// /api/webhooks/deliver is called by Supabase's scheduler and checks the runner secret itself.
// /api/webhooks/instagram-replies is called by Meta and checks Meta's signature; /api/replies/worker checks its own key.
//   Both answer 404 unless REPLIES_NATIVE=on (docs/platforms/instagram-replies.md).
// /.well-known/ holds files that other services read without signing in (OAuth discovery, MCP registry proof).
// Icons, fonts and the manifest are fetched by the browser without the session.
const PUBLIC_PATHS = ['/login', '/waitlist', '/auth/', '/privacy', '/terms', '/api/notify', '/api/publish', '/api/results', '/api/rss', '/api/connect/threads/removed', '/api/connect/instagram/removed', '/api/connect/facebook/removed', '/api/desk/media', '/api/desk/video', '/api/feed/schedule', '/api/mcp/studio', '/api/v1/', '/api/webhooks/deliver', '/api/webhooks/instagram-replies', '/api/replies/worker', '/api/media/tiktok', '/sw.js', '/manifest.webmanifest', '/icon', '/fonts/', '/.well-known/'];
// Exact match only. startsWith('/') would make the whole site public.
// /llms.txt is the guide for agents (public/llms.txt). /og.png is the share-preview picture (app/og.png/route.tsx).
// /robots.txt and /sitemap.xml are for search and AI crawlers (app/robots.ts, app/sitemap.ts).
const PUBLIC_EXACT = new Set(['/', '/mcp', '/logo.svg', '/llms.txt', '/og.png', '/robots.txt', '/sitemap.xml']);

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_EXACT.has(pathname) || PUBLIC_PATHS.some((p) => pathname.startsWith(p));
}

import { apiDeps } from '@/lib/api-server';
import { verifyOAuthToken } from '@/lib/oauth-token';
import { handlePostsMcp } from '@/lib/posts-mcp';

// POST /mcp: the posting MCP server for agents. Same key and rules as the public API (lib/posts-mcp.ts, docs/api.md).
// It takes a pasted key or an OAuth token from an app a person connected on /oauth/consent (migration 0046).
export const dynamic = 'force-dynamic';

export const POST = (request: Request) => handlePostsMcp(request, { ...apiDeps(true), verifyToken: verifyOAuthToken });

// No server-sent stream: every answer comes back on the POST.
const notAllowed = () => new Response(null, { status: 405, headers: { allow: 'POST', 'cache-control': 'no-store' } });
export const GET = notAllowed;
export const DELETE = notAllowed;

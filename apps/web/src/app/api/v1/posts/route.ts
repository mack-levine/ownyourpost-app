import { createPost, listPosts } from '@/lib/api-v1';
import { apiDeps } from '@/lib/api-server';

// GET /api/v1/posts?from=&to=: posts in a window. POST /api/v1/posts: a draft, or a post that waits for approval.
export const dynamic = 'force-dynamic';

export const GET = (request: Request) => listPosts(request, apiDeps());
export const POST = (request: Request) => createPost(request, apiDeps());

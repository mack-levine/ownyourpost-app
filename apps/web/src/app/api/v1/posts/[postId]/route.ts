import { getPost } from '@/lib/api-v1';
import { apiDeps } from '@/lib/api-server';

// GET /api/v1/posts/{postId}: one post, with each account's status and live link.
export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: RouteContext<'/api/v1/posts/[postId]'>) {
  return getPost(request, apiDeps(), (await params).postId);
}

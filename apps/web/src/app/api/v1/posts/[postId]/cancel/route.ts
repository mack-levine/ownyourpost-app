import { cancelPost } from '@/lib/api-v1';
import { apiDeps } from '@/lib/api-server';

// POST /api/v1/posts/{postId}/cancel: cancels what is still waiting on a post. Nothing that went out is touched.
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: RouteContext<'/api/v1/posts/[postId]/cancel'>) {
  return cancelPost(request, apiDeps(), (await params).postId);
}

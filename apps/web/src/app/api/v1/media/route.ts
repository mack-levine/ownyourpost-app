import { uploadMedia } from '@/lib/api-v1';
import { apiDeps } from '@/lib/api-server';

// POST /api/v1/media?alt=: one JPEG or PNG as the body, up to 4,000,000 bytes, added to the business's library.
export const dynamic = 'force-dynamic';

export const POST = (request: Request) => uploadMedia(request, apiDeps(true));

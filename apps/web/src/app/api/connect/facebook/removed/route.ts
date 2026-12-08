import { metaRemoved, metaRemovedStatus } from '@/lib/meta-removed';

// Called by Meta, with a signed request (lib/meta-removed.ts).
export const dynamic = 'force-dynamic';

export const POST = (request: Request) => metaRemoved(request, 'facebook');
export const GET = () => metaRemovedStatus('facebook');

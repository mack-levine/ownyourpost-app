import { listAccounts } from '@/lib/api-v1';
import { apiDeps } from '@/lib/api-server';

// GET /api/v1/accounts: the business's connected accounts (docs/api.md).
export const dynamic = 'force-dynamic';

export const GET = (request: Request) => listAccounts(request, apiDeps());

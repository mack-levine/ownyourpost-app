import { mcpAdvertise, rpcError, type JsonRpc } from '@sentstamp/slideshow';
import { actorForToken, callStudioTool, toolMessage } from '@/lib/studio-mcp';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const actor = await actorForToken(request.headers.get('authorization'));
  if (!actor) return Response.json(rpcError(null, 'Missing or unknown agent token.'), { status: 401 });
  const message = await request.json().catch(() => null) as JsonRpc | null;
  if (!message || typeof message !== 'object') return Response.json(rpcError(null, 'Expected a JSON-RPC body.'), { status: 400 });
  const advertised = mcpAdvertise(message);
  if (advertised.handled) return Response.json(advertised.body);
  try {
    const payload = await callStudioTool(actor, advertised.name, advertised.args);
    return Response.json(toolMessage(message.id, payload));
  } catch (e) {
    return Response.json(rpcError(message.id, e instanceof Error ? e.message : 'The tool failed.'));
  }
}

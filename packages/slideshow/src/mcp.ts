// Tool list for the Slideshow Studio agent endpoint. The web route checks the token and runs the tools.

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const obj = (properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> =>
  ({ type: 'object', properties, required, additionalProperties: false });

export const STUDIO_TOOLS: readonly McpTool[] = [
  {
    name: 'studio_research',
    description: 'Search public TikTok photo posts and Pinterest pins for this business. Requires the business research opt-in. Returns ranked posts and repeated asks from comments.',
    inputSchema: obj({
      keywords: { type: 'array', items: { type: 'string' } },
      hashtags: { type: 'array', items: { type: 'string' } },
      accounts: { type: 'array', items: { type: 'string' } },
    }),
  },
  {
    name: 'studio_generate',
    description: 'Write a slideshow from a format id (see studio_formats) in the business voice.',
    inputSchema: obj({
      formatId: { type: 'string' },
      angle: { type: 'string' },
      aspect: { type: 'string', enum: ['9:16', '4:5'] },
    }, ['formatId']),
  },
  {
    name: 'studio_formats',
    description: 'List format ids. Optional niche filter.',
    inputSchema: obj({ niche: { type: 'string' }, query: { type: 'string' } }),
  },
  {
    name: 'studio_get',
    description: 'Read one slideshow, including slide ids and text.',
    inputSchema: obj({ slideshowId: { type: 'string' } }, ['slideshowId']),
  },
  {
    name: 'studio_edit',
    description: 'Replace the text of slides, and optionally the caption, on a draft slideshow. Each item is { id, text }. Fill a [Fill in: ...] blank only with a fact the owner gave. Send the revision studio_get returned; the edit is refused if the slideshow changed since.',
    inputSchema: obj({
      slideshowId: { type: 'string' },
      revision: { type: 'integer' },
      caption: { type: 'string' },
      slides: { type: 'array', items: obj({ id: { type: 'string' }, text: { type: 'string' } }, ['id', 'text']) },
    }, ['slideshowId', 'revision', 'slides']),
  },
  {
    name: 'studio_export',
    description: 'Draw the saved slideshow to a zip of JPEGs and return it as base64.',
    inputSchema: obj({ slideshowId: { type: 'string' } }, ['slideshowId']),
  },
  {
    name: 'studio_schedule',
    description: 'Put a saved slideshow on the calendar for a person to finish. On a hand-posted account, mode reminder with date and time sets a reminder. On an account Own Your Post publishes to itself it is saved as an undated draft that a person schedules and approves. TikTok accounts that post from Own Your Post are scheduled in the app.',
    inputSchema: obj({
      slideshowId: { type: 'string' },
      accountId: { type: 'string' },
      date: { type: 'string' },
      time: { type: 'string' },
      mode: { type: 'string', enum: ['reminder', 'draft'] },
    }, ['slideshowId', 'accountId']),
  },
];

export interface JsonRpc {
  jsonrpc?: string;
  id?: unknown;
  method?: string;
  params?: unknown;
}

export function rpcResult(id: unknown, result: unknown) {
  return { jsonrpc: '2.0', id: id ?? null, result };
}

export function rpcError(id: unknown, message: string, code = -32000) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message } };
}

/** initialize and tools/list. tools/call is handled by the server, which knows the business. */
export function mcpAdvertise(message: JsonRpc): { handled: true; body: unknown } | { handled: false; name: string; args: Record<string, unknown> } {
  const method = message.method ?? '';
  if (method === 'initialize') {
    return { handled: true, body: rpcResult(message.id, { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'sentstamp-slideshow', version: '1' } }) };
  }
  if (method === 'notifications/initialized' || method === 'initialized') {
    return { handled: true, body: rpcResult(message.id, {}) };
  }
  if (method === 'tools/list') {
    return { handled: true, body: rpcResult(message.id, { tools: STUDIO_TOOLS }) };
  }
  if (method === 'tools/call') {
    const params = message.params && typeof message.params === 'object' ? message.params as { name?: unknown; arguments?: unknown } : {};
    const name = typeof params.name === 'string' ? params.name : '';
    const args = params.arguments && typeof params.arguments === 'object' ? params.arguments as Record<string, unknown> : {};
    if (!STUDIO_TOOLS.some((t) => t.name === name)) {
      return { handled: true, body: rpcError(message.id, `Unknown tool ${name}`) };
    }
    return { handled: false, name, args };
  }
  return { handled: true, body: rpcError(message.id, `Unsupported method ${method}`, -32601) };
}

import type { Aspect, ImageGenProvider, StockPhoto, StockProvider, TextProvider, TextRequest } from './types.ts';

type FetchFn = typeof fetch;

async function readError(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  return text.replace(/\s+/g, ' ').slice(0, 180);
}

export function anthropicText(opts: { apiKey: string; model?: string; fetch?: FetchFn }): TextProvider {
  // Claude Opus 5.5 by default; ANTHROPIC_MODEL overrides it. Thinking is always on for this model, so
  // max_tokens leaves room for it on top of the slides. A declined request is retried on the model
  // Anthropic picks for that kind of decline (server-side fallbacks, beta).
  const model = opts.model || process.env.ANTHROPIC_MODEL || 'claude-opus-5-5';
  const http = opts.fetch ?? fetch;
  return {
    id: 'anthropic',
    async complete(req: TextRequest): Promise<string> {
      const content = [
        ...(req.images ?? []).map((img) => ({
          type: 'image',
          source: { type: 'base64', media_type: img.mediaType, data: img.base64 },
        })),
        { type: 'text', text: req.user },
      ];
      const res = await http('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': opts.apiKey,
          'anthropic-version': '2023-06-01',
          'anthropic-beta': 'server-side-fallback-2026-07-01',
        },
        body: JSON.stringify({ model, max_tokens: 16000, fallbacks: 'default', system: req.system, messages: [{ role: 'user', content }] }),
      });
      if (!res.ok) throw new Error(`Text model refused the request (${res.status}). ${await readError(res)}`);
      const body = await res.json() as { stop_reason?: string; content?: { type?: string; text?: string }[] };
      if (body.stop_reason === 'refusal') throw new Error('The text model declined to write this one. Try a different angle or format.');
      if (body.stop_reason === 'max_tokens') throw new Error('The text model ran out of room before finishing. Try again.');
      const text = (body.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n').trim();
      if (!text) throw new Error('Text model returned an empty reply.');
      return text;
    },
  };
}

interface UnsplashHit { urls?: { regular?: string; small?: string }; user?: { name?: string }; width?: number; height?: number; alt_description?: string }

export function unsplashStock(opts: { accessKey: string; fetch?: FetchFn }): StockProvider {
  const http = opts.fetch ?? fetch;
  return {
    id: 'unsplash',
    async search(query: string, count: number): Promise<StockPhoto[]> {
      const u = new URL('https://api.unsplash.com/search/photos');
      u.searchParams.set('query', query);
      u.searchParams.set('per_page', String(Math.min(12, Math.max(1, count))));
      u.searchParams.set('content_filter', 'high');
      const res = await http(u, { headers: { authorization: `Client-ID ${opts.accessKey}`, 'accept-version': 'v1' } });
      if (!res.ok) throw new Error(`Unsplash refused the search (${res.status}).`);
      const body = await res.json() as { results?: UnsplashHit[] };
      return (body.results ?? []).flatMap((hit) => {
        const url = hit.urls?.regular;
        if (!url || !hit.user?.name) return [];
        return [{
          source: 'unsplash' as const,
          url,
          thumbUrl: hit.urls?.small || url,
          credit: `Photo: ${hit.user.name} / Unsplash`,
          width: hit.width ?? 0,
          height: hit.height ?? 0,
        }];
      });
    },
  };
}

interface PexelsHit { src?: { large?: string; medium?: string }; photographer?: string; width?: number; height?: number }

export function pexelsStock(opts: { apiKey: string; fetch?: FetchFn }): StockProvider {
  const http = opts.fetch ?? fetch;
  return {
    id: 'pexels',
    async search(query: string, count: number): Promise<StockPhoto[]> {
      const u = new URL('https://api.pexels.com/v1/search');
      u.searchParams.set('query', query);
      u.searchParams.set('per_page', String(Math.min(12, Math.max(1, count))));
      const res = await http(u, { headers: { authorization: opts.apiKey } });
      if (!res.ok) throw new Error(`Pexels refused the search (${res.status}).`);
      const body = await res.json() as { photos?: PexelsHit[] };
      return (body.photos ?? []).flatMap((hit) => {
        const url = hit.src?.large;
        if (!url || !hit.photographer) return [];
        return [{
          source: 'pexels' as const,
          url,
          thumbUrl: hit.src?.medium || url,
          credit: `Photo: ${hit.photographer} / Pexels`,
          width: hit.width ?? 0,
          height: hit.height ?? 0,
        }];
      });
    },
  };
}

export function openAiImages(opts: { apiKey: string; model?: string; fetch?: FetchFn }): ImageGenProvider {
  const model = opts.model || process.env.OPENAI_IMAGE_MODEL || 'gpt-image-1';
  const http = opts.fetch ?? fetch;
  return {
    id: 'openai',
    async edit(source: Uint8Array, mime: string, prompt: string, aspect: Aspect): Promise<{ bytes: Uint8Array; mime: string }> {
      const form = new FormData();
      form.set('model', model);
      form.set('prompt', prompt);
      form.set('size', aspect === '9:16' ? '1024x1536' : '1024x1024');
      form.set('image', new Blob([Buffer.from(source)], { type: mime || 'image/png' }), 'slide.png');
      const res = await http('https://api.openai.com/v1/images/edits', {
        method: 'POST',
        headers: { authorization: `Bearer ${opts.apiKey}` },
        body: form,
      });
      if (!res.ok) throw new Error(`Picture edit refused the request (${res.status}). ${await readError(res)}`);
      const body = await res.json() as { data?: { b64_json?: string }[] };
      const b64 = body.data?.[0]?.b64_json;
      if (!b64) throw new Error('Picture edit returned no picture.');
      return { bytes: Buffer.from(b64, 'base64'), mime: 'image/png' };
    },
    async generate(prompt: string, aspect: Aspect): Promise<{ bytes: Uint8Array; mime: string }> {
      const size = aspect === '9:16' ? '1024x1536' : '1024x1024';
      const res = await http('https://api.openai.com/v1/images/generations', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
        body: JSON.stringify({ model, prompt, size, n: 1, output_format: 'jpeg' }),
      });
      if (!res.ok) throw new Error(`Picture model refused the request (${res.status}). ${await readError(res)}`);
      const body = await res.json() as { data?: { b64_json?: string; url?: string }[] };
      const first = body.data?.[0];
      if (first?.b64_json) return { bytes: Buffer.from(first.b64_json, 'base64'), mime: 'image/jpeg' };
      if (first?.url) {
        const img = await http(first.url);
        if (!img.ok) throw new Error('Picture model returned a file that could not be read.');
        return { bytes: new Uint8Array(await img.arrayBuffer()), mime: img.headers.get('content-type') || 'image/png' };
      }
      throw new Error('Picture model returned no picture.');
    },
  };
}

export interface ProviderSet {
  text: TextProvider | null;
  stock: StockProvider | null;
  images: ImageGenProvider | null;
}

/** Which providers the process can use. Missing keys mean that source is skipped, not invented. */
export function geminiText(opts: { apiKey: string; model?: string; fetch?: FetchFn }): TextProvider {
  const model = opts.model || process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const http = opts.fetch ?? fetch;
  return {
    id: 'gemini',
    async complete(req: TextRequest): Promise<string> {
      const res = await http(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': opts.apiKey },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: req.system }] },
          contents: [{ role: 'user', parts: [{ text: req.user }] }],
        }),
      });
      if (!res.ok) throw new Error(`Text model refused the request (${res.status}). ${await readError(res)}`);
      const body = await res.json() as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
      const text = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('\n').trim() ?? '';
      if (!text) throw new Error('Text model returned an empty reply.');
      return text;
    },
  };
}

export function providersFromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl?: FetchFn): ProviderSet {
  const f = fetchImpl ? { fetch: fetchImpl } : {};
  return {
    text: env.ANTHROPIC_API_KEY ? anthropicText({ apiKey: env.ANTHROPIC_API_KEY, ...(env.ANTHROPIC_MODEL ? { model: env.ANTHROPIC_MODEL } : {}), ...f }) : null,
    stock: env.UNSPLASH_ACCESS_KEY
      ? unsplashStock({ accessKey: env.UNSPLASH_ACCESS_KEY, ...f })
      : env.PEXELS_API_KEY
        ? pexelsStock({ apiKey: env.PEXELS_API_KEY, ...f })
        : null,
    images: env.OPENAI_API_KEY ? openAiImages({ apiKey: env.OPENAI_API_KEY, ...(env.OPENAI_IMAGE_MODEL ? { model: env.OPENAI_IMAGE_MODEL } : {}), ...f }) : null,
  };
}

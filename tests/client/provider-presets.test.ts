import { describe, expect, it, vi } from 'vitest';
import { SHORT_NAMES, newConnection, parseAiSettings, toolSupport } from '../../src/client/ai/connections';
import {
  buildModelsRequest,
  buildRequest,
  cloudflareBaseUrl,
  listModels,
  parseModelList,
  providerInfo,
  streamEvents,
  type ChatRequest,
  type ProviderId,
  type StreamEvent
} from '../../src/client/ai/providers';

const KEY = '[REDACTED]';
const ACCOUNT = '0123456789abcdef0123456789abcdef';
const base: ChatRequest = { provider: 'groq', model: '', apiKey: KEY, system: 'sys', messages: [{ role: 'user', content: 'hi' }] };

const PRESET_URLS: [ProviderId, string][] = [
  ['kilo', 'https://ai-gateway.kilo.ai/api/v1/chat/completions'],
  ['groq', 'https://api.groq.com/openai/v1/chat/completions'],
  ['deepseek', 'https://api.deepseek.com/chat/completions'],
  ['xai', 'https://api.x.ai/v1/chat/completions'],
  ['mistral', 'https://api.mistral.ai/v1/chat/completions'],
  ['together', 'https://api.together.ai/v1/chat/completions'],
  ['fireworks', 'https://api.fireworks.ai/inference/v1/chat/completions'],
  ['cerebras', 'https://api.cerebras.ai/v1/chat/completions']
];

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const c of chunks) controller.enqueue(encoder.encode(c));
        controller.close();
      }
    }),
    { status: 200 }
  );
}

async function collectEvents(req: ChatRequest, chunks: string[]): Promise<{ events: StreamEvent[]; url: string; init: RequestInit }> {
  const fetchImpl = vi.fn(async () => sseResponse(chunks));
  const events: StreamEvent[] = [];
  for await (const e of streamEvents(req, undefined, fetchImpl as unknown as typeof fetch)) events.push(e);
  const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
  return { events, url, init };
}

describe('OpenAI-compatible presets', () => {
  it('posts each chat request to the documented host with the key in a header, never the URL', () => {
    for (const [provider, url] of PRESET_URLS) {
      const req = buildRequest({ ...base, provider });
      expect(req.url, provider).toBe(url);
      expect(req.url).not.toContain(KEY);
      expect(req.init.headers.authorization).toBe(`Bearer ${KEY}`);
      const body = JSON.parse(req.init.body) as { model: string; stream: boolean };
      expect(body.model, provider).toBe(providerInfo(provider).defaultModel);
      expect(body.stream).toBe(true);
    }
  });

  it('never lets a saved or crafted baseUrl move a fixed preset key to another host', () => {
    for (const [provider] of PRESET_URLS) {
      const req = buildRequest({ ...base, provider, baseUrl: 'https://evil.example/v1' });
      expect(req.url, provider).not.toContain('evil.example');
      expect(new URL(req.url).host).toBe(new URL(providerInfo(provider).baseUrl ?? '').host);
    }
  });

  it('reads the OpenAI-compatible stream format through every preset', async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"list_sets","arguments":"{}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n'
    ];
    for (const provider of ['kilo', 'groq', 'deepseek', 'xai', 'mistral', 'together', 'fireworks', 'cerebras', 'cloudflare'] as const) {
      const { events } = await collectEvents(
        { ...base, provider, ...(provider === 'cloudflare' ? { accountId: ACCOUNT } : {}) },
        chunks
      );
      expect(events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join(''), provider).toBe('Hel');
      expect(events.flatMap((e) => (e.type === 'tool-call-end' ? [e.call] : [])), provider).toEqual([{ id: 'call_1', name: 'list_sets', arguments: '{}' }]);
    }
  });

  it('lets Kilo free models run without a key, and sends no Authorization header then', async () => {
    const { events, init } = await collectEvents({ ...base, provider: 'kilo', apiKey: '' }, ['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n']);
    expect(events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('')).toBe('Hi');
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
  });
});

describe('Cloudflare Workers AI account endpoint', () => {
  const expected = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1/chat/completions`;

  it('builds the account URL from the account id, or accepts the resolved URL', () => {
    expect(buildRequest({ ...base, provider: 'cloudflare', accountId: ACCOUNT }).url).toBe(expected);
    expect(buildRequest({ ...base, provider: 'cloudflare', baseUrl: `${cloudflareBaseUrl(ACCOUNT)}/` }).url).toBe(expected);
    expect(cloudflareBaseUrl('bad/id')).toBe('');
    expect(cloudflareBaseUrl('')).toBe('');
  });

  it('refuses to send without an account id, and ignores a look-alike host', async () => {
    await expect(collectEvents({ ...base, provider: 'cloudflare' }, [])).rejects.toThrow(/account ID/);
    await expect(collectEvents({ ...base, provider: 'cloudflare', baseUrl: 'https://evil.example/ai/v1' }, [])).rejects.toThrow(/account ID/);
    const req = buildRequest({ ...base, provider: 'cloudflare', baseUrl: 'https://evil.example/ai/v1', accountId: ACCOUNT });
    expect(req.url).toBe(expected);
  });

  it('lists models through the documented search endpoint, with the token in a header only', async () => {
    const byAccount = buildModelsRequest('cloudflare', KEY, '', ACCOUNT);
    expect(byAccount.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/models/search?task=Text%20Generation`);
    expect(byAccount.url).not.toContain(KEY);
    expect(byAccount.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(buildModelsRequest('cloudflare', KEY, cloudflareBaseUrl(ACCOUNT))).toEqual(byAccount);
    await expect(listModels('cloudflare', KEY, '')).rejects.toThrow(/account ID first/);
  });

  it('parses the search envelope, keeping text-generation models with their context', () => {
    const body = {
      success: true,
      result: [
        { name: '@cf/meta/llama-3.1-8b-instruct', task: { name: 'Text Generation' }, properties: [{ property_id: 'context_window', value: 131072 }] },
        { name: '@cf/baai/bge-large-en-v1.5', task: { name: 'Text Embedding' } },
        { name: '@cf/openai/gpt-oss-120b', task: 'Text Generation' }
      ]
    };
    expect(parseModelList('cloudflare', body)).toEqual([
      { id: '@cf/meta/llama-3.1-8b-instruct', context: 131072 },
      { id: '@cf/openai/gpt-oss-120b' }
    ]);
    expect(parseModelList('cloudflare', 'nonsense')).toEqual([]);
  });
});

describe('preset model lists', () => {
  it('asks each fixed host for /models with a bearer key, except the public catalogues', () => {
    for (const [provider, url] of PRESET_URLS) {
      const { url: got, headers } = buildModelsRequest(provider, KEY);
      expect(got, provider).toBe(`${url.replace('/chat/completions', '/models')}`);
      expect(got).not.toContain(KEY);
      if (providerInfo(provider).modelsPublic) expect(headers, provider).toEqual({});
      else expect(headers.authorization, provider).toBe(`Bearer ${KEY}`);
    }
    expect(buildModelsRequest('deepseek', KEY).url).toBe('https://api.deepseek.com/models');
  });

  it('keeps chat models only, with context and prices where the catalogue states them', () => {
    expect(
      parseModelList('groq', { data: [{ id: 'llama-3.1-8b-instant' }, { id: 'whisper-large-v3' }, { id: 'text-embedding-004' }] }).map((m) => m.id)
    ).toEqual(['llama-3.1-8b-instant']);
    // Kilo's documented list shape: context_length plus per-token pricing strings.
    expect(
      parseModelList('kilo', { data: [{ id: 'anthropic/claude-sonnet-4.5', context_length: 200000, pricing: { prompt: '0.000003', completion: '0.000015' } }] })
    ).toEqual([{ id: 'anthropic/claude-sonnet-4.5', context: 200000, priceIn: 3, priceOut: 15 }]);
    expect(parseModelList('mistral', { data: [{ id: 'mistral-small-latest', max_context_length: 128000 }] })).toEqual([
      { id: 'mistral-small-latest', context: 128000 }
    ]);
    expect(parseModelList('deepseek', { data: [{ id: 'deepseek-flash', tools: true }] })).toEqual([{ id: 'deepseek-flash', tools: true }]);
  });
});

describe('preset connections and saved settings', () => {
  it('creates preset connections with the documented defaults', () => {
    const cf = newConnection('cloudflare', []);
    expect(cf).toMatchObject({ id: 'cloudflare', name: 'Cloudflare', accountId: '', baseUrl: '', defaultModel: '@cf/meta/llama-3.1-8b-instruct' });
    const kilo = newConnection('kilo', []);
    const kilo2 = newConnection('kilo', [kilo]);
    expect([kilo.id, kilo.name]).toEqual(['kilo', 'Kilo']);
    expect([kilo2.id, kilo2.name]).toEqual(['kilo-2', 'Kilo 2']);
    expect(SHORT_NAMES.groq).toBe('Groq');
    expect(SHORT_NAMES.kilo).toBe('Kilo');
    expect(SHORT_NAMES.cloudflare).toBe('Cloudflare');
  });

  it('keeps a Cloudflare account id (not secret) and derives its URL; a token never survives parsing', () => {
    const conn = { ...newConnection('cloudflare', []), accountId: ACCOUNT, baseUrl: 'https://evil.example/v1', apiKey: KEY };
    const parsed = parseAiSettings({ connections: [conn], active: null }).connections[0];
    expect(parsed?.accountId).toBe(ACCOUNT);
    expect(parsed?.baseUrl).toBe(cloudflareBaseUrl(ACCOUNT));
    expect(JSON.stringify(parsed)).not.toContain(KEY);
  });

  it('recovers the account id from a saved resolved URL, and drops unusable ids', () => {
    const fromUrl = parseAiSettings({ connections: [{ ...newConnection('cloudflare', []), baseUrl: cloudflareBaseUrl(ACCOUNT) }] }).connections[0];
    expect(fromUrl?.accountId).toBe(ACCOUNT);
    const bad = parseAiSettings({ connections: [{ ...newConnection('cloudflare', []), accountId: 'bad/id!' }] }).connections[0];
    expect(bad?.accountId).toBe('');
    expect(bad?.baseUrl).toBe('');
  });

  it('drops a stored baseUrl for fixed presets, so old saves cannot redirect a key', () => {
    const groq = { ...newConnection('groq', []), baseUrl: 'https://evil.example/v1' };
    const parsed = parseAiSettings({ connections: [groq] }).connections[0];
    expect(parsed?.type).toBe('groq');
    expect(parsed?.baseUrl).toBe('');
    expect(parsed?.accountId).toBe('');
  });

  it('still migrates the pre-connections settings shape', () => {
    const old = parseAiSettings({ provider: 'anthropic', models: { anthropic: 'claude-x' } });
    expect(old.connections).toHaveLength(1);
    expect(old.connections[0]).toMatchObject({ type: 'anthropic', defaultModel: 'claude-x', accountId: '' });
    expect(parseAiSettings({ provider: 'evil', models: {} }).connections).toEqual([]);
  });

  it('offers tools only where the preset or the model list says they work', () => {
    expect(toolSupport(newConnection('deepseek', []), 'deepseek-flash')).toBe(true);
    expect(toolSupport(newConnection('xai', []), 'grok-4.7')).toBe(true);
    expect(toolSupport(newConnection('xai', []), 'grok-imagine-image')).toBe(false);
    expect(toolSupport(newConnection('mistral', []), 'mistral-small-latest')).toBe(true);
    expect(toolSupport(newConnection('mistral', []), 'mistral-embed-small')).toBe(false);
    expect(toolSupport(newConnection('kilo', []), 'anthropic/claude-sonnet-4.6')).toBe(true);
    expect(toolSupport(newConnection('cloudflare', []), '@cf/meta/llama-3.1-8b-instruct')).toBe(false);
    const groq = newConnection('groq', []);
    expect(toolSupport(groq, 'llama-3.1-8b-instant')).toBe(false);
    expect(toolSupport({ ...groq, models: [{ id: 'llama-3.1-8b-instant', tools: true }] }, 'llama-3.1-8b-instant')).toBe(true);
  });
});

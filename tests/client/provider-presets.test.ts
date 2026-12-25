import { describe, expect, it, vi } from 'vitest';
import { SHORT_NAMES, cloudflareBaseUrl, cloudflareParts, newConnection, parseAiSettings, toolSupport } from '../../src/client/ai/connections';
import {
  buildModelsRequest,
  buildRequest,
  listModels,
  parseModelList,
  providerInfo,
  streamEvents,
  type ChatRequest,
  type ProviderId,
  type StreamEvent
} from '../../src/client/ai/providers';

const KEY = '[REDACTED]';
const base: ChatRequest = { provider: 'groq', model: '', apiKey: KEY, system: 'sys', messages: [{ role: 'user', content: 'hi' }] };

const PRESET_URLS: [ProviderId, string][] = [
  ['openrouter', 'https://openrouter.ai/api/v1/chat/completions'],
  ['groq', 'https://api.groq.com/openai/v1/chat/completions'],
  ['deepseek', 'https://api.deepseek.com/chat/completions'],
  ['xai', 'https://api.x.ai/v1/chat/completions'],
  ['mistral', 'https://api.mistral.ai/v1/chat/completions'],
  ['together', 'https://api.together.ai/v1/chat/completions'],
  ['fireworks', 'https://api.fireworks.ai/inference/v1/chat/completions'],
  ['cerebras', 'https://api.cerebras.ai/v1/chat/completions'],
  ['cohere', 'https://api.cohere.ai/compatibility/v1/chat/completions'],
  ['requesty', 'https://router.requesty.ai/v1/chat/completions'],
  ['kilo', 'https://ai-gateway.kilo.ai/api/v1/chat/completions'],
  ['pollinations', 'https://text.pollinations.ai/openai/chat/completions']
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

  it('uses defaults that are current serverless catalogue models', () => {
    expect(providerInfo('groq').defaultModel).toBe('openai/gpt-oss-20b');
    expect(providerInfo('together').defaultModel).toBe('Qwen/Qwen3.5-9B');
    expect(providerInfo('cerebras').defaultModel).toBe('qwen-3.8-27b');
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
    for (const provider of ['groq', 'deepseek', 'xai', 'mistral', 'together', 'fireworks', 'cerebras'] as const) {
      const { events } = await collectEvents({ ...base, provider }, chunks);
      expect(events.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join(''), provider).toBe('Hel');
      expect(events.flatMap((e) => (e.type === 'tool-call-end' ? [e.call] : [])), provider).toEqual([{ id: 'call_1', name: 'list_sets', arguments: '{}' }]);
    }
  });

  it('says an unreachable fixed provider may not allow direct browser requests', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const iter = streamEvents({ ...base, provider: 'groq' }, undefined, fetchImpl as unknown as typeof fetch, async () => {});
    await expect(iter.next()).rejects.toThrow(/allows direct browser requests/);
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
    expect(parseModelList('groq', { data: [{ id: 'openai/gpt-oss-20b' }, { id: 'whisper-large-v3' }, { id: 'text-embedding-004' }] }).map((m) => m.id)).toEqual([
      'openai/gpt-oss-20b'
    ]);
    expect(
      parseModelList('openrouter', {
        data: [{ id: 'anthropic/claude-sonnet-4.5', context_length: 200000, pricing: { prompt: '0.000003', completion: '0.000015' } }]
      })
    ).toEqual([{ id: 'anthropic/claude-sonnet-4.5', context: 200000, priceIn: 3, priceOut: 15 }]);
    expect(parseModelList('mistral', { data: [{ id: 'mistral-small-latest', max_context_length: 128000 }] })).toEqual([
      { id: 'mistral-small-latest', context: 128000 }
    ]);
    expect(parseModelList('deepseek', { data: [{ id: 'deepseek-flash', tools: true }] })).toEqual([{ id: 'deepseek-flash', tools: true }]);
  });

  it('keeps the custom server address for model loading and reports fetch failures readably', async () => {
    expect(buildModelsRequest('custom', KEY, 'http://localhost:11434/v1')).toEqual({
      url: 'http://localhost:11434/v1/models',
      headers: { authorization: `Bearer ${KEY}` }
    });
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(listModels('custom', KEY, 'http://localhost:11434/v1', undefined, fetchImpl as unknown as typeof fetch)).rejects.toThrow(
      /allows requests from this site/
    );
  });
});

describe('preset connections and saved settings', () => {
  it('creates preset connections with the documented defaults', () => {
    expect(newConnection('groq', [])).toMatchObject({ id: 'groq', name: 'Groq', baseUrl: '', defaultModel: 'openai/gpt-oss-20b' });
    expect(newConnection('together', [])).toMatchObject({ id: 'together', name: 'Together', defaultModel: 'Qwen/Qwen3.5-9B' });
    expect(newConnection('cerebras', [])).toMatchObject({ id: 'cerebras', name: 'Cerebras', defaultModel: 'qwen-3.8-27b' });
    const groq2 = newConnection('groq', [newConnection('groq', [])]);
    expect([groq2.id, groq2.name]).toEqual(['groq-2', 'Groq 2']);
    expect(SHORT_NAMES.groq).toBe('Groq');
    expect(SHORT_NAMES.cerebras).toBe('Cerebras');
  });

  it('drops a stored baseUrl for fixed presets, so old saves cannot redirect a key', () => {
    const groq = { ...newConnection('groq', []), baseUrl: 'https://evil.example/v1' };
    const parsed = parseAiSettings({ connections: [groq] }).connections[0];
    expect(parsed?.type).toBe('groq');
    expect(parsed?.baseUrl).toBe('');
  });

  it('drops connections whose provider is no longer a browser-reachable preset', () => {
    const retired = [{ ...newConnection('groq', []), id: 'llm7', type: 'llm7' }];
    expect(parseAiSettings({ connections: retired }).connections).toEqual([]);
  });

  it('still migrates the pre-connections settings shape', () => {
    const old = parseAiSettings({ provider: 'anthropic', models: { anthropic: 'claude-x' } });
    expect(old.connections).toHaveLength(1);
    expect(old.connections[0]).toMatchObject({ type: 'anthropic', defaultModel: 'claude-x', baseUrl: '' });
    expect(parseAiSettings({ provider: 'evil', models: {} }).connections).toEqual([]);
  });

  it('offers tools only where the preset or the model list says they work', () => {
    expect(toolSupport(newConnection('deepseek', []), 'deepseek-flash')).toBe(true);
    expect(toolSupport(newConnection('xai', []), 'grok-4.7')).toBe(true);
    expect(toolSupport(newConnection('xai', []), 'grok-imagine-image')).toBe(false);
    expect(toolSupport(newConnection('mistral', []), 'mistral-small-latest')).toBe(true);
    expect(toolSupport(newConnection('mistral', []), 'mistral-embed-small')).toBe(false);
    const groq = newConnection('groq', []);
    expect(toolSupport(groq, 'openai/gpt-oss-20b')).toBe(true);
    expect(toolSupport({ ...groq, models: [{ id: 'openai/gpt-oss-20b', tools: true }] }, 'openai/gpt-oss-20b')).toBe(true);
    // The documented tool-calling families of the other OpenAI-compatible
    // presets get tools without a model-list load; everything else waits
    // for the list to report it (the security model never sends blind).
    expect(toolSupport(newConnection('groq', []), 'llama-3.3-70b-versatile')).toBe(true);
    expect(toolSupport(newConnection('groq', []), 'llama3-8b-8192')).toBe(false);
    expect(toolSupport(newConnection('together', []), providerInfo('together').defaultModel)).toBe(true);
    expect(toolSupport(newConnection('together', []), 'meta-llama/Llama-3.1-8B-Instruct-Turbo')).toBe(true);
    expect(toolSupport(newConnection('together', []), 'togethercomputer/m2-bert-80M-32k-retrieval')).toBe(false);
    expect(toolSupport(newConnection('fireworks', []), providerInfo('fireworks').defaultModel)).toBe(true);
    expect(toolSupport(newConnection('fireworks', []), 'accounts/fireworks/models/llama-v3p1-8b-instruct')).toBe(true);
    expect(toolSupport(newConnection('fireworks', []), 'accounts/fireworks/models/llama-v2-70b-chat')).toBe(false);
    expect(toolSupport(newConnection('cerebras', []), providerInfo('cerebras').defaultModel)).toBe(true);
    expect(toolSupport(newConnection('cerebras', []), 'llama3.1-8b')).toBe(true);
    expect(toolSupport(newConnection('cerebras', []), 'llama2-70b')).toBe(false);
  });
});

describe('presets that need no key', () => {
  const ask = (provider: ProviderId, res: () => Response) => {
    const fetchImpl = vi.fn(async () => res());
    return { fetchImpl, iter: streamEvents({ ...base, provider, apiKey: '' }, undefined, fetchImpl as unknown as typeof fetch, async () => {}) };
  };

  it('chats with no key and sends no authorization header', async () => {
    for (const provider of ['kilo', 'pollinations'] as const) {
      const { events, init } = await collectEvents({ ...base, provider, apiKey: '' }, ['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n']);
      expect(events[0], provider).toEqual({ type: 'text', text: 'Hi' });
      expect(init.headers, provider).not.toHaveProperty('authorization');
    }
  });

  it('never blames a key when the free service refuses', async () => {
    const paid = ask('kilo', () => new Response('{"error":{"message":"You need to sign in to use this model."}}', { status: 401 }));
    await expect(paid.iter.next()).rejects.toThrow(/needs an account for that model \(401\)\. Choose a free model/);
    for (const status of [402, 429]) {
      const busy = ask('pollinations', () => new Response('{}', { status }));
      await expect(busy.iter.next()).rejects.toThrow(`free limit (${status})`);
    }
    const long = ask('pollinations', () => new Response('{}', { status: 413 }));
    await expect(long.iter.next()).rejects.toThrow(/too long for Pollinations/);
  });

  it('offers tools on Kilo\'s default model but not on Pollinations, whose request limit is too small for them', () => {
    expect(toolSupport(newConnection('kilo', []), providerInfo('kilo').defaultModel)).toBe(true);
    expect(toolSupport(newConnection('pollinations', []), 'openai-fast')).toBe(false);
  });
});

describe('Requesty\'s public catalogue', () => {
  it('reads its context, tool and price fields', () => {
    const body = { data: [{ id: 'google/gemma-4-31b-it', context_window: 262144, supports_tool_calling: true, input_price: 0, output_price: 0 }] };
    expect(parseModelList('requesty', body)).toEqual([{ id: 'google/gemma-4-31b-it', context: 262144, tools: true, priceIn: 0, priceOut: 0 }]);
  });

  it('keeps the free models when the list is longer than the cap', () => {
    const data = Array.from({ length: 600 }, (_, i) => ({ id: `a/${String(i).padStart(3, '0')}`, input_price: 0.000001, output_price: 0.000001 }));
    const ids = parseModelList('requesty', { data: [...data, { id: 'z/free', input_price: 0, output_price: 0 }] }).map((m) => m.id);
    expect(ids).toHaveLength(500);
    expect(ids).toContain('z/free');
  });
});

describe('Cloudflare Workers AI through the learner\'s own relay', () => {
  const ACCOUNT = '0123456789abcdef0123456789abcdef';
  const RELAY = 'https://blanklearn-ai.me.workers.dev';
  const BASE = `${RELAY}/${ACCOUNT}/v1`;

  it('builds the saved address only from a usable relay and account ID', () => {
    expect(cloudflareBaseUrl(`${RELAY}/`, ` ${ACCOUNT.toUpperCase()} `)).toBe(BASE);
    expect(cloudflareBaseUrl('blanklearn-ai.me.workers.dev', ACCOUNT)).toBe(BASE);
    expect(cloudflareBaseUrl('http://localhost:8787', ACCOUNT)).toBe(`http://localhost:8787/${ACCOUNT}/v1`);
    expect(cloudflareParts(BASE)).toEqual({ relay: RELAY, accountId: ACCOUNT });
    // The key goes to this address: no plain http elsewhere, no half-typed parts, not the API that blocks browsers.
    for (const [relay, account] of [
      ['http://relay.example', ACCOUNT],
      [RELAY, 'abc'],
      ['', ACCOUNT],
      ['https://api.cloudflare.com', ACCOUNT]
    ] as const) {
      expect(cloudflareBaseUrl(relay, account), `${relay} ${account}`).toBe('');
    }
  });

  it('keeps the relay address across a reload and sends chat and model requests there', () => {
    const saved = parseAiSettings({ connections: [{ ...newConnection('cloudflare', []), baseUrl: BASE }] }).connections[0];
    expect(saved?.baseUrl).toBe(BASE);
    expect(newConnection('cloudflare', []).baseUrl).toBe('');
    const req = buildRequest({ ...base, provider: 'cloudflare', baseUrl: saved?.baseUrl });
    expect(req.url).toBe(`${BASE}/chat/completions`);
    expect(req.init.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(buildModelsRequest('cloudflare', KEY, BASE).url).toBe(`${BASE}/models`);
  });

  it('shows Cloudflare\'s own reason when it refuses the token', async () => {
    const fetchImpl = vi.fn(async () => new Response('{"success":false,"errors":[{"code":10000,"message":"Authentication error"}]}', { status: 401 }));
    const iter = streamEvents({ ...base, provider: 'cloudflare', baseUrl: BASE }, undefined, fetchImpl as unknown as typeof fetch);
    await expect(iter.next()).rejects.toThrow(/rejected the key \(401\)\. Authentication error/);
  });

  it('asks for the relay before sending anything', async () => {
    const fetchImpl = vi.fn();
    const iter = streamEvents({ ...base, provider: 'cloudflare' }, undefined, fetchImpl as unknown as typeof fetch);
    await expect(iter.next()).rejects.toThrow(/relay address/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('live chat catalog and free pricing', () => {
  it('keeps only the live anonymous Kilo models, never a paid or non-chat zero-token entry', () => {
    const data = [
      { id: 'actual-free', isFree: true, pricing: { prompt: '0', completion: '0', request: '0' } },
      { id: 'paid:free', isFree: false, pricing: { prompt: '0', completion: '0' } },
      { id: 'request-fee', pricing: { prompt: '0', completion: '0', request: '0.1' } },
      { id: 'audio-only', architecture: { input_modalities: ['text'], output_modalities: ['audio'] }, pricing: { prompt: '0', completion: '0' } },
      { id: 'unknown:free' },
      { id: 'cheap', pricing: { prompt: '0.00000000001', completion: '0' } },
    ];
    expect(parseModelList('kilo', { data }).map(m => m.id)).toEqual(['actual-free']);
    expect(parseModelList('openrouter', { data }).find(m => m.id === 'cheap')?.priceIn).toBeGreaterThan(0);
    expect(parseModelList('openrouter', { data }).find(m => m.id === 'request-fee')?.priceIn).toBeUndefined();
  });

  it('does not manufacture zero price from missing or blank strings, nor free from paid tiers', () => {
    const rows = parseModelList('requesty', { data: [
      { id: 'blank', input_price: '  ', output_price: '' },
      { id: 'tiered', input_price: 0, output_price: 0, pricing: [{ input_price: 0, output_price: 0 }, { input_price: 0.000001, output_price: 0 }] },
      { id: 'not-chat', api: 'audio', input_price: 0, output_price: 0 },
    ] });
    expect(rows.map(m => m.id)).toEqual(['blank', 'tiered']);
    expect(rows.every(m => m.priceIn === undefined && m.priceOut === undefined)).toBe(true);
  });

  it('discovers later Gemini and Claude pages without sending the key to a response-supplied URL', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ models: [{ name: 'models/a', supportedGenerationMethods: ['generateContent'] }], nextPageToken: 'next/?x' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ models: [{ name: 'models/b', supportedGenerationMethods: ['generateContent'] }] })));
    expect((await listModels('gemini', KEY, '', undefined, fetchImpl)).map(m => m.id)).toEqual(['a', 'b']);
    expect(new URL(fetchImpl.mock.calls[1]![0]).origin).toBe('https://generativelanguage.googleapis.com');
    expect(new URL(fetchImpl.mock.calls[1]![0]).searchParams.get('pageToken')).toBe('next/?x');
    expect(fetchImpl.mock.calls[1]![1].headers).toEqual({ 'x-goog-api-key': KEY });
    const claude = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'claude-a' }], has_more: true, last_id: 'claude-a' })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'claude-b' }], has_more: false })));
    expect((await listModels('anthropic', KEY, '', undefined, claude)).map(m => m.id)).toEqual(['claude-a','claude-b']);
    expect(new URL(claude.mock.calls[1]![0]).searchParams.get('after_id')).toBe('claude-a');
  });

  it('reads Together AI’s bare list, chat models only', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify([
      { id: 'Qwen/Qwen3.5-9B', object: 'model', type: 'chat', context_length: 262_144 },
      { id: 'black-forest-labs/FLUX.2-pro', object: 'model', type: 'image' }
    ])));
    await expect(listModels('together', KEY, '', undefined, fetchImpl)).resolves.toEqual([{ id: 'Qwen/Qwen3.5-9B', context: 262_144 }]);
  });

  it('reports malformed successful responses as failures rather than silently replacing the saved catalogue', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ error: 'unavailable' })));
    await expect(listModels('kilo', '', '', undefined, fetchImpl)).rejects.toThrow(/model list this app can't read/);
  });
});

describe('catalog refresh representability', () => {
  it('never labels an underflowing string or overflowing finite token rate free', () => {
    const rows = parseModelList('openrouter', { data: [
      { id: 'underflow', pricing: { prompt: '1e-9999', completion: '0' } },
      { id: 'overflow', pricing: { prompt: '1e308', completion: '0' } },
      { id: 'zero', pricing: { prompt: '0e-999', completion: '0' } },
    ] });
    expect(rows.find(m => m.id === 'underflow')?.priceIn).toBeUndefined();
    expect(rows.find(m => m.id === 'overflow')?.priceIn).toBeUndefined();
    expect(rows.find(m => m.id === 'zero')?.priceIn).toBe(0);
  });

  it('loads a public catalogue using no-store fetch without custom headers or a key', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'live-model' }] })));
    await expect(listModels('openrouter', KEY, '', undefined, fetchImpl)).resolves.toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledWith('https://openrouter.ai/api/v1/models', { method: 'GET', headers: {}, signal: undefined, cache: 'no-store', redirect: 'error' });
  });
});

describe('catalog entry validation', () => {
  it('distinguishes all-invalid IDs from genuine empty or nonchat-only catalogues', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{}, { id: ' ' }, { id: 'a'.repeat(201) }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'image-only', architecture: { output_modalities: ['image'] } }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ models: [{ name: 'models/', supportedGenerationMethods: ['generateContent'] }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ models: [{ name: 'models/embedding', supportedGenerationMethods: ['embedContent'] }] })));
    await expect(listModels('openrouter', KEY, '', undefined, fetchImpl)).rejects.toThrow(/model list this app can't read/);
    await expect(listModels('openrouter', KEY, '', undefined, fetchImpl)).resolves.toEqual([]);
    await expect(listModels('openrouter', KEY, '', undefined, fetchImpl)).resolves.toEqual([]);
    await expect(listModels('gemini', KEY, '', undefined, fetchImpl)).rejects.toThrow(/model list this app can't read/);
    await expect(listModels('gemini', KEY, '', undefined, fetchImpl)).resolves.toEqual([]);
  });
});

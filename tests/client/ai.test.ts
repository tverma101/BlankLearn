import { describe, expect, it, vi } from 'vitest';
import { appGuide, cardsFromReply, internalRoute, parseChat, QUICK_MAKE, quickMakePrompt, replyMarkdown, splitAtCards, systemPrompt } from '../../src/client/ai/chat';
import { SET_MODE_IDS } from '../../src/client/modes';
import { enabledConnections, insecureEndpointWarning, newConnection, parseAiSettings, pickModel, removeConnection, resolveChoice, testResult, unpickModel } from '../../src/client/ai/connections';
import { loadSettings, saveSettings } from '../../src/client/settings';
import { testedAgo } from '../../src/client/components/AiConnections';
import { parseCreate } from '../../src/client/ai/create';
import { forgetAllKeys, getApiKey, setApiKey } from '../../src/client/ai/keyStore';
import {
  AiError,
  buildModelsRequest,
  buildRequest,
  listModels,
  parseModelList,
  parseSse,
  readDelta,
  redact,
  streamChat,
  streamEvents,
  type ChatRequest
} from '../../src/client/ai/providers';

const KEY = 'sk-test-1234567890abcdef';
const base: ChatRequest = { provider: 'openai', model: '', apiKey: KEY, system: 'sys', messages: [{ role: 'user', content: 'hi' }] };

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    }
  });
  return new Response(body, { status });
}

async function collect(req: ChatRequest, response: Response): Promise<{ text: string; url: string; init: RequestInit }> {
  const fetchImpl = vi.fn(async () => response);
  let text = '';
  for await (const chunk of streamChat(req, undefined, fetchImpl as unknown as typeof fetch, async () => {})) text += chunk;
  const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
  return { text, url, init };
}

describe('AI providers (bring your own key)', () => {
  it('puts the key in a header, never the URL, for every provider', () => {
    for (const provider of ['openai', 'anthropic', 'gemini', 'openrouter', 'custom'] as const) {
      const { url, init } = buildRequest({ ...base, provider, baseUrl: 'http://localhost:11434/v1/' });
      expect(url).not.toContain(KEY);
      expect(Object.values(init.headers).some((v) => v.includes(KEY))).toBe(true);
      expect(JSON.parse(init.body).stream ?? true).toBe(true);
    }
    expect(buildRequest({ ...base, provider: 'custom', baseUrl: 'http://localhost:11434/v1/' }).url).toBe('http://localhost:11434/v1/chat/completions');
    expect(buildRequest({ ...base, provider: 'anthropic' }).init.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(buildRequest({ ...base, provider: 'gemini', model: 'gemini-x' }).url).toContain('/models/gemini-x:streamGenerateContent?alt=sse');
    expect(buildRequest({ ...base, provider: 'gemini', model: 'models/gemini-x' }).url).toContain('/models/gemini-x:streamGenerateContent?alt=sse');
    // A custom server without a key gets no Authorization header.
    expect(buildRequest({ ...base, provider: 'custom', apiKey: '', baseUrl: 'http://x/v1' }).init.headers.authorization).toBeUndefined();
  });

  it('splits server-sent events across chunk boundaries', () => {
    const first = parseSse('data: {"a":1}\n\nevent: x\ndata: {"b"');
    expect(first.events).toEqual([{ event: undefined, data: '{"a":1}' }]);
    const second = parseSse(`${first.rest}:2}\r\n\r\n`);
    expect(second.events).toEqual([{ event: 'x', data: '{"b":2}' }]);
  });

  it('reads text deltas in each provider format', () => {
    expect(readDelta('openai', { data: '{"choices":[{"delta":{"content":"Hi"}}]}' })).toEqual({ text: 'Hi' });
    expect(readDelta('openai', { data: '[DONE]' })).toEqual({ done: true });
    expect(readDelta('anthropic', { data: '{"type":"content_block_delta","delta":{"type":"text_delta","text":"Yo"}}' })).toEqual({ text: 'Yo' });
    expect(readDelta('anthropic', { data: '{"type":"error","error":{"message":"overloaded"}}' })).toEqual({ error: 'overloaded' });
    expect(readDelta('gemini', { data: '{"candidates":[{"content":{"parts":[{"text":"A"},{"text":"B"}]}}]}' })).toEqual({ text: 'AB' });
  });

  it('streams a reply', async () => {
    const { text, init } = await collect(base, sseResponse(['data: {"choices":[{"delta":{"content":"Hel"}}]}\n\nda', 'ta: {"choices":[{"delta":{"content":"lo"}}]}\n\ndata: [DONE]\n\n']));
    expect(text).toBe('Hello');
    expect(JSON.parse(String(init.body)).model).toBe('gpt-5-mini');
  });

  it('tells the learner how long to wait when a 429 carries Retry-After', async () => {
    const secs = new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429, headers: { 'Retry-After': '45' } });
    const errSecs = await collect(base, secs).catch((e: unknown) => e);
    expect((errSecs as AiError).message).toContain('about 1 min');
    const long = new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429, headers: { 'Retry-After': '180' } });
    const errLong = await collect(base, long).catch((e: unknown) => e);
    expect((errLong as AiError).message).toContain('about 3 min.');
  });

  it('retries a 429 before anything arrives, honouring Retry-After up to the cap', async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => {
      waits.push(ms);
    };
    const limited = () => new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429, headers: { 'Retry-After': '45' } });
    const ok = () => sseResponse(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n']);
    const replies = [limited(), limited(), ok()];
    let calls = 0;
    const fetchImpl = vi.fn(async () => replies[Math.min(calls++, replies.length - 1)]!);
    let text = '';
    for await (const chunk of streamChat(base, undefined, fetchImpl as unknown as typeof fetch, sleep)) text += chunk;
    expect(text).toBe('Hi');
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    // Retry-After 45s is capped at 20s of waiting.
    expect(waits).toEqual([20_000, 20_000]);
  });

  it('retries 503s and network drops before anything arrives, at most twice', async () => {
    const busy = () => new Response('{"error":{"message":"busy"}}', { status: 503 });
    const ok = () => sseResponse(['data: {"choices":[{"delta":{"content":"Back"}}]}\n\ndata: [DONE]\n\n']);
    const sleep = async () => {};
    // Two 503s, then a reply.
    const seq = [busy(), busy(), ok()];
    let n = 0;
    const fetchFlaky = vi.fn(async () => seq[Math.min(n++, seq.length - 1)]!);
    let text = '';
    for await (const chunk of streamChat(base, undefined, fetchFlaky as unknown as typeof fetch, sleep)) text += chunk;
    expect(text).toBe('Back');
    expect(fetchFlaky).toHaveBeenCalledTimes(3);
    // A network TypeError, then a reply.
    let m = 0;
    const fetchDrop = vi.fn(async () => {
      m += 1;
      if (m === 1) throw new TypeError('Failed to fetch');
      return ok();
    });
    text = '';
    for await (const chunk of streamChat(base, undefined, fetchDrop as unknown as typeof fetch, sleep)) text += chunk;
    expect(text).toBe('Back');
    expect(fetchDrop).toHaveBeenCalledTimes(2);
    // Always busy: three attempts, then the readable error (no fourth try).
    const fetchBusy = vi.fn(async () => busy());
    await expect(async () => {
      for await (const chunk of streamChat(base, undefined, fetchBusy as unknown as typeof fetch, sleep)) void chunk;
    }).rejects.toThrow(/\(503\)/);
    expect(fetchBusy).toHaveBeenCalledTimes(3);
    // Always unreachable: three attempts, then the unreachable message.
    const fetchDown = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(async () => {
      for await (const chunk of streamChat(base, undefined, fetchDown as unknown as typeof fetch, sleep)) void chunk;
    }).rejects.toThrow(/Couldn't reach OpenAI/);
    expect(fetchDown).toHaveBeenCalledTimes(3);
  });

  it('does not retry other failures, and keeps text whose stream stops without a finish marker', async () => {
    const sleep = async () => {};
    const badRequest = vi.fn(async () => new Response('{"error":{"message":"bad model"}}', { status: 400 }));
    await expect(async () => {
      for await (const chunk of streamChat(base, undefined, badRequest as unknown as typeof fetch, sleep)) void chunk;
    }).rejects.toThrow(/\(400\)/);
    expect(badRequest).toHaveBeenCalledTimes(1);
    // Text already yielded, then the stream ends with no finish marker:
    // the text is kept as it stands, with no silent restart.
    const cut = vi.fn(async () => sseResponse(['data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n']));
    const seen: string[] = [];
    for await (const chunk of streamChat(base, undefined, cut as unknown as typeof fetch, sleep)) seen.push(chunk);
    expect(seen).toEqual(['Partial']);
    expect(cut).toHaveBeenCalledTimes(1);
  });

  it('answers a refused max_tokens with max_completion_tokens, once, and remembers it for that connection and model', async () => {
    const sleep = async () => {};
    const req: ChatRequest = { ...base, provider: 'custom', model: 'd4-model', baseUrl: 'http://localhost:11434/v1', maxTokens: 1234 };
    const refused = () =>
      new Response(
        JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } }),
        { status: 400 }
      );
    const ok = () => sseResponse(['data: {"choices":[{"delta":{"content":"Done"}}]}\n\ndata: [DONE]\n\n']);
    const bodies: Array<Record<string, unknown>> = [];
    let queue: Array<() => Response> = [refused, ok];
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return (queue.shift() ?? ok)();
    });
    let text = '';
    for await (const chunk of streamChat(req, undefined, fetchImpl as unknown as typeof fetch, sleep)) text += chunk;
    expect(text).toBe('Done');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(bodies[0]).toMatchObject({ max_tokens: 1234 });
    expect(bodies[0]).not.toHaveProperty('max_completion_tokens');
    expect(bodies[1]).toMatchObject({ max_completion_tokens: 1234 });
    expect(bodies[1]).not.toHaveProperty('max_tokens');

    // Remembered for this tab session: the next request to the same
    // connection and model sends the newer name straight away.
    bodies.length = 0;
    queue = [ok];
    text = '';
    for await (const chunk of streamChat(req, undefined, fetchImpl as unknown as typeof fetch, sleep)) text += chunk;
    expect(text).toBe('Done');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ max_completion_tokens: 1234 });
    expect(bodies[0]).not.toHaveProperty('max_tokens');

    // Another model, or the same model at another address, still starts with max_tokens.
    for (const other of [{ ...req, model: 'd4-other-model' }, { ...req, baseUrl: 'http://localhost:9999/v1' }]) {
      bodies.length = 0;
      queue = [ok];
      for await (const chunk of streamChat(other, undefined, fetchImpl as unknown as typeof fetch, sleep)) void chunk;
      expect(bodies).toHaveLength(1);
      expect(bodies[0]).toMatchObject({ max_tokens: 1234 });
      expect(bodies[0]).not.toHaveProperty('max_completion_tokens');
    }
  });

  it('retries a refused max_tokens only once, keeps the key out of the error, and leaves other 400s alone', async () => {
    const sleep = async () => {};
    const req: ChatRequest = { ...base, provider: 'custom', model: 'd4-always-refused', baseUrl: 'http://localhost:11434/v1' };
    const fetchImpl = vi.fn(
      async () =>
        new Response(JSON.stringify({ error: { message: `Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead. Key ${KEY}` } }), {
          status: 400
        })
    );
    const err = await (async () => {
      for await (const chunk of streamChat(req, undefined, fetchImpl as unknown as typeof fetch, sleep)) void chunk;
    })().catch((e: unknown) => e);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).message).not.toContain(KEY);
    expect((err as AiError).message).toContain('[your key]');

    // A 400 about something else is not retried, on any provider.
    const badModel = vi.fn(async () => new Response('{"error":{"message":"no such model"}}', { status: 400 }));
    await expect(async () => {
      for await (const chunk of streamChat({ ...req, model: 'd4-bad-model' }, undefined, badModel as unknown as typeof fetch, sleep)) void chunk;
    }).rejects.toThrow(/\(400\)/);
    expect(badModel).toHaveBeenCalledTimes(1);
    // OpenAI sends no token cap at all, so a refusal there is not retried either.
    const openaiRefused = vi.fn(async () => new Response('{"error":{"message":"Unsupported parameter: \'max_tokens\'"}}', { status: 400 }));
    await expect(async () => {
      for await (const chunk of streamChat(base, undefined, openaiRefused as unknown as typeof fetch, sleep)) void chunk;
    }).rejects.toThrow(/\(400\)/);
    expect(openaiRefused).toHaveBeenCalledTimes(1);
  });

  it('stopping cancels the wait between retries', async () => {
    const limited = vi.fn(async () => new Response('{"error":{"message":"Rate limit reached"}}', { status: 429, headers: { 'Retry-After': '30' } }));
    const controller = new AbortController();
    const started = Date.now();
    const reading = (async () => {
      for await (const chunk of streamChat(base, controller.signal, limited as unknown as typeof fetch)) void chunk;
    })();
    setTimeout(() => controller.abort(), 30);
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(limited).toHaveBeenCalledTimes(1);
  });

  it('reports a provider that never starts a response without retrying the stalled request', async () => {
    vi.useFakeTimers();
    try {
      const stalled = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }));
      const reading = (async () => {
        for await (const chunk of streamChat(base, undefined, stalled)) void chunk;
      })().catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(await reading).toMatchObject({ message: expect.stringMatching(/hasn’t sent any new output for two minutes/) });
      expect(stalled).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('checks the keyless Pollinations prompt limit before sending any text', async () => {
    const fetchImpl = vi.fn(async () => sseResponse(['data: [DONE]\n\n']));
    const req: ChatRequest = { ...base, provider: 'pollinations', apiKey: '', system: 's'.repeat(15_990) };
    const read = async (request: ChatRequest) => {
      for await (const chunk of streamChat(request, undefined, fetchImpl)) void chunk;
    };
    await expect(read({ ...req, messages: [{ role: 'user', content: 'A short question' }] })).rejects.toThrow(/too long for Pollinations/);
    expect(fetchImpl).not.toHaveBeenCalled();
    await read(req);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('does not show a raw HTML error page to the learner', async () => {
    const html = '<html><head><title>502 Bad Gateway</title></head><body>nginx</body></html>';
    const err = await collect(base, new Response(html, { status: 502, headers: { 'content-type': 'text/html' } })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).message).toContain('(502)');
    expect((err as AiError).message).not.toContain('<html');
    expect((err as AiError).message).not.toContain('nginx');
  });

  it('surfaces a streamed error sent as a plain string', async () => {
    await expect(collect(base, sseResponse(['data: {"error":"provider exploded"}\n\n']))).rejects.toThrow(/provider exploded/);
    expect(readDelta('openai', { data: '{"error":"provider exploded"}' })).toEqual({ error: 'provider exploded' });
  });

  it('reads a whole Anthropic message when the stream request was ignored', async () => {
    const body = JSON.stringify({
      id: 'msg_1',
      type: 'message',
      content: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'Hello anthropic' },
        { type: 'tool_use', id: 'toolu_1', name: 'list_sets', input: { query: 'astronomy' } }
      ],
      stop_reason: 'tool_use'
    });
    const events: unknown[] = [];
    const fetchImpl = vi.fn(async () => new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }));
    for await (const event of streamEvents({ ...base, provider: 'anthropic' }, undefined, fetchImpl as unknown as typeof fetch)) events.push(event);
    expect(events).toEqual([
      { type: 'text', text: 'Hello anthropic' },
      { type: 'tool-call-start', id: 'toolu_1', name: 'list_sets' },
      { type: 'tool-call-arguments', id: 'toolu_1', delta: '{"query":"astronomy"}' },
      { type: 'tool-call-end', call: { id: 'toolu_1', name: 'list_sets', arguments: '{"query":"astronomy"}' } },
      { type: 'finish', reason: 'tool_use' }
    ]);
  });

  it('keeps a text reply whose stream ends without a finish marker, keeping what arrived', async () => {
    const chunks: string[] = [];
    const fetchImpl = vi.fn(async () => sseResponse(['data: {"choices":[{"delta":{"content":"Partial answ"}}]}\n\n']));
    for await (const chunk of streamChat(base, undefined, fetchImpl as unknown as typeof fetch)) chunks.push(chunk);
    expect(chunks).toEqual(['Partial answ']);
  });

  it('fails an empty stream instead of returning an empty reply', async () => {
    await expect(collect(base, sseResponse([]))).rejects.toThrow(/stopped mid-reply/);
  });

  it('explains failures without ever echoing the key', async () => {
    const res = new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }), { status: 401 });
    const err = await collect(base, res).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).message).toMatch(/OpenAI rejected the key \(401\)/);
    expect((err as AiError).message).not.toContain(KEY);
    expect(redact(`x ${KEY} y`, KEY)).toBe('x [your key] y');
  });

  it('redacts a short key echoed as its own word, without mangling longer words', () => {
    expect(redact('bad key: local.', 'local')).toBe('bad key: [your key].');
    expect(redact('the locally hosted model', 'local')).toBe('the locally hosted model');
    expect(redact('xlocal', 'local')).toBe('xlocal');
    expect(redact('no key here', '')).toBe('no key here');
  });

  it('refuses to call a hosted provider without a key, and a custom one without an address', async () => {
    await expect(collect({ ...base, apiKey: '' }, sseResponse([]))).rejects.toThrow(/Add your OpenAI key/);
    await expect(collect({ ...base, provider: 'custom', apiKey: '', baseUrl: '' }, sseResponse([]))).rejects.toThrow(/server address/);
  });

  it('keeps keys per connection, in memory only, and sends each connection only its own key', () => {
    const other = 'sk-test-other-0987654321';
    setApiKey('openai', ` ${KEY} `);
    setApiKey('openai-2', other);
    expect(getApiKey('openai')).toBe(KEY);
    expect(getApiKey('openai-2')).toBe(other);
    const first = buildModelsRequest('openai', getApiKey('openai'));
    const second = buildModelsRequest('openai', getApiKey('openai-2'));
    expect((first.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect((second.headers as Record<string, string>).authorization).toBe(`Bearer ${other}`);
    expect(JSON.stringify(first)).not.toContain(other);
    expect(JSON.stringify(second)).not.toContain(KEY);
    forgetAllKeys();
    expect(getApiKey('openai')).toBe('');
    expect(getApiKey('openai-2')).toBe('');
  });
});

describe('model lists', () => {
  it('asks each provider for its models with the key in a header, never the URL', () => {
    for (const provider of ['openai', 'anthropic', 'gemini', 'custom'] as const) {
      const { url, headers } = buildModelsRequest(provider, KEY, 'http://localhost:1234/v1/');
      expect(url).not.toContain(KEY);
      expect(Object.values(headers).join(' ')).toContain(KEY);
    }
    expect(buildModelsRequest('custom', '', 'http://localhost:1234/v1/').url).toBe('http://localhost:1234/v1/models');
    expect(buildModelsRequest('openrouter', KEY).headers).toEqual({}); // a public catalogue: the key isn't sent
  });

  it('keeps chat models only, with what the provider says about them', () => {
    expect(parseModelList('openai', { data: [{ id: 'gpt-5-mini' }, { id: 'text-embedding-3-small' }, { id: 'whisper-1' }, { id: 'gpt-5' }] }).map((m) => m.id)).toEqual([
      'gpt-5',
      'gpt-5-mini'
    ]);
    expect(
      parseModelList('gemini', {
        models: [
          { name: 'models/gemini-2.5-flash', inputTokenLimit: 1048576, supportedGenerationMethods: ['generateContent'] },
          { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] }
        ]
      })
    ).toEqual([{ id: 'gemini-2.5-flash', context: 1048576, tools: true }]);
    expect(
      parseModelList('openrouter', {
        data: [{ id: 'x/y', context_length: 128000, supported_parameters: ['tools'], pricing: { prompt: '0.00000015', completion: '0.0000006' } }]
      })
    ).toEqual([{ id: 'x/y', context: 128000, tools: true, priceIn: 0.15, priceOut: 0.6 }]);
    expect(parseModelList('custom', 'nonsense')).toEqual([]);
  });

  it('explains a failed list without echoing the key', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ error: { message: `bad key ${KEY}` } }), { status: 401 }));
    await expect(listModels('openai', KEY, '', undefined, fetchImpl as unknown as typeof fetch)).rejects.toThrow(/rejected the key \(401\)/);
    await expect(listModels('openai', KEY, '', undefined, fetchImpl as unknown as typeof fetch)).rejects.not.toThrow(KEY);
    await expect(listModels('openai', '', '')).rejects.toThrow(/key first/);
  });
});

describe('AI connections', () => {
  it('gives each connection its own id, so two of one kind keep separate keys', () => {
    const a = newConnection('openai', []);
    const b = newConnection('openai', [a]);
    expect([a.id, b.id]).toEqual(['openai', 'openai-2']);
    expect(b.name).toBe('OpenAI 2');
    expect(newConnection('custom', []).baseUrl).toBe('http://localhost:11434/v1');
  });

  it('turns the old one-provider settings into a connection, and ignores untouched defaults', () => {
    const old = parseAiSettings({ provider: 'custom', models: { custom: 'qwen3' }, customBaseUrl: 'http://localhost:1234/v1' });
    expect(old.connections).toHaveLength(1);
    expect(old.connections[0]).toMatchObject({ id: 'custom', type: 'custom', defaultModel: 'qwen3', picked: ['qwen3'], baseUrl: 'http://localhost:1234/v1' });
    expect(old.active).toEqual({ connectionId: 'custom', model: 'qwen3' });
    expect(parseAiSettings({ provider: 'openai', models: {}, customBaseUrl: 'http://localhost:11434/v1' }).connections).toEqual([]);
  });

  it('drops bad saved connections and a choice that points nowhere', () => {
    const conn = newConnection('anthropic', []);
    const ai = parseAiSettings({
      connections: [conn, { ...conn }, { id: 'BAD ID', type: 'openai' }, { id: 'x', type: 'evil' }, { id: 'apikey', type: 'openai', apiKey: KEY }],
      active: { connectionId: 'gone', model: 'm' }
    });
    expect(ai.connections.map((c) => c.id)).toEqual(['anthropic', 'apikey']);
    expect(JSON.stringify(ai)).not.toContain(KEY); // unknown fields (like a key) are never kept
    expect(ai.active).toBeNull();
    expect(resolveChoice(ai)).toEqual({ connection: ai.connections[0], model: conn.defaultModel });
    expect(resolveChoice(removeConnection(ai, 'anthropic'))?.connection.id).toBe('apikey');
  });

  it('skips switched-off connections when choosing one, but keeps them saved', () => {
    const a = newConnection('openai', []);
    const b = newConnection('openai', [a]);
    const ai = parseAiSettings({ connections: [{ ...a, disabled: true }, b], active: { connectionId: a.id, model: a.defaultModel } });
    expect(ai.connections.map((c) => [c.id, c.disabled])).toEqual([['openai', true], ['openai-2', false]]);
    expect(enabledConnections(ai).map((c) => c.id)).toEqual(['openai-2']);
    expect(resolveChoice(ai)?.connection.id).toBe('openai-2');
    expect(resolveChoice(ai, { connectionId: a.id, model: 'x' })?.connection.id).toBe('openai-2');
    expect(resolveChoice({ ...ai, connections: ai.connections.map((c) => ({ ...c, disabled: true })) })).toBeNull();
  });

  it('keeps the last test result across a reload, but never the key', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    setApiKey('openai', KEY);
    const conn = { ...newConnection('openai', []), test: testResult('bad', 'OpenAI: invalid key (401).', 1_700_000_000_000) };
    const settings = loadSettings();
    saveSettings({ ...settings, ai: { connections: [conn], active: null } });
    const raw = [...store.values()].join('\n');
    expect(raw).toContain('invalid key (401)');
    expect(raw).not.toContain(KEY);
    forgetAllKeys(); // a reload empties tab memory
    const back = loadSettings().ai.connections[0];
    expect(back?.test).toEqual({ state: 'bad', message: 'OpenAI: invalid key (401).', at: 1_700_000_000_000 });
    expect(getApiKey('openai')).toBe('');
    expect(testResult('ok', 'x'.repeat(500), 1).message).toHaveLength(200);
    expect(parseAiSettings({ connections: [{ ...conn, test: { state: 'maybe', message: 'm', at: 1 } }] }).connections[0]?.test).toBeNull();
    vi.unstubAllGlobals();
  });

  it('warns before an https page calls an http server, without blocking http pages or https servers', () => {
    const warning = insecureEndpointWarning('https://blanklearn.example/settings/ai', 'http://192.168.1.5:11434/v1');
    expect(warning).toMatch(/HTTPS.*mixed content/i);
    expect(warning).toMatch(/will not silently downgrade/i);
    expect(insecureEndpointWarning('https://blanklearn.example/settings/ai', 'http://localhost:11434/v1')).toMatch(/mixed content/i);
    expect(insecureEndpointWarning('https://blanklearn.example/settings/ai', 'https://api.openai.com/v1')).toBeNull();
    expect(insecureEndpointWarning('http://localhost:5173/', 'http://localhost:11434/v1')).toBeNull();
    expect(insecureEndpointWarning('https://blanklearn.example/', 'not a url')).toBeNull();
  });

  it('says how long ago a connection was tested', () => {
    const now = Date.UTC(2026, 0, 10, 12);
    expect(testedAgo(now - 10_000, now)).toBe('just now');
    expect(testedAgo(now - 5 * 60_000, now)).toBe('5 min ago');
    expect(testedAgo(now - 3 * 3_600_000, now)).toBe('3 h ago');
    expect(testedAgo(now - 3 * 86_400_000, now)).toMatch(/Jan/);
  });

  it('adds and removes picker models, keeping one and moving the default', () => {
    let c = newConnection('openai', []);
    c = pickModel(c, 'gpt-5', true);
    expect(c.picked).toEqual(['gpt-5-mini', 'gpt-5']);
    expect(c.defaultModel).toBe('gpt-5');
    c = unpickModel(c, 'gpt-5');
    expect(c).toMatchObject({ picked: ['gpt-5-mini'], defaultModel: 'gpt-5-mini' });
    expect(unpickModel(c, 'gpt-5-mini').picked).toEqual(['gpt-5-mini']);
  });
});

describe('AI chat helpers', () => {
  it('reads cards from a ```cards block, dropping duplicates and numbering', () => {
    const reply = 'Here you go:\n```cards\n1. **Mitochondria** | powerhouse of the cell\n- ATP | energy currency\nmitochondria | dup\n\nbad line\n```\nDone.';
    expect(cardsFromReply(reply)).toEqual([
      { term: 'Mitochondria', definition: 'powerhouse of the cell' },
      { term: 'ATP', definition: 'energy currency' }
    ]);
  });

  it('falls back to a two-column Markdown table', () => {
    const reply = '| Term | Meaning |\n|---|---|\n| Osmosis | water moving across a membrane |\n| Diffusion | spreading from high to low concentration |';
    expect(cardsFromReply(reply)).toHaveLength(2);
    expect(cardsFromReply('no cards here | really')).toEqual([]);
    expect(cardsFromReply('| Stage | Place | ATP |\n|---|---|---|\n| Glycolysis | Cytoplasm | 2 |\n| Krebs | Matrix | 2 |')).toEqual([]);
  });

  it('reads cards fences with capitals or tildes, and strips them from notes', () => {
    expect(cardsFromReply('```Cards\na | 1\n```')).toEqual([{ term: 'a', definition: '1' }]);
    expect(cardsFromReply('~~~cards\na | 1\n~~~')).toEqual([{ term: 'a', definition: '1' }]);
    expect(replyMarkdown('hi\n\n```Cards\na | 1\n```')).toBe('hi');
    expect(splitAtCards('before\n\n~~~cards\na | 1\n~~~\n\nafter')).toEqual({ before: 'before', after: 'after' });
  });

  it('strips quiz fences in any case or fence style from a saved note', () => {
    expect(replyMarkdown('Intro.\n\n~~~quiz\n{"questions":[]}\n~~~\n\nOutro.')).toBe('Intro.\n\nOutro.');
    expect(replyMarkdown('Intro.\n\n```QUIZ\n{"questions":[]}\n```')).toBe('Intro.');
    expect(replyMarkdown('Intro.\n\n```quiz extra\n{"questions":[]}\n```\n\nOutro.')).toBe('Intro.\n\nOutro.');
  });

  it('strips a quiz whose question holds the other kind of fence', () => {
    expect(replyMarkdown('Intro.\n\n```quiz\n{"prompt":"What does ~~~ start?"}\n```\n\nOutro.')).toBe('Intro.\n\nOutro.');
    expect(replyMarkdown('Intro.\n\n~~~quiz\n{"prompt":"```js\\nrun()\\n```"}\n~~~\n\nOutro.')).toBe('Intro.\n\nOutro.');
  });

  it('reads only the first table, never a fenced example, and keeps escaped pipes in definitions', () => {
    const twoTables = '| Term | Meaning |\n|---|---|\n| Osmosis | water across a membrane |\n\nThen another table:\n\n| Term | Meaning |\n|---|---|\n| Diffusion | spreading out |';
    expect(cardsFromReply(twoTables)).toEqual([{ term: 'Osmosis', definition: 'water across a membrane' }]);
    const example = 'Write it like this:\n\n```\n| Term | Meaning |\n|---|---|\n| Osmosis | water across a membrane |\n```';
    expect(cardsFromReply(example)).toEqual([]);
    const escaped = '| Term | Meaning |\n|---|---|\n| Ratio | a \\| b |';
    expect(cardsFromReply(escaped)).toEqual([{ term: 'Ratio', definition: 'a | b' }]);
  });

  it('attaches notes to the system prompt only when chosen, and names sets (titles only) so answers can link to them', () => {
    expect(systemPrompt(null)).not.toContain('<notes>');
    expect(systemPrompt({ title: 'Cells', sourceMarkdown: '# Cells' })).toContain('<notes>\n# Cells\n</notes>');
    const guide = appGuide([{ id: '1a2b3c4d', title: 'Cell\nbiology' }]);
    expect(guide).toContain('- Cell biology: 1a2b3c4d');
    expect(systemPrompt(null, [{ id: '1a2b3c4d', title: 'Cells' }])).toContain('#/set/<id>/flashcards');
    // Every set mode is named (generated from SET_MODE_IDS), the bare set
    // address is the home (not blanks), and presentations are reachable.
    for (const mode of SET_MODE_IDS) expect(guide).toContain(`#/set/<id>/${mode}`);
    expect(guide).toContain("#/set/<id> (the set's notes and cards), #/study");
    expect(guide).toContain('#/deck/<id>');
  });

  it('follows only links to addresses the app itself makes', () => {
    expect(internalRoute('#/set/1a2b3c4d/flashcards')).toBe('#/set/1a2b3c4d/flashcards');
    expect(internalRoute('#/review')).toBe('#/review');
    expect(internalRoute('#/')).toBe('#/');
    expect(internalRoute('#/settings/ai')).toBe('#/settings/ai');
    for (const bad of ['#/set/../../x', '#/admin', 'javascript:alert(1)', 'https://example.com/#/review', '#/set/1a2b3c4d/delete', undefined]) {
      expect(internalRoute(bad)).toBeNull();
    }
  });

  it('writes one-tap quick-make prompts, asking for a topic when nothing is attached', () => {
    expect(quickMakePrompt('everything', true, '')).toContain('create_study_packs');
    expect(quickMakePrompt('everything', true, '')).toContain('memory tricks');
    expect(quickMakePrompt('cards', false, 'cell transport')).toContain('cell transport');
    expect(quickMakePrompt('cards', false, '')).toContain('ask me what to cover');
    expect(quickMakePrompt('notes', true, '')).toContain('**bold**');
    expect(quickMakePrompt('slides', true, '')).toContain('create_presentation');
    expect(QUICK_MAKE.map((q) => q.id)).toEqual(['everything', 'cards', 'quiz', 'notes', 'slides', 'tricks']);
    // The material-quality rules the old Make prompt carried now ride in the chat prompt.
    expect(systemPrompt(null, [], false, false, false)).toContain('work in every study mode');
    expect(systemPrompt(null, [], false, false, false)).toContain('one correct answer per question');
  });

  it('keeps a saved creation parseable across visits (for the Ask AI migration)', () => {
    const saved = parseCreate(JSON.stringify({ kind: 'notes', count: 40, topic: 't', setId: 'nothex!!', turns: [{ role: 'user', content: 'a' }, { role: 'system', content: 'x' }] }));
    expect(saved).toMatchObject({ kind: 'notes', count: 40, topic: 't', setId: null, turns: [{ role: 'user', content: 'a' }] });
    expect(parseCreate('{"kind":"evil","count":7}')).toMatchObject({ kind: 'complete', count: 20 });
  });

  it('drops malformed saved messages', () => {
    expect(parseChat('[{"role":"user","content":"hi","at":1},{"role":"system","content":"x","at":2},5]')).toEqual([{ role: 'user', content: 'hi', at: 1 }]);
    expect(parseChat('nope')).toEqual([]);
  });
});

// D4: a server that refuses max_tokens before any reply bytes gets exactly one
// retry with max_completion_tokens (same value), remembered per connection+model
// for the rest of the tab session. Each test uses fresh model names because the
// memory lives in the providers module for the whole test file.
describe('max_tokens refused (D4)', () => {
  const MAXTOK_ERR = "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.";
  const refused = (message = MAXTOK_ERR) => () => new Response(JSON.stringify({ error: { message } }), { status: 400 });
  const ok = () => sseResponse(['data: {"choices":[{"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n']);

  function scripted(responses: Array<() => Response>) {
    const bodies: any[] = [];
    let n = 0;
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return responses[Math.min(n++, responses.length - 1)]!();
    });
    return { fetchImpl: fetchImpl as unknown as typeof fetch, bodies, calls: fetchImpl };
  }
  async function drain(req: ChatRequest, fetchImpl: typeof fetch): Promise<string> {
    let text = '';
    for await (const chunk of streamChat(req, undefined, fetchImpl, async () => {})) text += chunk;
    return text;
  }
  const orReq = (model: string): ChatRequest => ({ ...base, provider: 'openrouter', model, maxTokens: 4321 });

  it('retries once with max_completion_tokens at the same value, and the reply succeeds (OpenRouter)', async () => {
    const s = scripted([refused(), ok]);
    await expect(drain(orReq('d4a/model-1'), s.fetchImpl)).resolves.toBe('Hi');
    expect(s.calls).toHaveBeenCalledTimes(2);
    expect(s.bodies[0]).toMatchObject({ max_tokens: 4321 });
    expect(s.bodies[1]).toMatchObject({ max_completion_tokens: 4321 });
    expect(s.bodies[1]).not.toHaveProperty('max_tokens');
  });

  it('does the same on a custom OpenAI-compatible server', async () => {
    const s = scripted([refused(), ok]);
    const req: ChatRequest = { ...base, provider: 'custom', model: 'd4d/model-1', baseUrl: 'http://localhost:9999/v1', maxTokens: 4321 };
    await expect(drain(req, s.fetchImpl)).resolves.toBe('Hi');
    expect(s.calls).toHaveBeenCalledTimes(2);
    expect(s.bodies[1]).toMatchObject({ max_completion_tokens: 4321 });
    expect(s.bodies[1]).not.toHaveProperty('max_tokens');
  });

  it('sends max_completion_tokens directly on the next request to the same connection and model', async () => {
    const s = scripted([refused(), ok, ok]);
    const req = orReq('d4b/model-1');
    await drain(req, s.fetchImpl);
    const again = await drain(req, s.fetchImpl);
    expect(again).toBe('Hi');
    // One fetch for the second request, already using the remembered parameter.
    expect(s.calls).toHaveBeenCalledTimes(3);
    expect(s.bodies[2]).toMatchObject({ max_completion_tokens: 4321 });
    expect(s.bodies[2]).not.toHaveProperty('max_tokens');
  });

  it('still sends max_tokens for a different model on the same connection', async () => {
    const s = scripted([refused(), ok, ok]);
    await drain(orReq('d4c/model-1'), s.fetchImpl);
    await drain(orReq('d4c/model-2'), s.fetchImpl);
    expect(s.calls).toHaveBeenCalledTimes(3);
    expect(s.bodies[2]).toMatchObject({ max_tokens: 4321 });
    expect(s.bodies[2]).not.toHaveProperty('max_completion_tokens');
  });

  it('scopes the memory to the connection: the same model elsewhere still sends max_tokens', async () => {
    const s = scripted([refused(), ok]);
    await drain(orReq('d4e/shared-1'), s.fetchImpl);
    const other = scripted([ok]);
    const req: ChatRequest = { ...base, provider: 'custom', model: 'd4e/shared-1', baseUrl: 'http://localhost:9997/v1', maxTokens: 4321 };
    await drain(req, other.fetchImpl);
    expect(other.calls).toHaveBeenCalledTimes(1);
    expect(other.bodies[0]).toMatchObject({ max_tokens: 4321 });
    expect(other.bodies[0]).not.toHaveProperty('max_completion_tokens');
  });

  it('retries only once when the refusal repeats, and never shows the key', async () => {
    const s = scripted([refused(`${MAXTOK_ERR} (key ${KEY})`)]);
    const err = await drain(orReq('d4g/model-1'), s.fetchImpl).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).message).not.toContain(KEY);
    expect(s.calls).toHaveBeenCalledTimes(2);
    expect(s.bodies[1]).toMatchObject({ max_completion_tokens: 4321 });
    expect(s.bodies[1]).not.toHaveProperty('max_tokens');
  });

  it('does not retry any other 400, and never shows the key', async () => {
    const plain = scripted([refused('bad request: unknown model')]);
    await expect(drain(orReq('d4f/model-1'), plain.fetchImpl)).rejects.toThrow(/\(400\)/);
    expect(plain.calls).toHaveBeenCalledTimes(1);

    const echo = scripted([refused(`bad request near ${KEY}`)]);
    const err = await drain(orReq('d4f/model-2'), echo.fetchImpl).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).message).not.toContain(KEY);
    expect(echo.calls).toHaveBeenCalledTimes(1);
  });
});

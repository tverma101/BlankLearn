import { describe, expect, it, vi } from 'vitest';
import { cardsFromReply, parseChat, systemPrompt, toolPrompt } from '../../src/client/ai/chat';
import { forgetAllKeys, getApiKey, setApiKey } from '../../src/client/ai/keyStore';
import { AiError, buildRequest, parseSse, readDelta, redact, streamChat, type ChatRequest } from '../../src/client/ai/providers';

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
  for await (const chunk of streamChat(req, undefined, fetchImpl as unknown as typeof fetch)) text += chunk;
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

  it('explains failures without ever echoing the key', async () => {
    const res = new Response(JSON.stringify({ error: { message: `Incorrect API key provided: ${KEY}` } }), { status: 401 });
    const err = await collect(base, res).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).message).toMatch(/OpenAI rejected the key \(401\)/);
    expect((err as AiError).message).not.toContain(KEY);
    expect(redact(`x ${KEY} y`, KEY)).toBe('x [your key] y');
  });

  it('refuses to call a hosted provider without a key, and a custom one without an address', async () => {
    await expect(collect({ ...base, apiKey: '' }, sseResponse([]))).rejects.toThrow(/Add your OpenAI key/);
    await expect(collect({ ...base, provider: 'custom', apiKey: '', baseUrl: '' }, sseResponse([]))).rejects.toThrow(/server address/);
  });

  it('keeps keys per provider, in memory only', () => {
    setApiKey('openai', ` ${KEY} `);
    expect(getApiKey('openai')).toBe(KEY);
    expect(getApiKey('anthropic')).toBe('');
    forgetAllKeys();
    expect(getApiKey('openai')).toBe('');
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
  });

  it('attaches notes to the system prompt only when chosen, and lists missed cards for memory tricks', () => {
    expect(systemPrompt(null)).not.toContain('<notes>');
    expect(systemPrompt({ title: 'Cells', sourceMarkdown: '# Cells' })).toContain('<notes>\n# Cells\n</notes>');
    expect(toolPrompt('mnemonics', [{ term: 'ATP', definition: 'energy' }])).toContain('- ATP: energy');
  });

  it('drops malformed saved messages', () => {
    expect(parseChat('[{"role":"user","content":"hi","at":1},{"role":"system","content":"x","at":2},5]')).toEqual([{ role: 'user', content: 'hi', at: 1 }]);
    expect(parseChat('nope')).toEqual([]);
  });
});

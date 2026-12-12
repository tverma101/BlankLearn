import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseArguments } from '../../src/client/ai/agent';
import { AiError, parseModelList, streamEvents, type ChatRequest, type ProviderId, type StreamEvent } from '../../src/client/ai/providers';

const KEY = 'sk-test-1234567890abcdef';

type StreamFixture = { provider: ProviderId; description: string; chunks: string[] };
type ErrorFixture = { status: number; body: unknown };

const fixture = (name: string, kind: 'stream' | 'error' = 'stream'): StreamFixture | ErrorFixture => {
  const parsed: unknown = JSON.parse(readFileSync(new URL(`../fixtures/ai/${name}.json`, import.meta.url), 'utf8'));
  if (!parsed || typeof parsed !== 'object') throw new Error(`fixture ${name} is not an object`);
  if (kind === 'stream') {
    const value = parsed as StreamFixture;
    if (!Array.isArray(value.chunks) || !value.chunks.every((chunk) => typeof chunk === 'string')) {
      throw new Error(`fixture ${name} has no chunks array`);
    }
    return value;
  }
  return parsed as ErrorFixture;
};

const request = (provider: ProviderId): ChatRequest => ({
  provider,
  model: 'mock-model',
  apiKey: KEY,
  ...(provider === 'custom' ? { baseUrl: 'http://127.0.0.1:4319/v1' } : {}),
  system: 'sys',
  messages: [{ role: 'user', content: 'What sets do I have?' }]
});

function streamResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      }
    })
  );
}

async function events(provider: ProviderId, chunks: readonly string[]): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const event of streamEvents(request(provider), undefined, (async () => streamResponse(chunks)) as unknown as typeof fetch)) {
    out.push(event);
  }
  return out;
}

const textOf = (list: readonly StreamEvent[]) => list.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
const callsOf = (list: readonly StreamEvent[]) => list.flatMap((e) => (e.type === 'tool-call-end' ? [e.call] : []));

describe('recorded provider streams', () => {
  it('OpenAI-compatible text, including a split data prefix', async () => {
    const f = fixture('openai-text') as StreamFixture;
    expect(textOf(await events(f.provider, f.chunks))).toBe('Hello');
  });

  it('OpenAI-compatible parallel tool calls with arguments split inside JSON', async () => {
    const f = fixture('openai-tool-split') as StreamFixture;
    const list = await events(f.provider, f.chunks);
    expect(textOf(list)).toBe('Let me check.');
    expect(callsOf(list)).toEqual([
      { id: 'call_a', name: 'list_sets', arguments: '{}' },
      { id: 'call_b', name: 'get_set', arguments: '{"setId":"ab12"}' }
    ]);
  });

  it('OpenAI-compatible calls survive a boundary at every single byte', async () => {
    const f = fixture('openai-tool-split') as StreamFixture;
    const bytes = Array.from(f.chunks.join(''));
    expect(callsOf(await events(f.provider, bytes))).toEqual(callsOf(await events(f.provider, f.chunks)));
  });

  it('serves the OpenAI fixture through the OpenRouter and custom adapters too', async () => {
    const f = fixture('openai-tool-split') as StreamFixture;
    for (const provider of ['openrouter', 'custom'] as const) {
      expect(callsOf(await events(provider, f.chunks))).toEqual(callsOf(await events('openai', f.chunks)));
    }
  });

  it('reads an optional tools flag from an OpenAI-compatible model list', () => {
    expect(parseModelList('custom', { data: [{ id: 'tool-model', tools: true }, { id: 'plain-model', tools: false }] })).toEqual([
      { id: 'plain-model', tools: false },
      { id: 'tool-model', tools: true }
    ]);
  });

  it('OpenAI-compatible truncated arguments become a model-correctable error, not a guess', async () => {
    const f = fixture('openai-malformed-arguments') as StreamFixture;
    const list = await events(f.provider, f.chunks);
    expect(textOf(list)).toBe('Trying.');
    const call = callsOf(list)[0];
    expect(call).toMatchObject({ name: 'get_set', arguments: '{"setId":' });
    expect(parseArguments(call!)).toMatchObject({ ok: false, error: expect.stringMatching(/not valid JSON/) });
  });

  it('Anthropic text and tool_use/input_json_delta', async () => {
    const text = fixture('anthropic-text') as StreamFixture;
    expect(textOf(await events(text.provider, text.chunks))).toBe('Looking it up.');
    const tool = fixture('anthropic-tool') as StreamFixture;
    expect(callsOf(await events(tool.provider, tool.chunks))).toEqual([
      { id: 'toolu_1', name: 'get_set', arguments: '{"setId": "ab12"}' }
    ]);
  });

  it('Gemini text, function calls and thought signatures', async () => {
    const text = fixture('gemini-text') as StreamFixture;
    expect(textOf(await events(text.provider, text.chunks))).toBe('Checking now.');
    const tool = fixture('gemini-tool') as StreamFixture;
    expect(callsOf(await events(tool.provider, tool.chunks))).toEqual([
      { id: 'gc-0', name: 'list_sets', arguments: '{}', signature: 'sig-1' },
      { id: 'gc-1', name: 'get_set', arguments: '{"setId":"ab12"}' }
    ]);
  });

  it('turns each provider\'s streamed error into a readable error with the key redacted', async () => {
    for (const [name, provider, pattern] of [
      ['anthropic-overloaded', 'anthropic', /Anthropic \(Claude\): Overloaded for \[your key\]/],
      ['gemini-blocked', 'gemini', /Google Gemini: Request blocked by safety settings/]
    ] as const) {
      const f = fixture(name) as StreamFixture;
      const err = await events(provider, f.chunks).catch((e: unknown) => e);
      expect(err, name).toBeInstanceOf(AiError);
      expect((err as AiError).message, name).toMatch(pattern);
      expect((err as AiError).message, name).not.toContain(KEY);
    }
  });

  it('explains a Gemini reply blocked before it starts, instead of an empty reply', async () => {
    const chunks = [
      `data: ${JSON.stringify({ promptFeedback: { blockReason: 'SAFETY', blockReasonMessage: 'Blocked for safety reasons' } })}\n\n`
    ];
    const err = await events('gemini', chunks).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).message).toMatch(/Google Gemini: Blocked for safety reasons/);
  });

  it('explains a Gemini reply blocked mid-stream after partial text', async () => {
    const chunks = [
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: 'partial' }] }, finishReason: 'SAFETY' }] })}\n\n`
    ];
    const err = await events('gemini', chunks).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).message).toMatch(/Google Gemini: .*blocked/i);
  });

  it('reads OpenAI content sent as text parts, streamed or whole', async () => {
    const streamed = await events('openai', [
      `data: ${JSON.stringify({ choices: [{ delta: { content: [{ type: 'text', text: 'Hello ' }, { type: 'output_text', text: 'world' }] } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`
    ]);
    expect(textOf(streamed)).toBe('Hello world');
    const whole = await events('openai', [
      JSON.stringify({ choices: [{ message: { content: [{ type: 'text', text: 'Hi there' }] }, finish_reason: 'stop' }] })
    ]);
    expect(textOf(whole)).toBe('Hi there');
  });

  it('shows an OpenAI refusal instead of an empty reply', async () => {
    const out = await events('openai', [
      `data: ${JSON.stringify({ choices: [{ delta: { refusal: 'I cannot help with that.' }, finish_reason: 'stop' }] })}\n\n`
    ]);
    expect(textOf(out)).toBe('I cannot help with that.');
  });

  it('explains an OpenAI content-filter stop with no text', async () => {
    const err = await events('openai', [
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'content_filter' }] })}\n\n`
    ]).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).message).toMatch(/content filter/i);
  });

  it('reports 401 and 429 response bodies without echoing the key', async () => {
    for (const [name, pattern] of [
      ['openai-401', /OpenAI rejected the key \(401\)/],
      ['openai-429', /OpenAI says you're over your rate limit or credit \(429\)/]
    ] as const) {
      const f = fixture(name, 'error') as ErrorFixture;
      const response = new Response(JSON.stringify(f.body), { status: f.status });
      const direct = await (async () => {
        try {
          for await (const _event of streamEvents(request('openai'), undefined, (async () => response) as unknown as typeof fetch)) {
            // No events expected: a non-2xx response throws before streaming.
          }
        } catch (e) {
          return e;
        }
      })();
      expect(direct, name).toBeInstanceOf(AiError);
      expect((direct as AiError).message, name).toMatch(pattern);
      expect((direct as AiError).message, name).not.toContain(KEY);
    }
  });
});

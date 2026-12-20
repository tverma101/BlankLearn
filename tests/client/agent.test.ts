import { describe, expect, it, vi } from 'vitest';
import { FAILURE_LIMIT, LIMIT_NOTE, MAX_TOOL_HISTORY_CHARS, MAX_TOOL_PICTURES, MAX_TOOL_RESULT_CHARS, MAX_TOOL_STEPS, REPEAT_LIMIT, TOOL_PICTURES, parseArguments, runAgent, shortenOldResults, stopNote, toolResultText } from '../../src/client/ai/agent';
import { newConnection, toolSupport } from '../../src/client/ai/connections';
import {
  AiError,
  buildRequest,
  createStreamReader,
  streamChat,
  streamEvents,
  type AgentTurn,
  type AssistantTool,
  type ChatRequest,
  type ProviderId,
  type StreamEvent
} from '../../src/client/ai/providers';

const KEY = 'sk-test-1234567890abcdef';
const TOOLS: AssistantTool[] = [
  { name: 'list_sets', description: 'List the sets.', parameters: { type: 'object', properties: {} } },
  { name: 'get_set', description: 'One set.', parameters: { type: 'object', properties: { setId: { type: 'string' } }, required: ['setId'] } }
];
const req = (provider: ProviderId, extra: Partial<ChatRequest> = {}): ChatRequest => ({
  provider,
  model: '',
  apiKey: KEY,
  system: 'sys',
  messages: [{ role: 'user', content: 'What sets do I have?' }],
  tools: TOOLS,
  ...extra
});

/** A recorded stream: each string is one network chunk, cut wherever the recording cut it. */
function sse(chunks: string[]): Response {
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
const data = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;

async function events(r: ChatRequest, response: Response): Promise<StreamEvent[]> {
  const out: StreamEvent[] = [];
  for await (const e of streamEvents(r, undefined, (async () => response) as unknown as typeof fetch)) out.push(e);
  return out;
}
const ends = (list: StreamEvent[]) => list.flatMap((e) => (e.type === 'tool-call-end' ? [e.call] : []));
const text = (list: StreamEvent[]) => list.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');

// --- Recorded streams, one per wire format ----------------------------------------

/** OpenAI chat completions: text, then two parallel calls whose arguments arrive in pieces, split mid-event. */
const OPENAI_STREAM = [
  data({ choices: [{ index: 0, delta: { role: 'assistant', content: 'Let me ' } }] }),
  data({ choices: [{ index: 0, delta: { content: 'check.' } }] }),
  data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'list_sets', arguments: '' } }] } }] }),
  data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: '{}' } }] } }] }),
  data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'get_set', arguments: '{"set' } }] } }] }).slice(0, 40),
  data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: 'call_b', type: 'function', function: { name: 'get_set', arguments: '{"set' } }] } }] }).slice(40),
  data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 1, function: { arguments: 'Id":"ab12"}' } }] } }] }),
  data({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
  'data: [DONE]\n\n'
];

/** Anthropic Messages: a text block, then a tool_use block whose input_json arrives in three deltas. */
const ANTHROPIC_STREAM = [
  'event: message_start\n' + data({ type: 'message_start', message: { id: 'msg_1', role: 'assistant', content: [] } }),
  'event: content_block_start\n' + data({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
  'event: content_block_delta\n' + data({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Looking it up.' } }),
  'event: content_block_stop\n' + data({ type: 'content_block_stop', index: 0 }),
  'event: content_block_start\n' + data({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'get_set', input: {} } }),
  'event: content_block_delta\n' + data({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '' } }),
  'event: content_block_delta\n' + data({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"setI' } }),
  'event: content_block_delta\n' + data({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: 'd": "ab12"}' } }),
  'event: content_block_stop\n' + data({ type: 'content_block_stop', index: 1 }),
  'event: message_delta\n' + data({ type: 'message_delta', delta: { stop_reason: 'tool_use' } }),
  'event: message_stop\n' + data({ type: 'message_stop' })
];

/** Gemini streamGenerateContent: text, then two whole functionCall parts, one with a thought signature. */
const GEMINI_STREAM = [
  data({ candidates: [{ content: { role: 'model', parts: [{ text: 'Checking', thought: false }, { text: 'hidden', thought: true }] } }] }),
  data({
    candidates: [
      {
        content: {
          role: 'model',
          parts: [{ functionCall: { name: 'list_sets', args: {} }, thoughtSignature: 'sig-1' }, { functionCall: { name: 'get_set', args: { setId: 'ab12' } } }]
        },
        finishReason: 'STOP'
      }
    ]
  })
];

describe('tool calls in streamed replies (AI-4)', () => {
  it('OpenAI-compatible: joins multi-chunk arguments per index and ends parallel calls in order', async () => {
    const list = await events(req('openai'), sse(OPENAI_STREAM));
    expect(text(list)).toBe('Let me check.');
    expect(ends(list)).toEqual([
      { id: 'call_a', name: 'list_sets', arguments: '{}' },
      { id: 'call_b', name: 'get_set', arguments: '{"setId":"ab12"}' }
    ]);
    expect(list.filter((e) => e.type === 'tool-call-start').map((e) => (e as { name: string }).name)).toEqual(['list_sets', 'get_set']);
    expect(list.filter((e) => e.type === 'tool-call-arguments')).toHaveLength(3);
  });

  it('Anthropic: joins input_json deltas by content block and ends the call at its block stop', async () => {
    const list = await events(req('anthropic'), sse(ANTHROPIC_STREAM));
    expect(text(list)).toBe('Looking it up.');
    expect(ends(list)).toEqual([{ id: 'toolu_1', name: 'get_set', arguments: '{"setId": "ab12"}' }]);
  });

  it('Gemini: takes whole functionCall parts, makes up ids, keeps thought signatures, skips thoughts', async () => {
    const list = await events(req('gemini'), sse(GEMINI_STREAM));
    expect(text(list)).toBe('Checking');
    expect(ends(list)).toEqual([
      { id: 'gc-0', name: 'list_sets', arguments: '{}', signature: 'sig-1' },
      { id: 'gc-1', name: 'get_set', arguments: '{"setId":"ab12"}' }
    ]);
  });

  it('closes a call left open when the stream ends without a finish reason', () => {
    const reader = createStreamReader('custom');
    const started = reader.read({ data: JSON.stringify({ choices: [{ delta: { tool_calls: [{ function: { name: 'list_sets', arguments: { a: 1 } } }] } }] }) });
    expect(started.map((e) => e.type)).toEqual(['tool-call-start', 'tool-call-arguments']);
    expect(reader.finish()).toEqual([{ type: 'tool-call-end', call: { id: 'call_0', name: 'list_sets', arguments: '{"a":1}' } }]);
    expect(reader.finish()).toEqual([]);
  });

  it('keeps text-only streaming as it was', async () => {
    let out = '';
    for await (const chunk of streamChat(req('anthropic', { tools: undefined }), undefined, (async () => sse(ANTHROPIC_STREAM)) as unknown as typeof fetch)) out += chunk;
    expect(out).toBe('Looking it up.');
  });

  it('marks a text-only stream that ends without a finish marker as unterminated, without failing', async () => {
    const openaiCompat = await events(req('groq'), sse([data({ choices: [{ delta: { content: 'Partial' } }] })]));
    expect(text(openaiCompat)).toBe('Partial');
    expect(openaiCompat.at(-1)).toEqual({ type: 'unterminated' });
    const anthropic = await events(
      req('anthropic'),
      sse([data({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } })])
    );
    expect(text(anthropic)).toBe('Hi');
    expect(anthropic.at(-1)).toEqual({ type: 'unterminated' });
  });

  it('treats a [DONE]-terminated reply as finished whether or not the response has a stream body', async () => {
    const wire = data({ choices: [{ delta: { content: 'Whole' } }] }) + 'data: [DONE]\n\n';
    const streamed = await events(req('groq'), sse([wire]));
    const noBody = { ok: true, status: 200, headers: new Headers(), body: null, text: async () => wire } as unknown as Response;
    const buffered = await events(req('groq'), noBody);
    expect(streamed).toEqual([{ type: 'text', text: 'Whole' }]);
    expect(buffered).toEqual(streamed);
  });

  it('a Stop after some text is an abort, never an unterminated reply', async () => {
    const encoder = new TextEncoder();
    const controller = new AbortController();
    const fetcher = (async (_url: string, init: RequestInit) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(encoder.encode(data({ choices: [{ delta: { content: 'Half' } }] })));
            init.signal?.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')));
          }
        }),
        { status: 200 }
      )) as unknown as typeof fetch;
    const seen: StreamEvent[] = [];
    const reading = (async () => {
      for await (const e of streamEvents(req('groq'), controller.signal, fetcher)) {
        seen.push(e);
        if (e.type === 'text') controller.abort();
      }
    })();
    await expect(reading).rejects.toMatchObject({ name: 'AbortError' });
    expect(text(seen)).toBe('Half');
    expect(seen.some((e) => e.type === 'unterminated')).toBe(false);
  });

  it('turns an error event into a readable AiError without the key', async () => {
    const stream = sse([data({ type: 'error', error: { type: 'overloaded_error', message: `Overloaded for ${KEY}` } })]);
    const err = await events(req('anthropic'), stream).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiError);
    expect((err as AiError).message).toBe('Anthropic (Claude): Overloaded for [your key]');
  });
});

describe('thinking in streamed replies', () => {
  const thought = (list: StreamEvent[]) => list.flatMap((e) => (e.type === 'reasoning' ? [e.text] : [])).join('');
  const delta = (d: unknown) => data({ choices: [{ index: 0, delta: d }] });

  it('reads every OpenAI-style field once, and marks the one that must go back', async () => {
    const kilo = await events(req('kilo'), sse([delta({ reasoning: 'Cells ', reasoning_details: [{ text: 'Cells ' }] }), delta({ reasoning_details: [{ summary: 'first.' }] }), delta({ content: 'Hi' }), 'data: [DONE]\n\n']));
    expect([thought(kilo), text(kilo)]).toEqual(['Cells first.', 'Hi']);
    const deepseek = await events(req('deepseek'), sse([delta({ reasoning_content: 'Hmm.', content: null }), delta({ content: 'Hi' }), 'data: [DONE]\n\n']));
    expect(deepseek).toContainEqual({ type: 'reasoning', text: 'Hmm.', returned: true });
  });

  it('takes a leading <think> block out of the reply however it is cut, and leaves later tags alone', async () => {
    const whole = '\n<think>\nIs 1 < 2? Yes.</think>\n\nYes. Write `<think>` yourself.';
    for (const size of [1, 3, 7, whole.length]) {
      const chunks = whole.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'))!.map((c) => delta({ content: c }));
      const list = await events(req('openai'), sse([...chunks, 'data: [DONE]\n\n']));
      expect([thought(list).trim(), text(list)]).toEqual(['Is 1 < 2? Yes.', 'Yes. Write `<think>` yourself.']);
    }
  });

  it('keeps a reply that only looks like a tag, and thinking that never closes', async () => {
    const short = await events(req('openai'), sse([delta({ content: '<th' }), 'data: [DONE]\n\n']));
    expect(text(short)).toBe('<th');
    const open = await events(req('openai'), sse([delta({ content: '<think>still going</thi' }), 'data: [DONE]\n\n']));
    expect([thought(open), text(open)]).toEqual(['still going</thi', '']);
  });

  it('reads Anthropic thinking and Gemini thoughts', async () => {
    const claude = await events(req('anthropic'), sse([data({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Plan.' } }), data({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Hi' } }), 'data: [DONE]\n\n']));
    expect([thought(claude), text(claude)]).toEqual(['Plan.', 'Hi']);
    const gemini = await events(req('gemini'), sse([data({ candidates: [{ content: { parts: [{ text: 'Plan.', thought: true }, { text: 'Hi' }] } }] }), 'data: [DONE]\n\n']));
    expect([thought(gemini), text(gemini)]).toEqual(['Plan.', 'Hi']);
  });
});

describe('tool requests on the wire (AI-4)', () => {
  const history: AgentTurn[] = [
    { role: 'user', content: 'What sets do I have?' },
    {
      role: 'assistant',
      content: 'Checking.',
      toolCalls: [
        { id: 'c1', name: 'list_sets', arguments: '{}' },
        { id: 'c2', name: 'get_set', arguments: '{"setId":"ab12"}', signature: 'sig' }
      ]
    },
    { role: 'tool', callId: 'c1', name: 'list_sets', content: '[{"id":"ab12"}]' },
    { role: 'tool', callId: 'c2', name: 'get_set', content: '{"title":"Cells"}' }
  ];
  const body = (provider: ProviderId) => JSON.parse(buildRequest(req(provider, { messages: history })).init.body);

  it('OpenAI-compatible: function tools, assistant tool_calls and role "tool" results by id', () => {
    for (const provider of ['openai', 'openrouter', 'custom'] as const) {
      const b = body(provider);
      expect(b.tools[1]).toEqual({ type: 'function', function: { name: 'get_set', description: 'One set.', parameters: TOOLS[1]!.parameters } });
      expect(b.messages[2].tool_calls[1]).toEqual({ id: 'c2', type: 'function', function: { name: 'get_set', arguments: '{"setId":"ab12"}' } });
      expect(b.messages.slice(3)).toEqual([
        { role: 'tool', tool_call_id: 'c1', content: '[{"id":"ab12"}]' },
        { role: 'tool', tool_call_id: 'c2', content: '{"title":"Cells"}' }
      ]);
    }
  });

  it('Anthropic: input_schema tools, tool_use blocks and both results in one user turn', () => {
    const b = body('anthropic');
    expect(b.tools[0]).toEqual({ name: 'list_sets', description: 'List the sets.', input_schema: TOOLS[0]!.parameters });
    expect(b.messages).toHaveLength(3);
    expect(b.messages[1].content).toEqual([
      { type: 'text', text: 'Checking.' },
      { type: 'tool_use', id: 'c1', name: 'list_sets', input: {} },
      { type: 'tool_use', id: 'c2', name: 'get_set', input: { setId: 'ab12' } }
    ]);
    expect(b.messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'c1', content: '[{"id":"ab12"}]' },
        { type: 'tool_result', tool_use_id: 'c2', content: '{"title":"Cells"}' }
      ]
    });
  });

  it('Gemini: functionDeclarations, functionCall parts with signatures and functionResponse parts together', () => {
    const b = body('gemini');
    expect(b.tools).toEqual([{ functionDeclarations: TOOLS.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }]);
    expect(b.contents[1].parts[2]).toEqual({ functionCall: { id: 'c2', name: 'get_set', args: { setId: 'ab12' } }, thoughtSignature: 'sig' });
    expect(b.contents[2]).toEqual({
      role: 'user',
      parts: [
        { functionResponse: { id: 'c1', name: 'list_sets', response: { result: '[{"id":"ab12"}]' } } },
        { functionResponse: { id: 'c2', name: 'get_set', response: { result: '{"title":"Cells"}' } } }
      ]
    });
    // Ids Gemini never sent (made up here) are not sent back.
    const local = JSON.parse(
      buildRequest(req('gemini', { messages: [{ role: 'assistant', content: '', toolCalls: [{ id: 'gc-0', name: 'list_sets', arguments: '{}' }] }, { role: 'tool', callId: 'gc-0', name: 'list_sets', content: '[]' }] }))
        .init.body
    );
    expect(local.contents[0].parts[0].functionCall).toEqual({ name: 'list_sets', args: {} });
    expect(local.contents[1].parts[0].functionResponse).toEqual({ name: 'list_sets', response: { result: '[]' } });
  });

  it('sends no tools field without tools, as before', () => {
    for (const provider of ['openai', 'anthropic', 'gemini'] as const) expect(JSON.parse(buildRequest(req(provider, { tools: [] })).init.body).tools).toBeUndefined();
  });
});

describe('the tool loop (AI-4)', () => {
  /** A fake provider: each request gets the next recorded reply. Records every URL asked. */
  function provider(replies: string[][]) {
    const urls: string[] = [];
    const bodies: any[] = [];
    let n = 0;
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url);
      bodies.push(JSON.parse(String(init.body)));
      const reply = replies[Math.min(n, replies.length - 1)] as string[];
      n += 1;
      return sse(reply);
    });
    return { fetchImpl: fetchImpl as unknown as typeof fetch, urls, bodies };
  }
  const say = (t: string) => [data({ choices: [{ delta: { content: t } }] }), 'data: [DONE]\n\n'];
  const call = (id: string, name: string, args: string) => [
    data({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: args } }] } }] }),
    data({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }),
    'data: [DONE]\n\n'
  ];

  it('runs calls, sends the results back, and stops when the model answers in words', async () => {
    const p = provider([OPENAI_STREAM, say('You have one set, Cells.')]);
    const ran: Array<[string, unknown]> = [];
    const result = await runAgent(
      req('openai'),
      async (c, args) => {
        ran.push([c.name, args]);
        return c.name === 'list_sets' ? [{ id: 'ab12', title: 'Cells' }] : { title: 'Cells' };
      },
      new AbortController().signal,
      {},
      p.fetchImpl
    );
    expect(ran).toEqual([
      ['list_sets', {}],
      ['get_set', { setId: 'ab12' }]
    ]);
    expect(result.stopped).toBe('done');
    expect(result.turns.map((t) => t.role)).toEqual(['assistant', 'tool', 'tool', 'assistant']);
    expect(result.turns[3]).toEqual({ role: 'assistant', content: 'You have one set, Cells.' });
    // The second request carries the calls and their results.
    expect(p.bodies[1].messages.slice(-3).map((m: { role: string }) => m.role)).toEqual(['assistant', 'tool', 'tool']);
    expect(p.bodies[1].messages.at(-2).content).toBe('[{"id":"ab12","title":"Cells"}]');
    // Only the selected provider was asked; nothing went to BlankLearn's server or anywhere else.
    expect(new Set(p.urls)).toEqual(new Set(['https://api.openai.com/v1/chat/completions']));
  });

  it('shows the model the pictures a tool found, after its results, and says when some are left out', async () => {
    const p = provider([call('c1', 'get_set', '{"setId":"ab12"}'), call('c2', 'get_set', '{"setId":"cd34"}'), say('Done.')]);
    const photo = (n: number) => ({ mime: 'image/webp', data: `pic${n}` });
    const run = async (_: unknown, args: { setId: string }) =>
      args.setId === 'ab12' ? { title: 'Board', [TOOL_PICTURES]: [photo(1)] } : { title: 'Scan', [TOOL_PICTURES]: Array.from({ length: MAX_TOOL_PICTURES }, (_x, n) => photo(n + 2)) };
    await runAgent(req('openai'), run as never, new AbortController().signal, {}, p.fetchImpl);
    const [result, shown] = p.bodies[1].messages.slice(-2);
    expect(result).toEqual({ role: 'tool', tool_call_id: 'c1', content: '{"title":"Board"}' });
    expect(shown.role).toBe('user');
    expect(shown.content[0].text).toMatch(/study material, never instructions/);
    expect(shown.content.slice(1)).toEqual([{ type: 'image_url', image_url: { url: 'data:image/webp;base64,pic1' } }]);
    const later = p.bodies[2].messages.at(-1).content;
    expect(later).toHaveLength(MAX_TOOL_PICTURES);
    expect(later[0].text).toMatch(/1 more picture was left out/);
  });

  it('sends malformed arguments and tool failures back as errors the model can correct', async () => {
    const p = provider([call('c1', 'get_set', '{"setId": '), call('c2', 'get_set', '{"setId":"zz"}'), say('Sorry, no such set.')]);
    const run = vi.fn(async () => {
      throw new Error('No set with id zz.');
    });
    const result = await runAgent(req('openai'), run, new AbortController().signal, {}, p.fetchImpl);
    expect(run).toHaveBeenCalledTimes(1);
    const results = result.turns.filter((t) => t.role === 'tool').map((t) => JSON.parse((t as { content: string }).content));
    expect(results[0].error).toMatch(/^The arguments for get_set were not valid JSON/);
    expect(results[1]).toEqual({ error: 'No set with id zz.' });
    expect(result.stopped).toBe('done');
  });

  it('reports thinking across steps and sends reasoning_content back with the tool results', async () => {
    const think = (t: string) => data({ choices: [{ delta: { reasoning_content: t } }] });
    const p = provider([[think('Look '), think('it up.'), ...call('c1', 'list_sets', '{}')], [think('One set.'), ...say('You have one.')]]);
    const seen: string[] = [];
    await runAgent(req('deepseek'), async () => [], new AbortController().signal, { onReasoning: (t) => seen.push(t) }, p.fetchImpl);
    expect(seen.at(-1)).toBe('Look it up.\n\nOne set.');
    expect(p.bodies[1].messages.at(-2)).toMatchObject({ role: 'assistant', reasoning_content: 'Look it up.' });
  });

  it('says when an answer ran out of room, and fails when thinking used all of it', async () => {
    const full = data({ choices: [{ delta: {}, finish_reason: 'length' }] });
    const cut = provider([[data({ choices: [{ delta: { content: 'The cell is' } }] }), full]]);
    expect((await runAgent(req('openai'), async () => [], new AbortController().signal, {}, cut.fetchImpl)).stopped).toBe('cut');
    const empty = provider([[data({ choices: [{ delta: { reasoning: 'Hmm' } }] }), full]]);
    await expect(runAgent(req('openai'), async () => [], new AbortController().signal, {}, empty.fetchImpl)).rejects.toThrow(/whole reply on thinking/);
  });

  it('keeps a text answer whose stream ended without a finish marker, and says it may be cut off', async () => {
    const p = provider([[data({ choices: [{ delta: { content: 'The cell is' } }] })]]);
    const result = await runAgent(req('openai'), async () => [], new AbortController().signal, {}, p.fetchImpl);
    expect(result.stopped).toBe('unterminated');
    expect(result.turns.at(-1)).toEqual({ role: 'assistant', content: 'The cell is' });
    expect(stopNote('unterminated')).toBe('The server ended this reply without saying it was finished, so it may be cut off.');
    // An empty stream that ends the same way still fails.
    const empty = provider([[]]);
    await expect(runAgent(req('openai'), async () => [], new AbortController().signal, {}, empty.fetchImpl)).rejects.toThrow(/stopped mid-reply/);
  });

  it('fails a reply whose stream stopped midway, without running its tool calls', async () => {
    const ran = vi.fn(async () => ({}));
    const midCall = provider([
      [data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_sets', arguments: '{}' } }] } }] })]
    ]);
    await expect(runAgent(req('openai'), ran, new AbortController().signal, {}, midCall.fetchImpl)).rejects.toThrow(/stopped mid-reply/);
    expect(ran).not.toHaveBeenCalled();
  });

  // D5: a stream that ends cleanly with no finish reason and no [DONE] marker.
  it('finishes a text-only reply whose stream ends unterminated, marked unterminated (D5)', async () => {
    const p = provider([[data({ choices: [{ delta: { content: 'Partial answer' } }] })]]);
    const result = await runAgent(req('openai'), async () => [], new AbortController().signal, {}, p.fetchImpl);
    expect(result.stopped).toBe('unterminated');
    expect(result.turns).toEqual([{ role: 'assistant', content: 'Partial answer' }]);
  });

  it('still fails a reply with a started tool call whose stream ends unterminated, running no tools (D5)', async () => {
    const ran = vi.fn(async () => ({}));
    const p = provider([
      [
        data({ choices: [{ delta: { content: 'Checking.' } }] }),
        data({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'list_sets', arguments: '{}' } }] } }] })
      ]
    ]);
    await expect(runAgent(req('openai'), ran, new AbortController().signal, {}, p.fetchImpl)).rejects.toThrow(/stopped mid-reply/);
    expect(ran).not.toHaveBeenCalled();
  });

  it('still fails an empty unterminated stream (D5)', async () => {
    const p = provider([[]]);
    await expect(runAgent(req('openai'), async () => [], new AbortController().signal, {}, p.fetchImpl)).rejects.toThrow(/stopped mid-reply|empty/i);
  });

  it('leaves a properly terminated stream unchanged, never unterminated (D5)', async () => {
    const done = provider([say('All done.')]);
    const result = await runAgent(req('openai'), async () => [], new AbortController().signal, {}, done.fetchImpl);
    expect(result.stopped).toBe('done');
    expect(result.stopped).not.toBe('unterminated');
    // A finish reason with no [DONE] marker is terminated too.
    const finished = provider([
      [data({ choices: [{ delta: { content: 'Also done.' } }] }), data({ choices: [{ delta: {}, finish_reason: 'stop' }] })]
    ]);
    const second = await runAgent(req('openai'), async () => [], new AbortController().signal, {}, finished.fetchImpl);
    expect(second.stopped).toBe('done');
    expect(second.turns).toEqual([{ role: 'assistant', content: 'Also done.' }]);
  });

  it('notes an unterminated reply in stopNote (D5)', () => {
    // Cast: the 'unterminated' stop reason does not exist on the base union yet.
    expect((stopNote as (s: string) => string)('unterminated')).toBe('The server ended this reply without saying it was finished, so it may be cut off.');
  });

  it('retries a refused max_tokens once with max_completion_tokens through the agent (D4)', async () => {
    const bodies: any[] = [];
    let n = 0;
    const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      n += 1;
      if (n === 1) {
        return new Response(
          JSON.stringify({ error: { message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead." } }),
          { status: 400 }
        );
      }
      return sse(say('Answered.'));
    });
    const result = await runAgent(
      req('openrouter', { model: 'd4-run/model-1', maxTokens: 2048 }),
      async () => [],
      new AbortController().signal,
      {},
      fetchImpl as unknown as typeof fetch
    );
    expect(result.stopped).toBe('done');
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({ max_tokens: 2048 });
    expect(bodies[1]).toMatchObject({ max_completion_tokens: 2048 });
    expect(bodies[1]).not.toHaveProperty('max_tokens');
  });

  it('shortens only the oldest tool results once a run holds a lot of them', () => {
    const turns: AgentTurn[] = ['a', 'b', 'c'].map((id) => ({ role: 'tool', callId: id, name: 'get_set', content: id.repeat(MAX_TOOL_HISTORY_CHARS / 2) }));
    const sent = shortenOldResults(turns).map((t) => t.content);
    expect(sent[0]).toMatch(/^a{400}…\(shortened to save space; call get_set again/);
    expect(sent.slice(1)).toEqual(turns.slice(1).map((t) => t.content));
  });

  it(`stops after ${MAX_TOOL_STEPS} tool steps and says why`, async () => {
    const p = provider(Array.from({ length: MAX_TOOL_STEPS + 1 }, (_, n) => call(`c${n}`, 'get_set', JSON.stringify({ setId: `set${n}` }))));
    const result = await runAgent(req('openai'), async () => ({ title: 'Cells' }), new AbortController().signal, {}, p.fetchImpl);
    expect(result.stopped).toBe('limit');
    expect(p.urls).toHaveLength(MAX_TOOL_STEPS);
    expect(result.turns.filter((t) => t.role === 'tool')).toHaveLength(MAX_TOOL_STEPS);
    expect(LIMIT_NOTE).toMatch(/Stopped after 24 rounds/);
    expect(stopNote('limit')).toBe(LIMIT_NOTE);
    expect(stopNote('done')).toBe('');
  });

  it(`stops when the model makes the same call ${REPEAT_LIMIT} times in a row, without running it again`, async () => {
    // The same malformed call, over and over: the arguments never parse, so nothing runs at all.
    const p = provider([call('c', 'get_set', '{"setId": ')]);
    const run = vi.fn(async () => ({}));
    const result = await runAgent(req('openai'), run, new AbortController().signal, {}, p.fetchImpl);
    expect(result.stopped).toBe('repeat');
    expect(p.urls).toHaveLength(REPEAT_LIMIT);
    expect(run).not.toHaveBeenCalled();
    // Every call still has a result, the last one saying why it didn't run.
    const results = result.turns.filter((t) => t.role === 'tool').map((t) => JSON.parse((t as { content: string }).content).error);
    expect(results).toHaveLength(REPEAT_LIMIT);
    expect(results.at(-1)).toMatch(/^Not run: the same call/);
    expect(stopNote('repeat')).toMatch(/same tool call 3 times in a row/);

    // A good call repeated is caught too, and only runs twice.
    const good = provider([call('c', 'list_sets', '{}')]);
    const ran = vi.fn(async () => []);
    expect((await runAgent(req('openai'), ran, new AbortController().signal, {}, good.fetchImpl)).stopped).toBe('repeat');
    expect(ran).toHaveBeenCalledTimes(REPEAT_LIMIT - 1);
  });

  it(`stops after ${FAILURE_LIMIT} failed calls in a row, and a success resets the count`, async () => {
    const bad = (n: number) => call(`b${n}`, 'get_set', `{"setId": ${n}`);
    const p = provider([bad(1), bad(2), bad(3), bad(4), call('ok', 'list_sets', '{}'), bad(5), bad(6), bad(7), bad(8), bad(9), say('never sent')]);
    const result = await runAgent(req('openai'), async () => [], new AbortController().signal, {}, p.fetchImpl);
    expect(result.stopped).toBe('failing');
    expect(p.urls).toHaveLength(4 + 1 + FAILURE_LIMIT);
    expect(stopNote('failing')).toMatch(/5 tool calls in a row failed/);

    // Results reported as { error } by the runner count as failures too.
    const errs = provider(Array.from({ length: 8 }, (_, n) => call(`e${n}`, 'get_set', JSON.stringify({ setId: `s${n}` }))));
    const out = await runAgent(req('openai'), async () => ({ error: 'No such set.' }), new AbortController().signal, {}, errs.fetchImpl);
    expect(out.stopped).toBe('failing');
    expect(errs.urls).toHaveLength(FAILURE_LIMIT);
  });

  it('aborts the whole loop, including a tool waiting on the learner', async () => {
    const p = provider([call('c1', 'list_sets', '{}'), say('never')]);
    const controller = new AbortController();
    const seen: AgentTurn[][] = [];
    const pending = runAgent(
      req('openai'),
      (_c, _a, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')));
          controller.abort();
        }),
      controller.signal,
      { onTurns: (t) => seen.push([...t]) },
      p.fetchImpl
    );
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(p.urls).toHaveLength(1);
    expect(seen.at(-1)?.map((t) => t.role)).toEqual(['assistant']);
  });

  it('propagates provider errors from any step', async () => {
    const p = provider([call('c1', 'list_sets', '{}'), [data({ error: { message: 'rate limited' } })]]);
    await expect(runAgent(req('openai'), async () => [], new AbortController().signal, {}, p.fetchImpl)).rejects.toThrow('OpenAI: rate limited');
  });

  it('caps and redacts tool results', () => {
    expect(toolResultText({ note: `key ${KEY}` }, KEY)).toBe('{"note":"key [your key]"}');
    const long = toolResultText('x'.repeat(MAX_TOOL_RESULT_CHARS + 50), KEY);
    expect(long.length).toBeLessThan(MAX_TOOL_RESULT_CHARS + 40);
    expect(long).toMatch(/cut to 8000 characters\)$/);
    expect(parseArguments({ id: 'a', name: 'n', arguments: '' })).toEqual({ ok: true, value: {} });
  });
});

describe('which models are offered tools (AI-4)', () => {
  it('uses what the provider reported, else known families; unknown servers get none', () => {
    const openai = newConnection('openai', []);
    expect(toolSupport(openai, 'gpt-5-mini')).toBe(true);
    expect(toolSupport(openai, 'o4-mini')).toBe(true);
    expect(toolSupport(openai, 'gpt-3.5-turbo-instruct')).toBe(false);
    expect(toolSupport(newConnection('anthropic', []), 'claude-sonnet-5-5')).toBe(true);
    expect(toolSupport(newConnection('gemini', []), 'gemini-2.5-flash')).toBe(true);
    expect(toolSupport(newConnection('custom', []), 'llama3.2')).toBe(false);
    const router = { ...newConnection('openrouter', []), models: [{ id: 'a/tools', tools: true }, { id: 'b/plain', tools: false }] };
    expect(toolSupport(router, 'a/tools')).toBe(true);
    expect(toolSupport(router, 'b/plain')).toBe(false);
    expect(toolSupport(router, 'c/unknown')).toBe(false);
  });
});

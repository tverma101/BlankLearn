import { describe, expect, it, vi } from 'vitest';
import { createPrompt, makeJsonSchema, parseMakeReply } from '../../src/client/ai/create';
import { buildRequest, continuationAddition, parseModelList, streamChat, supportsJsonSchema, type ChatRequest, type ProviderId } from '../../src/client/ai/providers';

const KEY = 'sk-test-1234567890abcdef';

function response(events: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) controller.enqueue(encoder.encode(event));
        controller.close();
      }
    })
  );
}

const data = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const done = 'data: [DONE]\n\n';

function baseRequest(provider: ProviderId): ChatRequest {
  return {
    provider,
    model: 'model-x',
    apiKey: KEY,
    system: 'sys',
    messages: [{ role: 'user', content: 'make cards' }],
    jsonSchema: makeJsonSchema(['cards'])
  };
}

async function collect(req: ChatRequest, responses: Response[]): Promise<{ text: string; bodies: Record<string, unknown>[]; error?: unknown }> {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    const next = responses.shift();
    if (!next) throw new Error('unexpected extra request');
    return next;
  });
  let text = '';
  try {
    for await (const chunk of streamChat(req, undefined, fetchImpl as unknown as typeof fetch)) text += chunk;
    return { text, bodies };
  } catch (error) {
    return { text, bodies, error };
  }
}

describe('structured Make replies', () => {
  it('asks for the requested parts only, in a strict JSON schema', () => {
    const schema = makeJsonSchema(['cards', 'quiz']).schema as { properties: Record<string, unknown>; required: string[] };
    expect(Object.keys(schema.properties)).toEqual(['cards', 'quiz']);
    expect(schema.required).toEqual(['cards', 'quiz']);
    expect(createPrompt({ count: 3, topic: 'cells', parts: ['cards'] }, 'json')).toContain('cards');
    expect(createPrompt({ count: 3, topic: 'cells', parts: ['cards'] }, 'json')).not.toContain('```cards');
  });

  it('sends the schema in each native provider format', () => {
    const jsonSchema = makeJsonSchema(['cards']);
    const openai = JSON.parse(buildRequest({ ...baseRequest('openai'), jsonSchema }).init.body) as Record<string, any>;
    expect(openai.response_format).toMatchObject({ type: 'json_schema', json_schema: { name: 'blanklearn_make', strict: true } });

    const anthropic = JSON.parse(buildRequest({ ...baseRequest('anthropic'), jsonSchema }).init.body) as Record<string, any>;
    expect(anthropic.output_config.format).toMatchObject({ type: 'json_schema', schema: jsonSchema.schema });

    const gemini = JSON.parse(buildRequest({ ...baseRequest('gemini'), jsonSchema }).init.body) as Record<string, any>;
    expect(gemini.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseJsonSchema: jsonSchema.schema });
  });

  it('reads cards and quizzes directly from a JSON-schema reply', () => {
    const reply = JSON.stringify({
      notes: '# Cells\n\n**Mitosis** divides cells.',
      tricks: '## Remember\n\nMy tiny cells divide.',
      cards: [{ term: 'Mitosis', definition: 'Cell division' }],
      quiz: { title: 'Cells', questions: [{ prompt: 'What is mitosis?', choices: ['Cell division', 'Photosynthesis'], answer: 0, why: 'It divides cells.' }] }
    });
    const parsed = parseMakeReply(reply, false, ['notes', 'tricks', 'cards', 'quiz']);
    expect(parsed.notes).toContain('# Cells');
    expect(parsed.tricks).toContain('Remember');
    expect(parsed.cards).toEqual([{ term: 'Mitosis', definition: 'Cell division' }]);
    expect(parsed.quiz?.questions).toEqual([{ prompt: 'What is mitosis?', choices: ['Cell division', 'Photosynthesis'], answer: 0, why: 'It divides cells.' }]);
  });

  it('reads a JSON reply wrapped in one json fence', () => {
    const reply = `\`\`\`json\n${JSON.stringify({ notes: '# Cells', cards: [{ term: 'Mitosis', definition: 'Cell division' }] })}\n\`\`\``;
    const parsed = parseMakeReply(reply, false, ['notes', 'cards']);
    expect(parsed.notes).toBe('# Cells');
    expect(parsed.cards).toEqual([{ term: 'Mitosis', definition: 'Cell division' }]);
  });

  it('keeps finished parts of a reply that is streaming, stopped or missing a selected part', () => {
    const json = JSON.stringify({ notes: '# Cells', cards: [{ term: 'Mitosis', definition: 'Cell division' }, { term: 'Osmosis', definition: 'Water movement' }] });
    const reply = `\`\`\`json\n${json}\n\`\`\``;
    // The learner ticks Quiz after the reply arrived.
    const added = parseMakeReply(reply, false, ['notes', 'cards', 'quiz']);
    expect(added.notes).toBe('# Cells');
    expect(added.cards).toHaveLength(2);
    // From the first finished part on, no cut-off point falls back to raw JSON.
    for (const text of [json, reply]) {
      const first = text.indexOf('"cards"');
      const second = text.indexOf(',{"term":"Osmosis"');
      for (let end = first; end <= text.length; end += 1) {
        for (const streaming of [true, false]) {
          const parsed = parseMakeReply(text.slice(0, end), streaming, ['notes', 'cards']);
          expect(parsed.notes, `cut at ${end}`).toBe('# Cells');
          if (end > second + 2) expect(parsed.cards[0], `cut at ${end}`).toEqual({ term: 'Mitosis', definition: 'Cell division' });
        }
      }
    }
    expect(parseMakeReply(reply.slice(0, reply.indexOf(',{"term":"Osmosis"')), false, ['notes', 'cards']).cards).toHaveLength(1);
  });

  it('keeps a fenced JSON example that is not a whole Make reply as Markdown', () => {
    const example = '```json\n{"notes": "an example field", "id": 3}\n```';
    expect(parseMakeReply(example, false, ['notes']).notes).toContain('"id": 3');
  });

  it('restores LaTeX commands that exact JSON reads as control characters', () => {
    const parsed = parseMakeReply(String.raw`{"notes":"$\frac{1}{2}$ and $\beta$"}`, false, ['notes']);
    expect(parsed.notes).toBe(String.raw`$\frac{1}{2}$ and $\beta$`);
  });

  it('keeps valid JSON tab escapes in structured notes exact', () => {
    const notes = '```python\ndef f():\n\text = 1\n```';
    const parsed = parseMakeReply(JSON.stringify({ notes }), false, ['notes']);
    expect(parsed.notes).toBe(notes);
  });

  it('never keeps a truncated last card from a finished-but-incomplete JSON reply', () => {
    const truncated = '{"notes":"# Cells","cards":[{"term":"A","definition":"one"},{"term":"B","definition":"two and two makes a ver';
    expect(parseMakeReply(truncated, false, ['notes', 'cards']).cards).toEqual([{ term: 'A', definition: 'one' }]);
    // A cut after the cards array closed keeps every finished card.
    const cutLater = '{"cards":[{"term":"A","definition":"one"}],"quiz":{"title":"Q","questions":[{"prompt":"p","choices":["a","b"],"answer":0,"why":"w"}]},"tricks":"cut';
    expect(parseMakeReply(cutLater, false, ['cards', 'quiz']).cards).toEqual([{ term: 'A', definition: 'one' }]);
  });

  it('reads only finished rows from a JSON reply still streaming', () => {
    const partial = '{"cards":[{"term":"a","definition":"b"},{"term":"c","definition":"d"';
    expect(parseMakeReply(partial, true, ['cards']).cards).toEqual([{ term: 'a', definition: 'b' }]);
    expect(parseMakeReply(`${partial.slice(0, -1)}e"}]}`, true, ['cards']).cards).toEqual([
      { term: 'a', definition: 'b' },
      { term: 'c', definition: 'de' }
    ]);
  });

  it('uses OpenRouter structured-output support only when its catalogue says so', () => {
    const models = parseModelList('openrouter', {
      data: [{ id: 'x/y', context_length: 1000, supported_parameters: ['tools', 'structured_outputs'] }]
    });
    expect(models[0]).toMatchObject({ id: 'x/y', tools: true, structured: true });
    expect(supportsJsonSchema('openrouter', 'x/y', models[0])).toBe(true);
    expect(supportsJsonSchema('openrouter', 'x/y', { id: 'x/y' })).toBe(false);
    expect(supportsJsonSchema('openai', 'gpt-5-mini')).toBe(true);
    expect(supportsJsonSchema('openai', 'gpt-3.5-turbo')).toBe(false);
  });

  it('keeps the Markdown parser as the fallback', () => {
    const parsed = parseMakeReply('# Notes\n\n```cards\na | b\n```', false, ['notes', 'cards']);
    expect(parsed.notes).toBe('# Notes');
    expect(parsed.cards).toEqual([{ term: 'a', definition: 'b' }]);
  });

  it('accepts front/back and question/answer card keys in JSON replies', () => {
    const reply = JSON.stringify({
      notes: '# Cells',
      cards: [
        { front: 'Mitosis', back: 'Cell division' },
        { question: 'Osmosis', answer: 'Water movement' }
      ]
    });
    expect(parseMakeReply(reply, false, ['notes', 'cards']).cards).toEqual([
      { term: 'Mitosis', definition: 'Cell division' },
      { term: 'Osmosis', definition: 'Water movement' }
    ]);
  });

  it('reads cards fences with capitals or tildes in Markdown replies', () => {
    expect(parseMakeReply('# Notes\n\n```Cards\na | b\n```', false, ['notes', 'cards'])).toMatchObject({ notes: '# Notes', cards: [{ term: 'a', definition: 'b' }] });
    expect(parseMakeReply('# Notes\n\n~~~cards\na | b\n~~~', false, ['notes', 'cards'])).toMatchObject({ notes: '# Notes', cards: [{ term: 'a', definition: 'b' }] });
  });
});

describe('length-limited replies', () => {
  it('continues an OpenAI-compatible length reply without repeating the schema on the continuation', async () => {
    const first = response([
      data({ choices: [{ delta: { content: '{"cards":' } }] }),
      data({ choices: [{ delta: {}, finish_reason: 'length' }] }),
      done
    ]);
    const second = response([
      data({ choices: [{ delta: { content: '[{"term":"a","definition":"b"}]}' } }] }),
      data({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      done
    ]);
    const result = await collect(baseRequest('openai'), [first, second]);
    expect(result.error).toBeUndefined();
    expect(result.text).toBe('{"cards":[{"term":"a","definition":"b"}]}');
    expect(result.bodies).toHaveLength(2);
    expect(result.bodies[0].response_format).toBeDefined();
    expect(result.bodies[1].response_format).toBeUndefined();
    expect(result.bodies[1].messages).toMatchObject([
      { role: 'system' },
      { role: 'user' },
      { role: 'assistant', content: '{"cards":' },
      { role: 'user', content: expect.stringContaining('Continue exactly') }
    ]);
  });

  it('continues an Anthropic max_tokens reply', async () => {
    const first = response([
      data({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '{"cards":' } }),
      data({ type: 'message_delta', delta: { stop_reason: 'max_tokens' } }),
      data({ type: 'message_stop' })
    ]);
    const second = response([
      data({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '[]}' } }),
      data({ type: 'message_delta', delta: { stop_reason: 'end_turn' } }),
      data({ type: 'message_stop' })
    ]);
    const result = await collect(baseRequest('anthropic'), [first, second]);
    expect(result.error).toBeUndefined();
    expect(result.text).toBe('{"cards":[]}');
    expect(result.bodies).toHaveLength(2);
  });

  it('continues a Gemini MAX_TOKENS reply', async () => {
    const first = response([data({ candidates: [{ content: { parts: [{ text: '{"cards":' }] }, finishReason: 'MAX_TOKENS' }] })]);
    const second = response([data({ candidates: [{ content: { parts: [{ text: '[{"term":"a","definition":"b"}]}' }] }, finishReason: 'STOP' }] })]);
    const result = await collect(baseRequest('gemini'), [first, second]);
    expect(result.error).toBeUndefined();
    expect(result.text).toBe('{"cards":[{"term":"a","definition":"b"}]}');
    expect(result.bodies).toHaveLength(2);
  });

  it('falls back to an unenforced reply when a model rejects the schema parameter', async () => {
    const rejected = new Response(JSON.stringify({ error: { message: 'Unknown parameter: response_format' } }), { status: 400 });
    const markdown = response([
      data({ choices: [{ delta: { content: '# Notes\n\n```cards\na | b\n```' } }] }),
      data({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      done
    ]);
    const result = await collect(baseRequest('openai'), [rejected, markdown]);
    expect(result.error).toBeUndefined();
    expect(result.text).toContain('```cards');
    expect(result.bodies).toHaveLength(2);
    expect(result.bodies[0].response_format).toBeDefined();
    expect(result.bodies[1].response_format).toBeUndefined();
  });

  it('does not mistake an exactly repeated continuation for a finished reply', async () => {
    const partial = '{"cards":[{"term":"a"';
    const repeated = () => response([
      data({ choices: [{ delta: { content: partial } }] }),
      data({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      done
    ]);
    const cut = () => response([
      data({ choices: [{ delta: { content: partial } }] }),
      data({ choices: [{ delta: {}, finish_reason: 'length' }] }),
      done
    ]);
    const result = await collect(baseRequest('openai'), [cut(), repeated(), repeated()]);
    expect(result.error).toBeInstanceOf(Error);
    expect(String((result.error as Error).message)).toContain('cut off');
    expect(result.bodies).toHaveLength(3);
  });

  it('removes a repeated restart or repeated tail from a continuation', () => {
    const before = 'abcdefghijklm';
    expect(continuationAddition(before, `${before}[]}`)).toBe('[]}');
    expect(continuationAddition(before, 'fghijklm[]}')).toBe('[]}');
    // A restart that stops short of the cut-off adds nothing, so the reply stays cut off.
    expect(continuationAddition(before, 'abcdefghij')).toBe('');
  });

  it('clearly reports a reply still cut off after the continuation limit', async () => {
    const cut = () => response([
      data({ choices: [{ delta: { content: '{"cards":' } }] }),
      data({ choices: [{ delta: {}, finish_reason: 'length' }] }),
      done
    ]);
    const result = await collect(baseRequest('openai'), [cut(), cut(), cut()]);
    expect(result.error).toBeInstanceOf(Error);
    expect(String((result.error as Error).message)).toContain('cut off');
    expect(result.bodies).toHaveLength(3);
  });
});

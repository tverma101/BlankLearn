// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { AiError, createStreamReader, streamChat, type ChatRequest, type StreamEvent } from '../../src/client/ai/providers';
import { MAX_PICKED, newConnection, pickModel } from '../../src/client/ai/connections';
import { runTool, type ToolContext } from '../../src/client/ai/tools';
import type { RecentQuiz } from '../../src/client/recent';
import type { SetProgress } from '../../src/client/studyStore';

const KEY = 'sk-audit-key-123456';
const baseReq: ChatRequest = { provider: 'openai', model: 'gpt-5-mini', apiKey: KEY, system: 'sys', messages: [{ role: 'user', content: 'hi' }] };
const data = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;

function endsOf(reader: ReturnType<typeof createStreamReader>, events: Array<{ data: string }>): StreamEvent[] {
  const all: StreamEvent[] = [];
  for (const e of events) all.push(...reader.read(e));
  all.push(...reader.finish());
  return all;
}

describe('audit probes: stream reader', () => {
  it('index-less sequential tool calls keep arguments with their own call', () => {
    // Some compatible servers omit `index` and stream one call at a time,
    // distinguished only by id; each chunk carries a single tool_call.
    const reader = createStreamReader('custom');
    const ev = (v: unknown) => ({ data: JSON.stringify(v) });
    const out = endsOf(reader, [
      ev({ choices: [{ delta: { tool_calls: [{ id: 'call_a', function: { name: 'list_sets', arguments: '{"a":' } }] } }] }),
      ev({ choices: [{ delta: { tool_calls: [{ function: { arguments: '1}' } }] } }] }),
      ev({ choices: [{ delta: { tool_calls: [{ id: 'call_b', function: { name: 'get_set', arguments: '{"set' } }] } }] }),
      ev({ choices: [{ delta: { tool_calls: [{ function: { arguments: 'Id":"ab12"}' } }] } }] })
    ]);
    const ends = out.flatMap((e) => (e.type === 'tool-call-end' ? [e.call] : []));
    expect(ends).toEqual([
      { id: 'call_a', name: 'list_sets', arguments: '{"a":1}' },
      { id: 'call_b', name: 'get_set', arguments: '{"setId":"ab12"}' }
    ]);
  });

  it('adopts a late-arriving real tool call id', () => {
    const reader = createStreamReader('custom');
    const ev = (v: unknown) => ({ data: JSON.stringify(v) });
    const out = endsOf(reader, [
      ev({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'list_sets', arguments: '{' } }] } }] }),
      ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_real', function: { arguments: '}' } }] } }] })
    ]);
    const ends = out.flatMap((e) => (e.type === 'tool-call-end' ? [e.call] : []));
    expect(ends[0]?.id).toBe('call_real');
  });

  it('wraps a mid-stream network failure as a readable AiError', async () => {
    const encoder = new TextEncoder();
    let sent = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(encoder.encode(data({ choices: [{ delta: { content: 'Hel' } }] })));
          return;
        }
        controller.error(new TypeError('network dropped'));
      }
    });
    const res = new Response(body, { status: 200 });
    const fetchImpl = vi.fn(async () => res);
    let text = '';
    const err = await (async () => {
      try {
        for await (const chunk of streamChat(baseReq, undefined, fetchImpl as unknown as typeof fetch)) text += chunk;
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(text).toBe('Hel');
    expect(err).toBeInstanceOf(AiError);
    expect((err as Error).message).toBe('Connection dropped mid-reply.');
  });
});

describe('audit probes: connections and tools', () => {
  it('pickModel at the cap does not silently evict the default', () => {
    let c = newConnection('openai', []);
    for (let i = 0; i < MAX_PICKED - 1; i += 1) c = pickModel(c, `model-${i}`);
    expect(c.picked).toHaveLength(MAX_PICKED);
    const before = [...c.picked];
    const after = pickModel(c, 'one-too-many');
    expect(after.picked).toEqual(before);
    expect(after.picked).toContain(after.defaultModel);
  });

  function toolContext(over: Partial<ToolContext> = {}): ToolContext {
    const set: RecentQuiz = { id: 'ab12cd34', title: 'Cells', sourceMarkdown: '# Cells\n\nText.', difficulty: 50, blankCount: 1, updatedAt: 1, score: null } as RecentQuiz;
    const progress: SetProgress = { starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null, cardCount: null, edits: {}, review: {}, attempts: [] };
    return {
      sets: () => [set],
      progress: () => progress,
      cards: async () => [],
      today: () => 20000,
      dailyGoal: () => 20,
      createSet: vi.fn(async () => ({ setId: 'new00001' })),
      addCards: vi.fn(async () => ({ added: 1, skipped: 0, overflow: 3 })),
      createNotesSet: vi.fn(async () => ({ setId: 'new00002' })),
      moveSet: vi.fn(async () => true),
      folders: () => [{ id: 'folder001', name: 'Biology', parentId: null, createdAt: 1, color: 'cobalt' }],
      notes: () => [{ id: 'note00001', title: 'Cells', body: 'Body', folderId: null, createdAt: 1, updatedAt: 1, setId: null }],
      quizzes: () => [],
      createFolder: vi.fn(() => null),
      createNote: vi.fn(() => { throw new Error('unused'); }),
      createQuiz: vi.fn(() => null),
      moveItem: vi.fn(() => true),
      undoItem: vi.fn(() => true),
      ...over
    } as ToolContext;
  }

  it('add_cards reports overflow cards back to the model', async () => {
    const result = (await runTool('add_cards', { setId: 'ab12cd34', cards: [{ term: 'ATP', definition: 'energy' }] }, toolContext())) as Record<string, unknown>;
    expect(result.overflow).toBe(3);
  });

  it('move_to_folder reports failure when the move did not happen', async () => {
    const ctx = toolContext({ moveItem: vi.fn(() => false) });
    const result = (await runTool('move_to_folder', { kind: 'note', id: 'note00001', folderId: 'folder001' }, ctx)) as Record<string, unknown>;
    expect(result.error).toBeTruthy();
  });
});

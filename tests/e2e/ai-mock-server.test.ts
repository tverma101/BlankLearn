import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runAgent } from '../../src/client/ai/agent';
import { AiError, listModels, streamChat, type ChatRequest } from '../../src/client/ai/providers';
import { PACK, startMockAiServer, type MockAiServer } from './mock-ai-server';

const KEY = 'sk-test-abcdef1234567890';
let mock: MockAiServer;

const request = (model: string): ChatRequest => ({
  provider: 'custom',
  model,
  apiKey: KEY,
  baseUrl: mock.baseUrl,
  system: 'You are a test assistant.',
  messages: [{ role: 'user', content: 'Hello' }]
});

beforeAll(async () => {
  mock = await startMockAiServer();
});

afterAll(async () => {
  await mock.close();
});

describe('the local mock AI server', () => {
  it('discovers models without a key or external request', async () => {
    const models = await listModels('custom', '', mock.baseUrl);
    expect(models.map((m) => m.id)).toEqual([
      'google/gemini-mock-create',
      'mock-401',
      'mock-429',
      'mock-chatux',
      'mock-chatux-slow',
      'mock-citations',
      'mock-delay',
      'mock-design',
      'mock-make',
      'mock-malformed',
      'mock-memory',
      'mock-omni',
      'mock-omni-create',
      'mock-pack',
      'mock-quickmake',
      'mock-recall',
      'mock-recall-bad',
      'mock-robust-retry',
      'mock-robust-slow',
      'mock-robust-stringified',
      'mock-robust-whole',
      'mock-rubric',
      'mock-text',
      'mock-tool',
      'mock-vision-create',
      'mock-vision-library',
      'mock-visuals'
    ]);
    expect(mock.requests.at(-1)?.url).toBe('/v1/models');
  });

  it('streams text through the real client adapter', async () => {
    let text = '';
    for await (const chunk of streamChat(request('mock-text'))) text += chunk;
    expect(text).toBe('Mock reply.');
  });

  it('runs a tool call and sends the result back to the same local server', async () => {
    const ran: Array<[string, unknown]> = [];
    const tools = [{ name: 'list_sets', description: 'List sets.', parameters: { type: 'object', properties: {} } }];
    const result = await runAgent(
      { ...request('mock-tool'), tools },
      async (call, args) => {
        ran.push([call.name, args]);
        return call.name === 'list_sets' ? [{ id: 'ab12', title: 'Cells' }] : { title: 'Cells' };
      },
      new AbortController().signal
    );
    expect(ran).toEqual([
      ['list_sets', {}],
      ['get_set', { setId: 'ab12' }]
    ]);
    expect(result.stopped).toBe('done');
    expect(result.turns.map((t) => t.role)).toEqual(['assistant', 'tool', 'tool', 'assistant']);
    expect(result.turns.at(-1)).toEqual({ role: 'assistant', content: 'Mock reply.' });
  });

  it('saves a whole pack: folder first, then note, set and quiz into it', async () => {
    const ran: Array<[string, unknown]> = [];
    const tools = [
      { name: 'create_folder', description: 'Make a folder.', parameters: { type: 'object', properties: {} } },
      { name: 'create_note', description: 'Save a note.', parameters: { type: 'object', properties: {} } },
      { name: 'create_set', description: 'Save a set.', parameters: { type: 'object', properties: {} } },
      { name: 'create_quiz', description: 'Save a quiz.', parameters: { type: 'object', properties: {} } }
    ];
    const result = await runAgent(
      { ...request('mock-pack'), tools },
      async (call, args) => {
        ran.push([call.name, args]);
        if (call.name === 'create_folder') return { id: 'folder001', name: PACK.folder, parentId: null };
        if (call.name === 'create_note') return { id: 'note00001', title: PACK.noteTitle, folderId: 'folder001' };
        if (call.name === 'create_set') return { setId: 'abc123d4', title: PACK.setTitle, cards: 2, folderId: 'folder001' };
        return { id: 'quiz00001', title: PACK.quizTitle, questions: 1, folderId: 'folder001' };
      },
      new AbortController().signal
    );
    expect(ran).toEqual([
      ['create_folder', { name: PACK.folder }],
      ['create_note', { title: PACK.noteTitle, markdown: PACK.noteMarkdown, folderId: 'folder001' }],
      ['create_set', { title: PACK.setTitle, cards: [...PACK.setCards], folderId: 'folder001' }],
      ['create_quiz', { title: PACK.quizTitle, questions: [...PACK.quizQuestions], folderId: 'folder001' }]
    ]);
    expect(result.stopped).toBe('done');
    expect(result.turns.at(-1)).toEqual({ role: 'assistant', content: PACK.reply });
  });

  it('turns 401 and 429 into readable errors without the key', async () => {
    for (const [model, pattern] of [
      ['mock-401', /rejected the key \(401\)/],
      ['mock-429', /rate limit or credit \(429\)/]
    ] as const) {
      const err = await (async () => {
        try {
          for await (const _chunk of streamChat(request(model), undefined, undefined, async () => {})) {
            // no text expected
          }
        } catch (e) {
          return e;
        }
      })();
      expect(err, model).toBeInstanceOf(AiError);
      expect((err as AiError).message, model).toMatch(pattern);
      expect((err as AiError).message, model).not.toContain(KEY);
    }
  });

  it('stops a slow stream on abort', async () => {
    const controller = new AbortController();
    const pending = (async () => {
      for await (const _chunk of streamChat(request('mock-delay'), controller.signal)) {
        // wait for the delayed first chunk
      }
    })();
    setTimeout(() => controller.abort(), 40);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('never puts the key in a URL or request body, and never leaves the local mock host', () => {
    expect(mock.requests.length).toBeGreaterThan(0);
    for (const request of mock.requests) {
      expect(request.url).not.toContain(KEY);
      expect(JSON.stringify(request.body ?? {})).not.toContain(KEY);
      if (request.url === '/v1/chat/completions') {
        expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
      } else {
        expect(request.url).toBe('/v1/models');
      }
    }
  });
});

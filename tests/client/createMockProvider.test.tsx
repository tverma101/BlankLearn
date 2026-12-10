// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Create from '../../src/client/components/Create';
import { forgetAllKeys } from '../../src/client/ai/keyStore';
import { loadCreations, newCreation, saveCreations } from '../../src/client/ai/create';
import type { AiSettings } from '../../src/client/ai/connections';
import { applyCardEdits, extractCards } from '../../src/core/facts';
import { startMockAiServer, type MockAiServer } from '../e2e/mock-ai-server';
import { makeGenerateResponse } from './fixtures';

const NOTES = '# Cells\n\n- **Mitochondria**: makes ATP\n- **Ribosome**: makes proteins\n- **Nucleus**: holds DNA\n';
const SETS = [{ id: 'aaaa1111', title: 'Cells', sourceMarkdown: NOTES }];

function provider(mock: MockAiServer, model: string): AiSettings {
  return {
    connections: [
      {
        id: 'mock',
        type: 'custom',
        name: 'Mock provider',
        baseUrl: mock.baseUrl,
        picked: [model],
        defaultModel: model,
        models: [],
        fetchedAt: null,
        disabled: false,
        test: null
      }
    ],
    active: { connectionId: 'mock', model }
  };
}

/** Serve the public study routes locally; provider calls go to the real mock server. */
function installRoutes(mock: MockAiServer) {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(mock.baseUrl)) return original(url, init);
      calls.push({ url, init });
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      switch (url) {
        case '/api/cards':
          return { ok: true, status: 200, text: async () => JSON.stringify({ cards: applyCardEdits(extractCards(body.sourceMarkdown), body.edits) }) } as Response;
        case '/api/generate':
          return { ok: true, status: 200, text: async () => JSON.stringify(makeGenerateResponse()) } as Response;
        case '/api/test':
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                testId: 'prepare-test',
                questions: [{ id: 'q1', type: 'written', answerSide: 'term', prompt: 'Which organelle makes ATP?' }],
                warnings: []
              })
          } as Response;
        case '/api/learn/round':
          return {
            ok: true,
            status: 200,
            text: async () =>
              JSON.stringify({
                questions: [{ id: 'l1', cardId: 'card1', type: 'choice', prompt: 'Which organelle makes ATP?', options: ['Nucleus', 'Mitochondria'] }],
                counts: [0, 0, 0, 3],
                done: false
              })
          } as Response;
        default:
          return { ok: false, status: 404, text: async () => '{"code":"NOT_FOUND"}' } as Response;
      }
    })
  );
  return calls;
}

let mock: MockAiServer | null = null;
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await mock?.close();
  mock = null;
});

beforeEach(() => {
  localStorage.clear();
  forgetAllKeys();
});

function mountCreate(ai: AiSettings) {
  return render(
    <Create
      sets={SETS}
      startSetId="aaaa1111"
      ai={ai}
      maxOutputTokens={4_096}
      onAiChange={() => {}}
      onManage={() => {}}
      onPrivacy={() => {}}
      onCreateSet={() => {}}
      onAddCards={() => {}}
      onCreateNotes={() => {}}
    />
  );
}

function renderCreate(ai: AiSettings) {
  mountCreate(ai);
  fireEvent.click(screen.getByRole('radio', { name: 'Complete study set' }));
  fireEvent.click(screen.getByRole('button', { name: 'Create' }));
}

const chatRequests = (server: MockAiServer) => server.requests.filter((request) => request.url === '/v1/chat/completions');

describe('Create complete set against the mock provider', () => {
  it('generates and validates a set for every selected mode', async () => {
    mock = await startMockAiServer();
    const calls = installRoutes(mock);
    renderCreate(provider(mock, 'mock-create'));
    const readiness = await screen.findByRole('region', { name: 'Mode readiness' });
    for (const label of ['Fill-in blanks', 'Flashcards', 'Learn', 'Practice test', 'Match', 'Free recall', 'Spaced review']) {
      expect(within(readiness).getByText(new RegExp(label))).toBeTruthy();
    }
    expect(await screen.findByRole('button', { name: 'Save as set & study' })).toBeTruthy();
    expect(mock.requests.filter((request) => request.url === '/v1/chat/completions')).toHaveLength(1);
    expect(calls.filter((call) => call.url === '/api/test' || call.url === '/api/learn/round')).toHaveLength(2);
  });

  it('validates notes the model wrapped in a Markdown fence without a repair call (#211)', async () => {
    mock = await startMockAiServer();
    const calls = installRoutes(mock);
    renderCreate(provider(mock, 'mock-create-fenced'));
    expect(await screen.findByRole('button', { name: 'Save as set & study' }, { timeout: 5_000 })).toBeTruthy();
    expect(mock.requests.filter((request) => request.url === '/v1/chat/completions')).toHaveLength(1);
    const checked = calls.find((call) => call.url === '/api/cards');
    expect(JSON.parse(String(checked?.init?.body)).sourceMarkdown).toBe(NOTES.trim());
  });

  it('makes one bounded repair when the first mock reply cannot support the modes', async () => {
    mock = await startMockAiServer();
    installRoutes(mock);
    renderCreate(provider(mock, 'mock-create-repair'));
    expect(await screen.findByRole('button', { name: 'Save as set & study' }, { timeout: 5_000 })).toBeTruthy();
    // A later local re-check (here, turning a mode off) is not described as a repair.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Match' }));
    expect(screen.queryByText(/repairing once/)).toBeNull();
    expect(await screen.findByRole('button', { name: 'Save as set & study' })).toBeTruthy();
    const replies = mock.requests.filter((request) => request.url === '/v1/chat/completions');
    expect(replies).toHaveLength(2);
    const repair = replies[1]?.body as { messages?: Array<{ content?: string }> } | undefined;
    expect(repair?.messages?.at(-1)?.content).toMatch(/failed validation/);
  });

  it('shows no Save when the mock provider keeps returning unusable material', async () => {
    mock = await startMockAiServer();
    installRoutes(mock);
    renderCreate(provider(mock, 'mock-create-bad'));
    const readiness = await screen.findByRole('region', { name: 'Mode readiness' }, { timeout: 5_000 });
    expect(within(readiness).getByRole('alert').textContent).toContain('Nothing has been saved');
    expect(screen.queryByRole('button', { name: 'Save as set & study' })).toBeNull();
    expect(mock.requests.filter((request) => request.url === '/v1/chat/completions')).toHaveLength(2);
  });

  it('treats a malformed mock stream as an error without offering Save', async () => {
    mock = await startMockAiServer();
    installRoutes(mock);
    renderCreate(provider(mock, 'mock-malformed'));
    const alert = await screen.findByRole('alert', {}, { timeout: 5_000 });
    expect(alert.textContent).toMatch(/Nothing has been saved|could not read|empty reply/i);
    expect(screen.queryByRole('button', { name: 'Save as set & study' })).toBeNull();
    expect(mock.requests.filter((request) => request.url === '/v1/chat/completions')).toHaveLength(2);
  });

  it('stops a slow mock reply without offering Save', async () => {
    mock = await startMockAiServer();
    installRoutes(mock);
    renderCreate(provider(mock, 'mock-delay'));
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Save as set & study' })).toBeNull();
    expect(mock.requests.filter((request) => request.url === '/v1/chat/completions').length).toBeLessThanOrEqual(1);
  });

  it('offers Save again after reopening a validated set, checking it locally for its own modes (#210)', async () => {
    mock = await startMockAiServer();
    const calls = installRoutes(mock);
    const ai = provider(mock, 'mock-create');
    mountCreate(ai);
    fireEvent.click(screen.getByRole('radio', { name: 'Complete study set' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Match' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('button', { name: 'Save as set & study' })).toBeTruthy();
    await waitFor(() => expect(loadCreations()[0]?.state.turns.at(-1)?.role).toBe('assistant'));
    expect(loadCreations()[0]?.state.modes).not.toContain('match');

    cleanup();
    calls.length = 0;
    mountCreate(ai);
    expect(await screen.findByRole('button', { name: 'Save as set & study' })).toBeTruthy();
    const readiness = screen.getByRole('region', { name: 'Mode readiness' });
    expect(within(readiness).queryByText(/Match/)).toBeNull();
    expect(within(readiness).getByText(/Free recall/)).toBeTruthy();
    expect((screen.getByRole('checkbox', { name: 'Match' }) as HTMLInputElement).checked).toBe(false);
    expect(calls.filter((call) => call.url === '/api/cards')).toHaveLength(1);
    expect(chatRequests(mock)).toHaveLength(1);
  });

  it('keeps each reopened creation\'s readiness to itself (#210)', async () => {
    mock = await startMockAiServer();
    const calls = installRoutes(mock);
    const complete = (topic: string, reply: string, id: string, now: number) =>
      newCreation({ kind: 'complete', count: 20, topic, setId: null, turns: [{ role: 'user', content: topic }, { role: 'assistant', content: reply }] }, { id, now });
    // An older save from before modes were kept: it is checked for every mode.
    saveCreations([complete('good notes', NOTES, 'good', 2), complete('bad notes', '# Empty\n\nNothing here.', 'bad', 1)]);
    mountCreate(provider(mock, 'mock-create'));
    expect(await screen.findByRole('button', { name: 'Save as set & study' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'bad notes' }));
    expect(screen.queryByRole('button', { name: 'Save as set & study' })).toBeNull();
    const readiness = await screen.findByRole('region', { name: 'Mode readiness' });
    expect((await within(readiness).findByRole('alert')).textContent).toContain('Nothing has been saved');
    expect(screen.queryByRole('button', { name: 'Save as set & study' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'good notes' }));
    expect(within(screen.getByRole('region', { name: 'Mode readiness' })).queryByRole('alert')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Save as set & study' })).toBeTruthy();
    // One local check per opening: good, bad, good again.
    expect(calls.filter((call) => call.url === '/api/cards')).toHaveLength(3);
    expect(chatRequests(mock)).toHaveLength(0);
  });
});

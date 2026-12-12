// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Create from '../../src/client/components/Create';
import { loadCreations } from '../../src/client/ai/create';
import { parseAiSettings, type AiSettings } from '../../src/client/ai/connections';
import { setApiKey } from '../../src/client/ai/keyStore';
import { startMockAiServer, type MockAiServer } from '../e2e/mock-ai-server';

vi.mock('../../src/client/components/FolderPicker', async () => {
  const React = await import('react');
  type P = { value: string | null; onChange: (id: string | null) => void; label?: string; id?: string };
  return {
    default: ({ value, onChange, label, id }: P) =>
      React.createElement(
        'label',
        null,
        label ?? 'Folder',
        React.createElement(
          'select',
          { 'aria-label': label ?? 'Folder', id, value: value ?? '', onChange: (e: { target: { value: string } }) => onChange(e.target.value || null) },
          React.createElement('option', { value: '' }, 'No folder'),
          React.createElement('option', { value: 'folder1' }, 'Biology')
        )
      )
  };
});

let server: MockAiServer;

/** Local API calls (card extraction) stay local and empty; AI calls go to the mock provider. */
function installRoutes() {
  const realFetch = globalThis.fetch.bind(globalThis);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/api/cards') || url.includes('/api/count')) {
        return new Response(JSON.stringify({ sourceMarkdown: '', cards: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      return realFetch(input, init);
    })
  );
}

function settingsFor(model: string): AiSettings {
  return parseAiSettings({
    connections: [
      { id: 'c1', name: 'Mock', type: 'custom', baseUrl: server.baseUrl, picked: [model], defaultModel: model, models: [{ id: model, ...(model === 'mock-create-json' ? { structured: true } : {}) }], fetchedAt: 1 }
    ],
    active: { connectionId: 'c1', model }
  });
}

function renderCreate(model: string) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(
    <Create
      sets={[]}
      startSetId={null}
      startNoteId={null}
      startFolderId={null}
      ai={settingsFor(model)}
      onAiChange={vi.fn()}
      onManage={vi.fn()}
      onPrivacy={vi.fn()}
      onSave={onSave}
      onAddCards={vi.fn()}
    />
  );
  return { onSave };
}

async function make(topic = 'Cells') {
  fireEvent.change(screen.getByLabelText('What are you studying?'), { target: { value: topic } });
  fireEvent.click(screen.getByRole('button', { name: 'Make' }));
}

beforeAll(async () => {
  server = await startMockAiServer({ port: 0 });
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  localStorage.clear();
  server.requests.length = 0;
  setApiKey('c1', 'sk-test');
  installRoutes();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Create against the mock provider', () => {
  it('makes everything in one request and saves the notes it got', async () => {
    const { onSave } = renderCreate('mock-create');
    await make();
    await screen.findByRole('button', { name: 'Save' });

    const chats = server.requests.filter((r) => r.url?.includes('/chat/completions'));
    expect(chats).toHaveLength(1);
    const messages = (chats[0]?.body as { messages?: Array<{ content: string }> } | undefined)?.messages ?? [];
    const prompt = messages.map((m) => m.content).join('\n');
    expect(prompt).toContain('Make study material about: Cells');
    expect(prompt).toContain('```cards');
    expect(prompt).toContain('```quiz');
    expect(screen.getByText(/Mitochondria/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const made = onSave.mock.calls[0]?.[0] ?? {};
    expect(made.notes).toContain('Mitochondria');
    expect(made).not.toHaveProperty('cards');
    expect(made).not.toHaveProperty('quiz');

    await waitFor(() => expect(loadCreations()).toHaveLength(1));
    const saved = loadCreations()[0];
    expect(saved?.state.topic).toBe('Cells');
    expect(saved?.state.turns).toHaveLength(2);
  });

  it('unwraps notes the model fenced as markdown', async () => {
    const { onSave } = renderCreate('mock-create-fenced');
    await make();
    await screen.findByRole('button', { name: 'Save' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const notes = (onSave.mock.calls[0]?.[0] as { notes?: string } | undefined)?.notes ?? '';
    expect(notes).toContain('# Cells');
    expect(notes).not.toContain('```markdown');
  });

  it('stops a slow stream and closes the connection', async () => {
    renderCreate('mock-delay');
    await make();
    const stop = await screen.findByRole('button', { name: 'Stop' });
    await waitFor(() => expect(server.requests.some((r) => r.url?.includes('/chat/completions'))).toBe(true));
    fireEvent.click(stop);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Make' })).toBeTruthy());
    expect(server.requests.filter((r) => r.url?.includes('/chat/completions'))).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the provider error without leaking the key', async () => {
    renderCreate('mock-401');
    await make();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Incorrect API key');
    expect(alert.textContent).not.toContain('sk-test');
  });

  it('uses a schema-capable mock model and saves structured cards and quiz rows', async () => {
    const { onSave } = renderCreate('mock-create-json');
    await make();
    await screen.findByRole('button', { name: 'Save' });

    const chats = server.requests.filter((r) => r.url?.includes('/chat/completions'));
    expect(chats).toHaveLength(1);
    expect((chats[0]?.body as { response_format?: unknown } | undefined)?.response_format).toMatchObject({ type: 'json_schema' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const made = onSave.mock.calls[0]?.[0] ?? {};
    expect(made.notes).toContain('Mitochondria');
    expect(made.cards).toHaveLength(2);
    expect(made.quiz).toHaveLength(1);
  });

  it('reports a repeatedly cut-off reply and keeps the partial one for the learner', async () => {
    renderCreate('mock-cutoff');
    await make();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('cut off');
    expect(server.requests.filter((r) => r.url?.includes('/chat/completions'))).toHaveLength(3);
    await waitFor(() => expect(loadCreations()).toHaveLength(1));
    const savedAssistant = loadCreations()[0]?.state.turns.find((turn) => turn.role === 'assistant');
    expect(savedAssistant?.content).toContain('Mitochondria');
  });

  it('reports an empty reply instead of saving a placeholder note', async () => {
    renderCreate('mock-empty');
    await make();
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('empty reply');
    await waitFor(() => expect(loadCreations()).toHaveLength(1));
    expect(loadCreations()[0]?.state.turns.some((turn) => turn.role === 'assistant')).toBe(false);
    expect(screen.queryByRole('button', { name: /Save notes/ })).toBeNull();
  });
});

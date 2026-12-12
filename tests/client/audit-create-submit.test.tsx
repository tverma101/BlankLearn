// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Create from '../../src/client/components/Create';
import type { EditorSet } from '../../src/client/components/CardEditor';
import { parseAiSettings, type AiSettings } from '../../src/client/ai/connections';
import { setApiKey } from '../../src/client/ai/keyStore';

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

const SETS: EditorSet[] = [{ id: 'set1', title: 'Biology', sourceMarkdown: '# Biology\n\nCells make energy.' }];
const REPLY = '# Cells\n\nThe mitochondrion makes ATP.';

function settings(): AiSettings {
  return parseAiSettings({
    connections: [
      {
        id: 'c1',
        name: 'Local',
        type: 'custom',
        baseUrl: 'http://ai.test/v1',
        picked: ['m1'],
        defaultModel: 'm1',
        models: [{ id: 'm1' }],
        fetchedAt: 1
      }
    ],
    active: { connectionId: 'c1', model: 'm1' }
  });
}

function sse(text: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`));
      controller.enqueue(enc.encode('data: [DONE]\n\n'));
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function renderCreate(onSave: React.ComponentProps<typeof Create>['onSave']) {
  render(
    <Create
      sets={SETS}
      startSetId="set1"
      startNoteId={null}
      startFolderId={null}
      ai={settings()}
      onAiChange={vi.fn()}
      onManage={vi.fn()}
      onPrivacy={vi.fn()}
      onSave={onSave}
      onAddCards={vi.fn()}
    />
  );
}

beforeEach(() => {
  localStorage.clear();
  setApiKey('c1', 'sk-test');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Make submit', () => {
  it('caps a giant paste into the topic box', () => {
    renderCreate(vi.fn().mockResolvedValue(undefined));
    const area = screen.getByLabelText('What are you studying?') as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'Cells '.repeat(40_000) } });
    expect(area.value.length).toBe(100_000);
  });

  it('starts one stream when Make is pressed twice during the reference fetch', async () => {
    const cardsFetch = deferred<Response>();
    let providerCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/cards')) return cardsFetch.promise;
        providerCalls += 1;
        return sse(REPLY);
      })
    );
    renderCreate(vi.fn().mockResolvedValue(undefined));

    fireEvent.change(screen.getByLabelText('What are you studying?'), { target: { value: 'Cells' } });
    fireEvent.click(screen.getByLabelText('Memory tricks'));
    const make = screen.getByRole('button', { name: 'Make' });
    fireEvent.click(make);
    fireEvent.click(make);

    cardsFetch.resolve(
      new Response(JSON.stringify({ sourceMarkdown: '', cards: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    );
    await screen.findByRole('button', { name: 'Save' });
    expect(providerCalls).toBe(1);
  });

  it('saves once when Save is pressed twice while saving', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/cards')) {
          return new Response(JSON.stringify({ sourceMarkdown: '', cards: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return sse(REPLY);
      })
    );
    const saving = deferred<void>();
    const onSave = vi.fn().mockImplementation(() => saving.promise);
    renderCreate(onSave);

    fireEvent.change(screen.getByLabelText('What are you studying?'), { target: { value: 'Cells' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make' }));
    const save = await screen.findByRole('button', { name: 'Save' });
    fireEvent.click(save);
    fireEvent.click(save);
    saving.resolve();
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });
});

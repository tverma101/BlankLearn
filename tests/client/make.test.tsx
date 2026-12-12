// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Create from '../../src/client/components/Create';
import type { EditorSet } from '../../src/client/components/CardEditor';
import { loadCreations, newCreation, saveCreations } from '../../src/client/ai/create';
import { parseAiSettings, type AiSettings } from '../../src/client/ai/connections';
import { setApiKey } from '../../src/client/ai/keyStore';
import { createNote, noteStore } from '../../src/client/notes';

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

const MAKE_REPLY = `# Cells

The **mitochondrion** makes ATP.

## Energy
- Cells use ATP for work.

\`\`\`cards
Mitochondrion | Makes ATP
Nucleus | Holds DNA
\`\`\`

\`\`\`quiz
{"title":"Cells check","questions":[{"prompt":"What makes ATP?","choices":["Nucleus","Mitochondria"],"answer":1,"why":"Mitochondria make ATP."},{"prompt":"Where is DNA held?","choices":["Nucleus","Golgi"],"answer":0,"why":"The nucleus holds DNA."}]}
\`\`\``;

function settings(context?: number): AiSettings {
  return parseAiSettings({
    connections: [
      {
        id: 'c1',
        name: 'Local',
        type: 'custom',
        baseUrl: 'http://ai.test/v1',
        picked: ['m1'],
        defaultModel: 'm1',
        models: context === undefined ? [{ id: 'm1' }] : [{ id: 'm1', context }],
        fetchedAt: 1
      }
    ],
    active: { connectionId: 'c1', model: 'm1' }
  });
}

type Reply = { text: string; status?: number };

function sse(text: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      for (const piece of [text.slice(0, 60), text.slice(60)]) {
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`));
      }
      controller.enqueue(enc.encode('data: [DONE]\n\n'));
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function installFetch(replies: Reply[]) {
  const providerRequests: Array<{ system?: string; messages: Array<{ role: string; content: string }> }> = [];
  let calls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/api/cards')) {
        return new Response(JSON.stringify({ sourceMarkdown: '', cards: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const messages = body.messages ?? [];
      providerRequests.push({
        system: messages.find((m) => m.role === 'system')?.content,
        messages: messages.filter((m) => m.role !== 'system')
      });
      const reply = replies[Math.min(calls, replies.length - 1)] ?? { text: MAKE_REPLY };
      calls += 1;
      if (reply.status) {
        return new Response(JSON.stringify({ error: { message: reply.text } }), {
          status: reply.status,
          headers: { 'content-type': 'application/json' }
        });
      }
      return sse(reply.text);
    })
  );
  return providerRequests;
}

function renderCreate(props: Partial<Parameters<typeof Create>[0]> = {}) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onAddCards = vi.fn();
  render(
    <Create
      sets={SETS}
      startSetId={null}
      startNoteId={null}
      startFolderId={null}
      ai={settings()}
      onAiChange={vi.fn()}
      onManage={vi.fn()}
      onPrivacy={vi.fn()}
      onSave={onSave}
      onAddCards={onAddCards}
      {...props}
    />
  );
  return { onSave, onAddCards };
}

async function make(topic = 'Cells') {
  fireEvent.change(screen.getByLabelText('What are you studying?'), { target: { value: topic } });
  fireEvent.click(screen.getByRole('button', { name: 'Make' }));
  await screen.findByRole('button', { name: 'Save' });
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

describe('Make with AI form', () => {
  it('starts simple: one box, three parts on, no counts of tokens or cost', () => {
    installFetch([{ text: MAKE_REPLY }]);
    renderCreate();
    expect(screen.getByRole('heading', { name: 'Make with AI' })).toBeTruthy();
    expect(screen.getByLabelText('What are you studying?')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Notes' })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: 'Flashcards' })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: 'Quiz' })).toHaveProperty('checked', true);
    expect(screen.getByRole('checkbox', { name: 'Memory tricks' })).toHaveProperty('checked', false);
    expect(screen.getByLabelText('How many')).toBeTruthy();
    expect(screen.queryByText(/tokens|Create anyway|\bcost\b|price/i)).toBeNull();
  });

  it('blocks Make with a plain message when the text is too much for the model', () => {
    installFetch([{ text: MAKE_REPLY }]);
    renderCreate({ ai: settings(100) });
    fireEvent.change(screen.getByLabelText('What are you studying?'), { target: { value: 'word '.repeat(2000) } });
    expect(screen.getByText(/too long for m1/i)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make' })).toHaveProperty('disabled', true);
  });

  it('does not block a fresh Make with the size of an old creation it will not send', () => {
    saveCreations([
      newCreation(
        {
          kind: 'complete',
          count: 20,
          topic: 'Old topic',
          setId: null,
          turns: [
            { role: 'user', content: 'word '.repeat(8000) },
            { role: 'assistant', content: 'word '.repeat(8000) }
          ]
        },
        { id: 'old1' }
      )
    ]);
    installFetch([{ text: MAKE_REPLY }]);
    renderCreate({ ai: settings(20000) });
    fireEvent.change(screen.getByLabelText('What are you studying?'), { target: { value: 'Cells' } });
    expect(screen.queryByText(/too long for m1/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Make' })).toHaveProperty('disabled', false);
  });
});

describe('Make with AI result', () => {
  it('makes notes, flashcards and a quiz in one request and saves them together', async () => {
    const requests = installFetch([{ text: MAKE_REPLY }]);
    const { onSave } = renderCreate();
    await make('Cells');

    expect(requests).toHaveLength(1);
    const prompt = requests[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(prompt).toContain('```cards');
    expect(prompt).toContain('```quiz');
    expect(prompt).toContain('20 cards');
    expect(prompt).toContain('Write 20 questions');

    expect(screen.getByText('mitochondrion')).toBeTruthy();
    expect((screen.getByLabelText('Term 1') as HTMLInputElement).value).toBe('Mitochondrion');
    expect(screen.getByText(/2 questions/)).toBeTruthy();
    expect(screen.getByText('What makes ATP?')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Cell energy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0]).toEqual({
      title: 'Cell energy',
      folderId: null,
      notes: expect.stringContaining('mitochondrion'),
      cards: [
        { term: 'Mitochondrion', definition: 'Makes ATP' },
        { term: 'Nucleus', definition: 'Holds DNA' }
      ],
      quiz: [
        { prompt: 'What makes ATP?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: 'Mitochondria make ATP.' },
        { prompt: 'Where is DNA held?', choices: ['Nucleus', 'Golgi'], answer: 0, why: 'The nucleus holds DNA.' }
      ]
    });
    expect(screen.getByRole('status').textContent).toContain('Saved.');
  });

  it('does not ask for or save unticked parts', async () => {
    const requests = installFetch([{ text: MAKE_REPLY }]);
    const { onSave } = renderCreate();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Flashcards' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Quiz' }));
    await make('Cells');
    const prompt = requests[0]?.messages.map((m) => m.content).join('\n') ?? '';
    expect(prompt).not.toContain('```cards');
    expect(prompt).not.toContain('```quiz');
    expect(screen.queryByLabelText('Keep flashcards')).toBeNull();
    expect(screen.queryByLabelText('Keep quiz')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const made = onSave.mock.calls[0]?.[0] ?? {};
    expect(made.notes).toBeTruthy();
    expect(made).not.toHaveProperty('cards');
    expect(made).not.toHaveProperty('quiz');
  });

  it('saves only what is kept: unticked notes, removed questions, edited and unticked cards', async () => {
    installFetch([{ text: MAKE_REPLY }]);
    const { onSave } = renderCreate();
    await make('Cells');

    fireEvent.click(screen.getByLabelText('Keep notes'));
    fireEvent.click(screen.getByRole('button', { name: 'Remove question 1' }));
    fireEvent.change(screen.getByLabelText('Definition 2'), { target: { value: 'Stores DNA' } });
    fireEvent.click(screen.getByLabelText('Keep card 1'));

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const made = onSave.mock.calls[0]?.[0] ?? {};
    expect(made).not.toHaveProperty('notes');
    expect(made.cards).toEqual([{ term: 'Nucleus', definition: 'Stores DNA' }]);
    expect(made.quiz).toEqual([
      { prompt: 'Where is DNA held?', choices: ['Nucleus', 'Golgi'], answer: 0, why: 'The nucleus holds DNA.' }
    ]);
  });

  it('keeps a question removed while the quiz is still streaming', async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start: (c) => void (controller = c)
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).includes('/api/cards')) {
          return new Response(JSON.stringify({ sourceMarkdown: '', cards: [] }), {
            status: 200,
            headers: { 'content-type': 'application/json' }
          });
        }
        return response;
      })
    );
    renderCreate();
    fireEvent.change(screen.getByLabelText('What are you studying?'), { target: { value: 'Cells' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make' }));
    const enc = new TextEncoder();
    const chunk = `data: ${JSON.stringify({ choices: [{ delta: { content: MAKE_REPLY } }] })}\n\n`;
    await act(async () => controller.enqueue(enc.encode(chunk)));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove question 1' }));
    await act(async () => {
      controller.enqueue(enc.encode('data: [DONE]\n\n'));
      controller.close();
    });
    await screen.findByRole('button', { name: 'Save' });
    expect(screen.queryByText('What makes ATP?')).toBeNull();
    expect(screen.getByText('Where is DNA held?')).toBeTruthy();
  });

  it('carries the chosen folder into the save', async () => {
    installFetch([{ text: MAKE_REPLY }]);
    const { onSave } = renderCreate();
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: 'folder1' } });
    await make('Cells');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({ folderId: 'folder1' });
  });

  it('retries after a failed request', async () => {
    installFetch([
      { text: 'bad key', status: 401 },
      { text: MAKE_REPLY }
    ]);
    const { onSave } = renderCreate();
    fireEvent.change(screen.getByLabelText('What are you studying?'), { target: { value: 'Cells' } });
    fireEvent.click(screen.getByRole('button', { name: 'Make' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/bad key/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await screen.findByRole('button', { name: 'Save' });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
  });

  it('makes from a chosen note with no topic typed', async () => {
    const note = createNote({ title: 'Cell notes', body: '# Cells\n\nMy own summary of cells.' });
    noteStore.put(note);
    const requests = installFetch([{ text: MAKE_REPLY }]);
    renderCreate({ startNoteId: note.id });
    expect(screen.getByRole('button', { name: 'Make' })).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('button', { name: 'Make' }));
    await screen.findByRole('button', { name: 'Save' });
    expect(requests[0]?.system).toContain('My own summary of cells.');
    expect(requests[0]?.messages.map((m) => m.content).join('\n')).toContain('from my note "Cell notes"');
  });

  it('does not send the source set again when it is also picked as a reference', async () => {
    const requests = installFetch([{ text: MAKE_REPLY }]);
    renderCreate({ startSetId: 'set1' });
    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Biology/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Make' }));
    await screen.findByRole('button', { name: 'Save' });
    const sent = JSON.stringify(requests[0]);
    expect(sent.split('Cells make energy')).toHaveLength(2);
  });

  it('reopens a creation saved by the old screen and saves its notes', async () => {
    saveCreations([
      newCreation(
        {
          kind: 'complete',
          count: 20,
          topic: 'Cells',
          setId: null,
          turns: [
            { role: 'user', content: 'old request' },
            { role: 'assistant', content: '# Old notes\n\nThe **cell** is small.' }
          ]
        },
        { id: 'legacy1' }
      )
    ]);
    installFetch([{ text: MAKE_REPLY }]);
    const { onSave } = renderCreate();
    expect((await screen.findByRole('button', { name: 'Cells' })).textContent).toBe('Cells');
    expect(screen.getByText('Old notes')).toBeTruthy();
    expect(screen.queryByLabelText('Keep flashcards')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({ notes: expect.stringContaining('Old notes') });
  });

  it('sends attached text with the request but never stores it in the creation', async () => {
    const requests = installFetch([{ text: MAKE_REPLY }]);
    renderCreate();
    fireEvent.click(screen.getByRole('button', { name: 'Attach files' }));
    fireEvent.change(screen.getByLabelText('Pasted reference text'), { target: { value: 'SECRET-REFERENCE-TEXT' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add text' }));
    expect(screen.getByRole('button', { name: 'Make' })).toHaveProperty('disabled', false);
    fireEvent.click(screen.getByRole('button', { name: 'Make' }));
    await screen.findByRole('button', { name: 'Save' });
    expect(requests[0]?.system).toContain('SECRET-REFERENCE-TEXT');
    await waitFor(() => expect(loadCreations()).toHaveLength(1));
    expect(JSON.stringify(loadCreations())).not.toContain('SECRET-REFERENCE-TEXT');
  });
});

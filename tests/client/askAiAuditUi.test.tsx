// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Assistant from '../../src/client/components/Assistant';
import AiConnections from '../../src/client/components/AiConnections';
import { CONVERSATIONS_KEY } from '../../src/client/ai/conversations';
import { newConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
import type { AppTools } from '../../src/client/ai/actions';
import { libraryTools } from '../../src/client/ai/libraryTools';

const KEY = 'sk-audit-key-123456';
const SET = { id: 'set1', title: 'Cell biology', sourceMarkdown: '# Cells\n\n- **Mitochondria**: makes ATP\n' };
const AT = 1_700_000_000_000;

function aiSettings(): AiSettings {
  setApiKey('openai', KEY);
  const conn = newConnection('openai', []);
  return { connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel } };
}

function seedTwo() {
  localStorage.setItem(
    CONVERSATIONS_KEY,
    JSON.stringify([
      { id: 'convnew', title: 'Newest chat', createdAt: AT, updatedAt: AT + 20, messages: [{ role: 'user', content: 'Newest question', at: AT + 19 }, { role: 'assistant', content: 'Newest answer', at: AT + 20 }] },
      { id: 'convold', title: 'Older chat', createdAt: AT, updatedAt: AT, messages: [{ role: 'user', content: 'Older question', at: AT }, { role: 'assistant', content: 'Older answer', at: AT + 1 }] }
    ])
  );
}

function renderAssistant(over: Record<string, unknown> = {}) {
  const props = {
    sets: [SET],
    contextSetId: null,
    ai: aiSettings(),
    onAiChange: () => {},
    onManage: () => {},
    onPrivacy: () => {},
    onCreateSet: () => {},
    onAddCards: () => {},
    onClose: () => {},
    request: null,
    ...over
  };
  return render(<Assistant {...props} />);
}

const box = () => screen.getByLabelText('Message') as HTMLTextAreaElement;
const data = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;
function sse(chunks: string[]): Response {
  return new Response(new ReadableStream({ start: (c) => (chunks.forEach((x) => c.enqueue(new TextEncoder().encode(x))), c.close()) }), { status: 200 });
}
const say = (text: string) => sse([data({ choices: [{ index: 0, delta: { content: text } }] }), 'data: [DONE]\n\n']);
const call = (id: string, name: string, args: unknown) =>
  sse([
    data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] }),
    data({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
    'data: [DONE]\n\n'
  ]);

function fakeTools(over: Partial<AppTools> = {}): AppTools {
  const folders = [{ id: 'folder001', name: 'Biology', parentId: null, createdAt: 1, color: 'cobalt' }];
  return {
    sets: () => [SET],
    progress: () => ({ starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null, cardCount: null, edits: {}, review: {}, attempts: [] }),
    cards: async () => [],
    today: () => 20_000,
    dailyGoal: () => 20,
    createSet: vi.fn(async () => ({ setId: 'new00001', created: true })),
    addCards: vi.fn(async () => ({ added: 1, skipped: 0, before: {}, after: {} })),
    createNotesSet: vi.fn(async () => ({ setId: 'new00002', created: true })),
    moveSet: vi.fn(async () => true),
    folders: () => folders,
    notes: () => [],
    quizzes: () => [],
    // Dedupe like the real store: an existing name in the same place comes back.
    createFolder: vi.fn((name: string, parentId?: string | null) => folders.find((f) => f.name === name && f.parentId === (parentId ?? null)) ?? { id: 'folder002', name, parentId: parentId ?? null, createdAt: 5, color: 'cobalt' }),
    createNote: vi.fn((input) => ({ id: 'note00001', title: input.title, body: input.markdown, folderId: input.folderId ?? null, createdAt: 7, updatedAt: 7, setId: null })),
    createQuiz: vi.fn((input) => ({ id: 'quiz00001', title: input.title, questions: input.questions, folderId: input.folderId ?? null, createdAt: 9, updatedAt: 9 })),
    moveItem: vi.fn(() => true),
    undoItem: vi.fn(() => true),
    undoCreate: vi.fn(() => true),
    undoAdd: vi.fn(() => true),
    ...over
  } as AppTools;
}

async function ask(text: string) {
  fireEvent.change(box(), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  });
}

async function approveSavedAccess(button: string) {
  const pending = await screen.findByRole('group', { name: /^Needs your OK/ });
  await act(async () => fireEvent.click(within(pending).getByRole('button', { name: button })));
}

beforeEach(() => {
  localStorage.clear();
  forgetAllKeys();
  vi.unstubAllGlobals();
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => (fn(0), 0));
});
afterEach(cleanup);

describe('audit probes: assistant chrome', () => {
  it('deleting another conversation does not stop the streaming reply', async () => {
    seedTwo();
    let release: ((r: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: unknown, init?: { signal?: AbortSignal }) => {
        const signal = init?.signal;
        return new Promise<Response>((resolve, reject) => {
          release = resolve;
          signal?.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true });
        });
      })
    );
    renderAssistant();
    await ask('Streaming question');
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Older chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Older chat' }));
    // Still streaming in the newest conversation once the delete settles.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy());
    await act(async () => {
      release?.(say('Stream finished.'));
    });
    expect(await screen.findByText('Stream finished.')).toBeTruthy();
  });

  it('clears the edit and its draft when deleting the conversation being edited (#389)', async () => {
    seedTwo();
    vi.stubGlobal('fetch', vi.fn(async () => say('New reply in the surviving chat.')));
    renderAssistant();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Conversations' })).getByRole('button', { name: /^Newest chat/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
    fireEvent.change(box(), { target: { value: 'Edited question' } });
    expect(screen.getByText('Editing your last question')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Newest chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Newest chat' }));
    expect(screen.getByText('Older answer')).toBeTruthy();
    expect(screen.queryByText('Editing your last question')).toBeNull();
    expect(box().value).toBe('');

    await ask('A new question');
    expect(await screen.findByText('New reply in the surviving chat.')).toBeTruthy();
    expect(screen.getByText('Older answer')).toBeTruthy();
  });

  it('keeps unrelated draft text while deleting chats (#389)', () => {
    seedTwo();
    renderAssistant();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'Conversations' })).getByRole('button', { name: /^Newest chat/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Older chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Older chat' }));
    expect(screen.getByText('Editing your last question')).toBeTruthy();
    expect(box().value).toBe('Newest question');

    fireEvent.click(screen.getByRole('button', { name: 'Stop editing your last question' }));
    fireEvent.change(box(), { target: { value: 'Unrelated draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Newest chat' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm delete Newest chat' }));
    expect(box().value).toBe('Unrelated draft');
    expect(screen.queryByText('Editing your last question')).toBeNull();
  });

  it('restores visible words and chips when editing a message sent with context', () => {
    localStorage.setItem(
      CONVERSATIONS_KEY,
      JSON.stringify([
        {
          id: 'c1',
          title: 'Card question',
          createdAt: 1,
          updatedAt: 2,
          messages: [
            {
              role: 'user',
              content: 'Explain simply\n\n<card>\nMitochondria: ATP\n</card>',
              display: {
                text: 'Explain simply',
                chips: ['Card: Mitochondria'],
                context: { label: 'Card: Mitochondria', text: '<card>\nMitochondria: ATP\n</card>' }
              },
              at: 1
            },
            { role: 'assistant', content: 'It makes ATP.', at: 2 }
          ]
        }
      ])
    );
    renderAssistant();
    fireEvent.click(screen.getByRole('button', { name: /^Edit$/ }));
    expect(box().value).toBe('Explain simply');
    expect(screen.getByRole('button', { name: "Don't send Card: Mitochondria" })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Stop editing your last question' }));
    expect(box().value).toBe('');
    expect(screen.queryByRole('button', { name: "Don't send Card: Mitochondria" })).toBeNull();
  });

  it('keeps the stopped partial reply when unmounted mid-stream after the aborted send settles', async () => {
    const encoder = new TextEncoder();
    const first = `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: 'Still writing' } }] })}\n\n`;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: unknown, init?: { signal?: AbortSignal }) => {
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(encoder.encode(first));
            init?.signal?.addEventListener('abort', () => c.error(new DOMException('Stopped', 'AbortError')), { once: true });
          }
        });
        return Promise.resolve(new Response(stream, { status: 200 }));
      })
    );
    const { unmount } = renderAssistant();
    await ask('Explain slowly');
    expect(await screen.findByText('Still writing')).toBeTruthy();
    unmount();
    // Let the aborted send's catch/finally and any queued flushSaveSoon timer fire.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    const saved = JSON.parse(localStorage.getItem(CONVERSATIONS_KEY) ?? '[]');
    const last = saved[0]?.messages?.at(-1);
    expect(last?.role).toBe('assistant');
    expect(last?.content).toContain('Still writing');
    expect(last?.content).toContain('(stopped)');
  });

  it('New chat keeps the draft being written', async () => {
    seedTwo();
    renderAssistant();
    fireEvent.change(box(), { target: { value: 'Draft worth keeping' } });
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(box().value).toBe('Draft worth keeping');
  });

  it('references do not carry into another conversation', async () => {
    seedTwo();
    renderAssistant();
    fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Attach files/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Cell biology/ }));
    expect(screen.getByText('Set: Cell biology')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    const history = screen.getByRole('region', { name: 'Conversations' });
    fireEvent.click(within(history).getByRole('button', { name: /^Older chat/ }));
    expect(screen.getByText('Older answer')).toBeTruthy();
    expect(screen.queryByText('Set: Cell biology')).toBeNull();
  });

  it('Escape in the rename box cancels the rename, not the panel', async () => {
    seedTwo();
    const onClose = vi.fn();
    renderAssistant({ onClose });
    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rename Newest chat' }));
    const input = screen.getByLabelText('Conversation name');
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Conversation name')).toBeNull();
  });

  it('Enter that confirms IME composition does not pick a slash action', async () => {
    renderAssistant();
    fireEvent.change(box(), { target: { value: '/qu' } });
    expect(screen.getByRole('listbox', { name: 'Study actions' })).toBeTruthy();
    const ev = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'isComposing', { value: true });
    fireEvent(box(), ev);
    expect(box().value).toBe('/qu');
  });
});

describe('audit probes: undo honesty', () => {
  it('will not undo an AI difficulty change over a later learner choice', async () => {
    let rows: import('../../src/client/recent').RecentQuiz[] = [{ ...SET, difficulty: 35, blankCount: 1, updatedAt: 1, score: null }];
    const tools = fakeTools({
      sets: () => rows,
      applyRecent: (change) => { rows = change(rows); }
    });
    let i = 0;
    const replies = [call('difficulty-stale', 'set_difficulty', { setId: SET.id, level: 'expert' }), say('Difficulty updated.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({ layout: 'page', tools });
    await ask('Increase difficulty');
    await approveSavedAccess('Create');
    await screen.findByText('Difficulty updated.');
    expect(rows[0].difficulty).toBe(90);
    rows = rows.map(row => ({ ...row, difficulty: 60 }));
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    fireEvent.click(within(screen.getByRole('group', { name: /^Done: Set .*difficulty/ })).getByRole('button', { name: 'Undo' }));
    expect(rows[0].difficulty).toBe(60);
    expect(await screen.findByText(/Couldn't undo/)).toBeTruthy();
  });

  it('undoes unchanged AI difficulty while preserving other learner edits', async () => {
    let rows: import('../../src/client/recent').RecentQuiz[] = [{ ...SET, difficulty: 35, blankCount: 1, updatedAt: 1, score: null }];
    const tools = fakeTools({
      sets: () => rows,
      applyRecent: (change) => { rows = change(rows); }
    });
    let i = 0;
    const replies = [call('difficulty-keep', 'set_difficulty', { setId: SET.id, level: 'expert' }), say('Difficulty updated.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({ layout: 'page', tools });
    await ask('Increase difficulty');
    await approveSavedAccess('Create');
    await screen.findByText('Difficulty updated.');
    expect(rows[0].difficulty).toBe(90);
    rows = rows.map(row => ({ ...row, examCapacity: 40 }));
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    fireEvent.click(within(screen.getByRole('group', { name: /^Done: Set .*difficulty/ })).getByRole('button', { name: 'Undo' }));
    expect(rows[0]).toMatchObject({ difficulty: 35, examCapacity: 40 });
    expect(await screen.findByRole('group', { name: /^Undone: Set .*difficulty/ })).toBeTruthy();
  });

  it('undoes only the exam plan field AI changed, preserving a later capacity edit', async () => {
    const { folderStore } = await import('../../src/client/folders');
    const folder = libraryTools.createFolder('Exam plan', null)!;
    folderStore.change(folder.id, f => ({ ...f, examDate: '2028-01-01', examCapacity: 20 }));
    const tools = fakeTools({ ...libraryTools });
    let i = 0;
    const replies = [call('exam-plan', 'set_exam_plan', {kind: 'folder', id: folder.id, examDate: '2028-02-01'}), say('Plan updated.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({layout: 'page', tools});
    await ask('Change my exam date');
    await approveSavedAccess('Create');
    await screen.findByText('Plan updated.');
    expect(libraryTools.folders().find(f => f.id === folder.id)?.examDate).toBe('2028-02-01');
    folderStore.change(folder.id, f => ({ ...f, examCapacity: 40 }));
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    fireEvent.click(within(screen.getByRole('group', {name: /^Done: Set the exam plan/})).getByRole('button', {name: 'Undo'}));
    expect(libraryTools.folders().find(f => f.id === folder.id)).toMatchObject({examDate: '2028-01-01', examCapacity: 40});
    expect(await screen.findByRole('group', {name: /^Undone: Set the exam plan/})).toBeTruthy();
  });

  it('will not undo an AI exam change over a later learner change to the same field', async () => {
    const { folderStore } = await import('../../src/client/folders');
    const folder = libraryTools.createFolder('Future exam', null)!;
    folderStore.change(folder.id, f => ({ ...f, examDate: '2028-01-01', examCapacity: 20 }));
    const tools = fakeTools({...libraryTools});
    let i = 0;
    const replies = [call('exam-stale', 'set_exam_plan', {kind: 'folder', id: folder.id, examDate: '2028-02-01'}), say('Plan updated.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({layout: 'page', tools});
    await ask('Change my exam date');
    await approveSavedAccess('Create');
    await screen.findByText('Plan updated.');
    folderStore.change(folder.id, f => ({ ...f, examDate: '2028-03-01' }));
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    fireEvent.click(within(screen.getByRole('group', {name: /^Done: Set the exam plan/})).getByRole('button', {name: 'Undo'}));
    expect(libraryTools.folders().find(f => f.id === folder.id)?.examDate).toBe('2028-03-01');
    expect(await screen.findByText(/Couldn't undo/)).toBeTruthy();
  });

  it('offers no Undo for a folder that already existed', async () => {
    const tools = fakeTools();
    let i = 0;
    const replies = [call('c1', 'create_folder', { name: 'Biology' }), say('Folder ready.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({ layout: 'page', tools });
    await ask('Make a Biology folder');
    await screen.findByText('Folder ready.');
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const done = screen.getByRole('group', { name: /^Failed: Create folder/ });
    expect(within(done).queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(tools.undoItem).not.toHaveBeenCalled();
  });

  it.each([false, true])('Undo all removes a note created then moved, unless edited afterwards (%s)', async (edited) => {
    const destination = libraryTools.createFolder('Created note destination', null)!;
    const tools = fakeTools({ ...libraryTools });
    let i = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      if (i++ === 0) return call('create-note', 'create_note', { title: 'Created then moved', markdown: 'Body' });
      if (i === 2) {
        const note = libraryTools.notes().find(n => n.title === 'Created then moved')!;
        await new Promise(resolve => setTimeout(resolve, 5));
        return call('move-note', 'move_to_folder', { kind: 'note', id: note.id, folderId: destination.id });
      }
      return say('Created and moved.');
    }));
    renderAssistant({ layout: 'page', tools });
    await ask('Make a note and move it');
    await approveSavedAccess('Move');
    await screen.findByText('Created and moved.');
    const note = libraryTools.notes().find(n => n.title === 'Created then moved')!;
    expect(note.folderId).toBe(destination.id);
    if (edited) {
      const { noteStore } = await import('../../src/client/notes');
      noteStore.change(note.id, n => ({ ...n, body: 'Learner edit', updatedAt: n.updatedAt + 1 }));
    }
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo all 2' }));
    if (edited) {
      expect(await screen.findByText(/Couldn't undo/)).toBeTruthy();
      expect(libraryTools.notes().find(n => n.id === note.id)).toMatchObject({ folderId: null, body: 'Learner edit' });
    } else {
      await waitFor(() => expect(libraryTools.notes().find(n => n.id === note.id)).toBeUndefined());
    }
  });

  it('does not undo an AI move over a learner’s later folder choice', async () => {
    const initial = libraryTools.createFolder('Undo origin', null)!;
    const destination = libraryTools.createFolder('Undo AI destination', null)!;
    const learner = libraryTools.createFolder('Undo learner destination', null)!;
    const note = libraryTools.createNote({ title: 'Undo note', markdown: 'Original note body', folderId: initial.id });
    const tools = fakeTools({ ...libraryTools });
    let i = 0;
    const replies = [call('move-note', 'move_to_folder', { kind: 'note', id: note.id, folderId: destination.id }), say('Move complete.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({ layout: 'page', tools });
    await ask('Move my note');
    await approveSavedAccess('Move');
    await screen.findByText('Move complete.');
    expect(libraryTools.notes().find(n => n.id === note.id)?.folderId).toBe(destination.id);
    // The learner reorganizes the note through the same store used by Library.
    expect(libraryTools.moveItem('note', note.id, learner.id)).toBe(true);
    if (!screen.queryByRole('dialog', { name: 'Activity' })) fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const done = screen.getByRole('group', { name: /^Done: Move/ });
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(libraryTools.notes().find(n => n.id === note.id)?.folderId).toBe(learner.id);
    expect(await screen.findByText(/Couldn't undo/)).toBeTruthy();
  });

  it('can undo an unchanged move without discarding a later note edit', async () => {
    const initial = libraryTools.createFolder('Keep origin', null)!;
    const destination = libraryTools.createFolder('Keep destination', null)!;
    const note = libraryTools.createNote({ title: 'Keep note', markdown: 'Original note body', folderId: initial.id });
    const tools = fakeTools({ ...libraryTools });
    let i = 0;
    const replies = [call('keep-note', 'move_to_folder', { kind: 'note', id: note.id, folderId: destination.id }), say('Move complete.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({ layout: 'page', tools });
    await ask('Move my note');
    await approveSavedAccess('Move');
    await screen.findByText('Move complete.');
    expect(libraryTools.notes().find(n => n.id === note.id)?.folderId).toBe(destination.id);
    const { noteStore } = await import('../../src/client/notes');
    noteStore.change(note.id, n => ({ ...n, body: 'Learner edit', updatedAt: n.updatedAt + 1 }));
    if (!screen.queryByRole('dialog', { name: 'Activity' })) fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const done = screen.getByRole('group', { name: /^Done: Move/ });
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(libraryTools.notes().find(n => n.id === note.id)).toMatchObject({ folderId: initial.id, body: 'Learner edit' });
    expect(await screen.findByRole('group', { name: /^Undone: Move/ })).toBeTruthy();
  });

  it('does not undo an AI daily goal over a later learner preference', async () => {
    let goal = 20;
    const setDailyGoal = vi.fn((value: number) => { goal = value; return true; });
    const tools = fakeTools({ dailyGoal: () => goal, setDailyGoal });
    let i = 0;
    const replies = [call('goal', 'set_daily_goal', { goal: 50 }), say('Goal changed.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({ layout: 'page', tools });
    await ask('Set my daily goal to 50');
    await approveSavedAccess('Create');
    await screen.findByText('Goal changed.');
    expect(goal).toBe(50);
    // The learner turns their goal off through Settings before using the chat's Undo.
    goal = 0;
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const done = screen.getByRole('group', { name: /^Done: Set your daily goal/ });
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(goal).toBe(0);
    expect(setDailyGoal).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Couldn't undo/)).toBeTruthy();
  });

  it('restores a previous disabled daily goal when the AI choice has not changed', async () => {
    let goal = 0;
    const setDailyGoal = vi.fn((value: number) => { goal = value; return true; });
    const tools = fakeTools({ dailyGoal: () => goal, setDailyGoal });
    let i = 0;
    const replies = [call('restore-goal', 'set_daily_goal', { goal: 50 }), say('Goal changed.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({ layout: 'page', tools });
    await ask('Set my daily goal to 50');
    await approveSavedAccess('Create');
    await screen.findByText('Goal changed.');
    expect(goal).toBe(50);
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const done = screen.getByRole('group', { name: /^Done: Set your daily goal/ });
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(goal).toBe(0);
    expect(await screen.findByRole('group', { name: /^Undone: Set your daily goal/ })).toBeTruthy();
  });

  it('does not undo a set move over a later folder choice', async () => {
    const initial = { id: 'folder001', name: 'Initial', parentId: null, createdAt: 1, updatedAt: 1, color: 'cobalt' as const };
    const destination = { ...initial, id: 'folder002', name: 'Destination' };
    const learner = { ...initial, id: 'folder003', name: 'Learner' };
    let folderId: string | null = initial.id;
    const moveSet = vi.fn(async (_id: string, target: string | null) => { folderId = target; return true; });
    const tools = fakeTools({
      moveSet, folders: () => [initial, destination, learner],
      sets: () => [{ ...SET, difficulty: 50, blankCount: 1, updatedAt: 1, score: null, ...(folderId ? { folderId } : {}) }]
    });
    let i = 0;
    const replies = [call('move-set', 'move_to_folder', { kind: 'set', id: SET.id, folderId: destination.id }), say('Move complete.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({ layout: 'page', tools });
    await ask('Move my set');
    await approveSavedAccess('Move');
    await screen.findByText('Move complete.');
    expect(folderId).toBe(destination.id);
    folderId = learner.id;
    if (!screen.queryByRole('dialog', { name: 'Activity' })) fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const done = screen.getByRole('group', { name: /^Done: Move/ });
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(folderId).toBe(learner.id);
    expect(moveSet).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Couldn't undo/)).toBeTruthy();
  });

  it('does not undo a note into a deleted original folder', async () => {
    const initial = libraryTools.createFolder('Deleted origin', null)!;
    const destination = libraryTools.createFolder('Retained destination', null)!;
    const note = libraryTools.createNote({ title: 'Retained note', markdown: 'Original note body', folderId: initial.id });
    const tools = fakeTools({ ...libraryTools });
    let i = 0;
    const replies = [call('deleted-note', 'move_to_folder', { kind: 'note', id: note.id, folderId: destination.id }), say('Move complete.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({ layout: 'page', tools });
    await ask('Move my note');
    await approveSavedAccess('Move');
    await screen.findByText('Move complete.');
    const { folderStore } = await import('../../src/client/folders');
    folderStore.remove(initial.id);
    if (!screen.queryByRole('dialog', { name: 'Activity' })) fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const done = screen.getByRole('group', { name: /^Done: Move/ });
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(libraryTools.notes().find(n => n.id === note.id)?.folderId).toBe(destination.id);
    expect(await screen.findByText(/Couldn't undo/)).toBeTruthy();
  });

  it('says it could not undo a move that failed', async () => {
    const moveSet = vi.fn(async () => true);
    let moves = 0;
    let folderId: string | null = null;
    moveSet.mockImplementation(async () => {
      moves += 1;
      if (moves !== 1) return false;
      folderId = 'folder001';
      return true;
    });
    const tools = fakeTools({ moveSet, sets: () => [{ ...SET, difficulty: 50, blankCount: 1, updatedAt: 1, score: null, ...(folderId ? { folderId } : {}) }] });
    let i = 0;
    const replies = [call('c1', 'move_to_folder', { kind: 'set', id: 'set1', folderId: 'folder001' }), say('Move complete.')];
    vi.stubGlobal('fetch', vi.fn(async () => replies[i++] ?? say('extra')));
    renderAssistant({ layout: 'page', tools });
    await ask('Move the set into Biology');
    await approveSavedAccess('Move');
    await screen.findByText('Move complete.');
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    if (!screen.queryByRole('dialog', { name: 'Activity' })) fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const done = screen.getByRole('group', { name: /^Done: Move/ });
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(/Couldn't undo/)).toBeTruthy();
    expect(moveSet).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('group', { name: /^Undone: Move/ })).toBeNull();
  });
});

describe('audit probes: connections screen', () => {
  it('does not add a thirteenth connection that a reload would drop', () => {
    const conns: Array<ReturnType<typeof newConnection>> = [];
    for (let i = 0; i < 12; i += 1) conns.push(newConnection(i % 2 ? 'anthropic' : 'openai', conns));
    const onChange = vi.fn();
    render(<AiConnections ai={{ connections: conns, active: null }} onChange={onChange} />);
    const group = screen.getByRole('group', { name: 'Add a connection' });
    expect(within(group).queryByRole('button', { name: 'OpenAI' })).toBeNull();
    expect(within(group).getByText(/Remove one to add another/)).toBeTruthy();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('a slow model load does not overwrite edits made meanwhile', async () => {
    const conn = newConnection('custom', []);
    let release: ((r: Response) => void) | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            release = resolve;
          })
      )
    );
    function Harness() {
      const [ai, setAi] = useState<AiSettings>({ connections: [conn], active: { connectionId: conn.id, model: conn.defaultModel } });
      return <AiConnections ai={ai} onChange={setAi} />;
    }
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: /^Local server/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Load list' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const nameInput = screen.getByLabelText('Connection name') as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: 'Renamed box' } });
    await act(async () => {
      release?.(new Response(JSON.stringify({ data: [{ id: 'm1' }] }), { status: 200 }));
    });
    expect(await screen.findByText(/1 model found/)).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Connection name') as HTMLInputElement).value).toBe('Renamed box'));
  });
});

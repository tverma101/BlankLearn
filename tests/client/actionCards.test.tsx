// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import { notesFromCards } from '../../src/client/cardIO';
import { actionNotes, needsSharingApproval, parseActions, resultDetail, resultHref, type AppTools } from '../../src/client/ai/actions';
import { historyTurns } from '../../src/client/ai/chat';
import { CONVERSATIONS_KEY } from '../../src/client/ai/conversations';
import { libraryTools } from '../../src/client/ai/libraryTools';
import { loadMemoryState, saveMemoryState } from '../../src/client/ai/memory';
import { createFolder } from '../../src/client/folders';
import { newConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
import Assistant from '../../src/client/components/Assistant';
import { loadRecent, saveRecent, RECENT_KEY, type RecentQuiz } from '../../src/client/recent';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import { parseSettings, SETTINGS_KEY } from '../../src/client/settings';
import { loadProgress, updateStoredProgress } from '../../src/client/studyStore';
import type { QuizQuestion } from '../../src/client/quizzes';
import { applyCardEdits, extractCards } from '../../src/core/facts';
import { goToMode } from './studyPage';
import { makeGenerateResponse } from './fixtures';

const KEY = 'sk-test-abcdef1234567890';
const SET: RecentQuiz = { id: 'ab12cd34', title: 'Cell biology', sourceMarkdown: '# Cells\n\n- **Mitochondria**: makes ATP\n', difficulty: 50, blankCount: 1, updatedAt: 1, score: null };
const CARDS = [
  { term: 'Ribosome', definition: 'Makes proteins' },
  { term: 'Nucleus', definition: 'Holds DNA' }
];

const data = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;
function sse(chunks: string[]): Response {
  return new Response(new ReadableStream({ start: (c) => (chunks.forEach((x) => c.enqueue(new TextEncoder().encode(x))), c.close()) }), { status: 200 });
}
/** An OpenAI reply that calls one tool. */
const call = (id: string, name: string, args: unknown) =>
  sse([
    data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] }),
    data({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
    'data: [DONE]\n\n'
  ]);
const say = (text: string) => sse([data({ choices: [{ index: 0, delta: { content: text } }] }), data({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }), 'data: [DONE]\n\n']);

/** Model replies in order; every request body is kept. */
function installAi(replies: Array<() => Response>, other: (url: string, body: any) => Response | null = () => null) {
  const sent: any[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { body?: string }) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      if (url.startsWith('https://api.openai.com/')) {
        sent.push(body);
        const next = replies.shift();
        return next ? next() : say('(no more replies)');
      }
      return other(url, body) ?? new Response('{}', { status: 404 });
    })
  );
  return sent;
}

function fakeTools(over: Partial<AppTools> = {}): AppTools {
  return {
    sets: () => [SET],
    progress: () => loadProgress(SET.id),
    cards: async () => [],
    today: () => 20_000,
    dailyGoal: () => 20,
    createSet: vi.fn(async () => ({ setId: 'new00001', created: true })),
    addCards: vi.fn(async () => ({ added: 2, skipped: 0, before: {}, after: { added: [] } })),
    createNotesSet: vi.fn(async () => ({ setId: 'notes001', created: true })),
    moveSet: vi.fn(async () => true),
    folders: () => [],
    notes: () => [],
    quizzes: () => [],
    createFolder: vi.fn(() => null),
    createNote: vi.fn((input) => ({ id: 'note00001', title: input.title, body: input.markdown, folderId: input.folderId ?? null, createdAt: 1, updatedAt: 1, setId: null })),
    createQuiz: vi.fn(() => null),
    moveItem: vi.fn(() => true),
    undoItem: vi.fn(() => true),
    appendQuizQuestions: vi.fn((quizId: string, questions: QuizQuestion[]) => ({
      quizId,
      title: 'Cells quiz',
      added: questions.length,
      total: 1 + questions.length,
      appended: questions.map((quest) => ({ ...quest, choices: [...quest.choices] }))
    })),
    undoAppendQuizQuestions: vi.fn(() => true),
    setDailyGoal: vi.fn(() => true),
    undoCreate: vi.fn(() => true),
    undoAdd: vi.fn(() => true),
    ...over
  } as AppTools;
}

/** Both "Ask me" settings default on here, so the card flows stay exercised; the app's own defaults are off. */
function props(tools: AppTools, confirmSaves = true, confirmReads = true) {
  setApiKey('openai', KEY);
  const conn = newConnection('openai', []);
  const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: 'gpt-4.1-mini' } };
  return {
    sets: [SET],
    contextSetId: null,
    ai,
    onAiChange: () => {},
    onManage: () => {},
    onPrivacy: () => {},
    onCreateSet: () => {},
    onAddCards: () => {},
    onClose: () => {},
    request: null,
    tools,
    confirmSaves,
    confirmReads
  };
}

async function ask(text: string) {
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  });
}
/** Accept a specific pending action through the real card. */
async function approve(name: RegExp, button: string) {
  const pending = await screen.findByRole('group', { name });
  await act(async () => { fireEvent.click(within(pending).getByRole('button', { name: button })); });
}

/** Open the newest turn's activity sheet, where finished saves and failures are listed. */
function openActivity() {
  if (screen.queryByRole('dialog', { name: 'Activity' })) return;
  const lines = screen.getAllByRole('button', { name: /^(Worked|Working|Thought)/ });
  fireEvent.click(lines[lines.length - 1]!);
}
/** A save's card: in the chat while it waits for an OK, otherwise in the activity sheet. */
const card = (name: RegExp) => {
  const inChat = screen.queryByRole('group', { name });
  if (inChat) return inChat;
  openActivity();
  return screen.getByRole('group', { name });
};
/** What the model was sent back for its call. */
const toolResult = (body: any) => JSON.parse(body.messages.find((m: any) => m.role === 'tool').content);

beforeEach(() => {
  localStorage.clear();
  forgetAllKeys();
  vi.unstubAllGlobals();
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => (fn(0), 0));
});
afterEach(cleanup);

describe('assistant action cards (AI-6)', () => {
  it('shows a write as a card and changes nothing until the learner confirms', async () => {
    const tools = fakeTools();
    const sent = installAi([() => call('c1', 'create_set', { title: 'Organelles', cards: CARDS }), () => say('Saved your set.')]);
    render(<Assistant {...props(tools)} />);
    await ask('Make me a set on organelles');
    // The model sees the tools; the learner sees a card waiting for them.
    expect(sent[0].tools.map((t: any) => t.function.name)).toContain('create_set');
    const proposed = card(/^Needs your OK: Create set “Organelles” with 2 cards/);
    expect(proposed.className).toContain('is-proposed');
    expect(within(proposed).getByText('Ribosome')).toBeTruthy();
    expect(tools.createSet).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);

    await act(async () => {
      fireEvent.click(within(proposed).getByRole('button', { name: 'Create' }));
    });
    expect(tools.createSet).toHaveBeenCalledWith(CARDS, 'Organelles', null);
    await screen.findByText('Saved your set.');
    const done = card(/^Done: Create set “Organelles”/);
    expect(done.className).toContain('is-done');
    expect(within(done).getByText('Saved as a set.')).toBeTruthy();
    expect(toolResult(sent[1])).toEqual({ setId: 'new00001', title: 'Organelles', cards: 2, folderId: null, modesReady: ['match'] });

    // Undo, while it's offered, uses the app's own undo and stays in the transcript.
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(tools.undoCreate).toHaveBeenCalledWith('new00001', notesFromCards('Organelles', CARDS));
    const undone = card(/^Undone: Create set “Organelles”/);
    expect(undone.className).toContain('is-undone');
    expect(within(undone).queryByRole('button', { name: 'Undo' })).toBeNull();
    // The next request tells the model what happened.
    expect(JSON.parse(localStorage.getItem(CONVERSATIONS_KEY)!)[0].messages.at(-1).actions[0]).toMatchObject({ state: 'done', undone: true });
  });

  it('cancelling writes nothing and tells the model not to retry', async () => {
    const tools = fakeTools();
    const sent = installAi([() => call('c1', 'add_cards', { setId: SET.id, cards: CARDS }), () => say('OK, nothing added.')]);
    render(<Assistant {...props(tools)} />);
    await ask('Add these to my set');
    const proposed = card(/^Needs your OK: Add 2 cards to “Cell biology”/);
    await act(async () => {
      fireEvent.click(within(proposed).getByRole('button', { name: 'Cancel' }));
    });
    await screen.findByText('OK, nothing added.');
    expect(tools.addCards).not.toHaveBeenCalled();
    expect(card(/^Cancelled: Add 2 cards/).className).toContain('is-cancelled');
    expect(toolResult(sent[1])).toMatchObject({ cancelled: true });
  });

  it('edits cards in the card editor and can move them to another set before anything is saved', async () => {
    const tools = fakeTools();
    installAi([() => call('c1', 'create_set', { title: 'Organelles', cards: CARDS }), () => say('Done.')]);
    render(<Assistant {...props(tools)} />);
    await ask('Make me a set');
    fireEvent.click(within(card(/^Needs your OK/)).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Term 1'), { target: { value: 'Ribosomes' } });
    fireEvent.click(screen.getByLabelText('Keep card 2'));
    fireEvent.change(screen.getByLabelText('Save to'), { target: { value: SET.id } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add 1 card' }));
    });
    expect(tools.addCards).not.toHaveBeenCalled();
    await approve(/^Needs your OK: Add 1 card/, 'Add');
    await screen.findByText('Done.');
    expect(tools.createSet).not.toHaveBeenCalled();
    expect(tools.addCards).toHaveBeenCalledWith(SET.id, [{ term: 'Ribosomes', definition: 'Makes proteins' }]);
    expect(card(/^Done: Add 1 card to “Cell biology”/)).toBeTruthy();
  });

  it('does not retarget a save to a private set after a refusal', async () => {
    const tools = fakeTools();
    const sent = installAi([() => call('r1', 'list_sets', {}), () => call('c1', 'create_set', { title: 'New', cards: CARDS }), () => say('Nothing shared.')]);
    render(<Assistant {...props(tools)} />);
    await ask('Do not read my sets');
    await approve(/^Needs your OK: Look at your sets/, 'Don’t share');
    fireEvent.click(within(card(/^Needs your OK/)).getByRole('button', { name: 'Edit' }));
    fireEvent.change(screen.getByLabelText('Save to'), { target: { value: SET.id } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Add 2 cards' })));
    await screen.findByText('Nothing shared.');
    expect(tools.addCards).not.toHaveBeenCalled();
    expect(JSON.stringify(sent)).not.toContain(SET.title);
  });

  it('keeps existing folder and set IDs private after refusal, including pack dedup', async () => {
    const folder = libraryTools.createFolder('Existing private folder', null)!;
    const privateSet = {...SET, id: 'private-set-key', folderId: folder.id};
    const tools = fakeTools({ ...libraryTools, sets: () => [privateSet],
      createSet: vi.fn(async () => ({ setId: privateSet.id, created: false })),
      createNotesSet: vi.fn(async () => ({ setId: privateSet.id, created: false })) });
    const sent = installAi([
      () => call('r1', 'list_library', {}),
      () => call('c1', 'create_folder', {name: folder.name}),
      () => call('c2', 'create_set', {title: 'Guess', cards: CARDS}),
      () => call('c3', 'create_notes_set', {markdown: '# Guess'}),
      () => call('c4', 'create_study_packs', {packs: [{folder:{name:folder.name}, note:{title:'New note', markdown:'Body'}}, {set:{title:'Guess', cards:CARDS}}]}),
      () => say('No access.')
    ]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Do not read my library');
    await approve(/^Needs your OK: Look at what you have saved/, 'Don’t share');
    await screen.findByText('No access.');
    expect(JSON.stringify(sent)).not.toContain(folder.id);
    expect(JSON.stringify(sent)).not.toContain(privateSet.id);
    expect(libraryTools.folders()).toEqual([expect.objectContaining({id: folder.id})]);
    expect(libraryTools.notes()).toEqual([]);
    expect(tools.undoCreate).not.toHaveBeenCalled();
  });

  it('returns no preexisting note or quiz identifiers on duplicate creation', async () => {
    const folder = libraryTools.createFolder('Private folder', null)!;
    const note = libraryTools.createNote({title:'Guessed note', markdown:'Guessed content', folderId:folder.id});
    const questions = [{prompt:'Q?', choices:['A','B'], answer:0, why:''}];
    const quiz = libraryTools.createQuiz({title:'Guessed quiz',questions,folderId:folder.id})!;
    const tools = fakeTools({...libraryTools});
    const sent = installAi([
      () => call('r1','list_library',{}),
      () => call('c1','create_note',{title:note.title, markdown:note.body}),
      () => call('c2','create_quiz',{title:quiz.title,questions}),
      () => say('Nothing shared.')
    ]);
    render(<Assistant {...props(tools,false)} />);
    await ask('Do not read the library');
    await approve(/^Needs your OK: Look at what you have saved/, 'Don’t share');
    await screen.findByText('Nothing shared.');
    expect(JSON.stringify(sent)).not.toContain(folder.id);
    expect(JSON.stringify(sent)).not.toContain(note.id);
    expect(JSON.stringify(sent)).not.toContain(quiz.id);
    expect(libraryTools.notes()).toEqual([expect.objectContaining({id:note.id,folderId:folder.id})]);
    expect(libraryTools.quizzes()).toEqual([expect.objectContaining({id:quiz.id,folderId:folder.id})]);
  });

  it('requires consent for live memory writes and returns neither live entries nor error entries', async () => {
    const tools = fakeTools();
    const sent = installAi([
      () => { saveMemoryState({...loadMemoryState(), memory:['SYNTHETIC LIVE PRIVATE MEMORY']}); return call('m1','memory',{action:'add',target:'memory',content:'New study tip'}); },
      () => call('m2','memory',{action:'remove',target:'memory',oldText:'nonexistent'}),
      () => say('Finished.')
    ]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Remember a study tip');
    await approve(/^Needs your OK: Remembered/, 'Create');
    await approve(/^Needs your OK: Forgot/, 'Create');
    await screen.findByText('Finished.');
    expect(JSON.stringify(sent)).not.toContain('SYNTHETIC LIVE PRIVATE MEMORY');
    expect(loadMemoryState().memory).toContain('New study tip');
  });

  it('looks at saved work and adds to it without a card by default', async () => {
    const privateNote = { id: 'note000001', title: 'Mitosis notes', body: 'SYNTHETIC NOTE TEXT', folderId: null, createdAt: 1, updatedAt: 1, setId: null };
    const tools = fakeTools({ notes: () => [privateNote] });
    const sent = installAi([
      () => call('r1', 'read_note', { noteId: privateNote.id }),
      () => call('c1', 'add_cards', { setId: SET.id, cards: CARDS }),
      () => say('Added.')
    ]);
    render(<Assistant {...props(tools, false, false)} />);
    await ask('Add my mitosis notes to my cell set');
    await screen.findByText('Added.');
    expect(screen.queryByText('Needs your OK')).toBeNull();
    expect(JSON.stringify(sent[1])).toContain(privateNote.body);
    expect(tools.addCards).toHaveBeenCalledTimes(1);
    openActivity();
    expect(within(card(/^Done: Add 2 cards/)).getByRole('button', { name: 'Undo' })).toBeTruthy();
  });

  it('still confirms a save when only saves are set to ask, without the sharing note', async () => {
    const tools = fakeTools();
    installAi([() => call('r1', 'list_sets', {}), () => call('c1', 'add_cards', { setId: SET.id, cards: CARDS }), () => say('Added.')]);
    render(<Assistant {...props(tools, true, false)} />);
    await ask('Add to my cell set');
    const pending = await screen.findByRole('group', { name: /^Needs your OK: Add 2 cards/ });
    expect(pending.textContent).not.toContain('may share details');
    expect(tools.addCards).not.toHaveBeenCalled();
    await approve(/^Needs your OK: Add 2 cards/, 'Add');
    await screen.findByText('Added.');
  });

  it('asks before sharing saved information when looking is set to ask, even with auto-save on', async () => {
    const tools = fakeTools();
    installAi([() => call('r1', 'list_sets', {}), () => call('c1', 'add_cards', { setId: SET.id, cards: CARDS }), () => say('Added.')]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Add to my cell set');
    await approve(/^Needs your OK: Look at your sets/, 'Share this result');
    await approve(/^Needs your OK: Add 2 cards/, 'Add');
    await screen.findByText('Added.');
    openActivity();
    expect(screen.getByText('Look at your sets').closest('.worklog-step')?.className).toContain('is-done');
    expect(tools.addCards).toHaveBeenCalledTimes(1);
    const done = card(/^Done: Add 2 cards/);
    expect(done.className).toContain('is-done');
    expect(screen.queryByText('Needs your OK')).toBeNull();
    // The finished card links to the set it touched.
    expect(within(done).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe(`#/set/${SET.id}`);
  });

  it('does not treat the same id in another store as a newly created item', () => {
    const created = new Set(['set:shared123']);
    expect(needsSharingApproval({ name: 'create_set_from_note', permission: 'write' }, { noteId: 'shared123' }, created)).toBe(true);
    expect(needsSharingApproval({ name: 'add_cards', permission: 'write' }, { setId: 'shared123' }, created)).toBe(false);
  });

  it('does not send unrelated titles, note content or a follow-up lookup after a refusal', async () => {
    const privateNote = { id: 'unrelated01', title: 'Private medical notes', body: 'SYNTHETIC PRIVATE TEXT', folderId: null, createdAt: 1, updatedAt: 1, setId: null };
    const tools = fakeTools({ notes: () => [privateNote] });
    const sent = installAi([
      () => call('r1', 'list_library', {}),
      () => call('r2', 'read_note', { noteId: privateNote.id }),
      () => call('r3', 'duplicate_item', { kind: 'note', id: privateNote.id }),
      () => say('I can answer without opening it.'),
      () => say('Follow-up.')
    ]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Explain mitosis. Do not read my library.');
    const proposed = await screen.findByRole('group', { name: /^Needs your OK: Look at what you have saved/ });
    expect(JSON.stringify(sent[0])).not.toContain(SET.title);
    expect(JSON.stringify(sent[0])).not.toContain(privateNote.title);
    expect(sent).toHaveLength(1);
    await act(async () => fireEvent.click(within(proposed).getByRole('button', { name: 'Don’t share' })));
    await screen.findByText('I can answer without opening it.');
    expect(sent).toHaveLength(4);
    expect(tools.createNote).not.toHaveBeenCalled();
    expect(sent[3].messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content).cancelled)).toEqual([true, true, true]);
    await ask('Thanks');
    await screen.findByText('Follow-up.');
    expect(JSON.stringify(sent)).not.toContain(privateNote.title);
    expect(JSON.stringify(sent)).not.toContain(privateNote.body);
  });

  it('binds approval to this action, even if the provider repeats a previous call id', async () => {
    const privateNote = { id: 'unrelated01', title: 'Private note', body: 'SYNTHETIC PRIVATE TEXT', folderId: null, createdAt: 1, updatedAt: 1, setId: null };
    const tools = fakeTools({ notes: () => [privateNote] });
    const sent = installAi([
      () => call('same-id', 'list_sets', {}), () => say('Listed.'),
      () => call('same-id', 'read_note', { noteId: privateNote.id }), () => say('Nothing shared.')
    ]);
    render(<Assistant {...props(tools, false)} />);
    await ask('List my sets');
    await approve(/^Needs your OK: Look at your sets/, 'Share this result');
    await screen.findByText('Listed.');
    await ask('Do not read my private note');
    const pending = await screen.findByRole('group', { name: /^Needs your OK: Read your note/ });
    expect(screen.getAllByRole('button', { name: 'Share this result' })).toHaveLength(1);
    await act(async () => fireEvent.click(within(pending).getByRole('button', { name: 'Don’t share' })));
    await screen.findByText('Nothing shared.');
    expect(JSON.stringify(sent)).not.toContain(privateNote.body);
  });

  it('shares an explicitly approved listing, but not an unapproved note body', async () => {
    const privateNote = { id: 'unrelated01', title: 'Private medical notes', body: 'SYNTHETIC PRIVATE TEXT', folderId: null, createdAt: 1, updatedAt: 1, setId: null };
    const tools = fakeTools({ notes: () => [privateNote] });
    const sent = installAi([
      () => call('r1', 'list_library', {}),
      () => call('r2', 'read_note', { noteId: privateNote.id }),
      () => say('Read the note.')
    ]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Find my note');
    await approve(/^Needs your OK: Look at what you have saved/, 'Share this result');
    const pending = await screen.findByRole('group', { name: /^Needs your OK: Read your note “Private medical notes”/ });
    expect(toolResult(sent[1]).notes[0].title).toBe(privateNote.title);
    expect(JSON.stringify(sent)).not.toContain(privateNote.body);
    expect(sent).toHaveLength(2);
    await act(async () => fireEvent.click(within(pending).getByRole('button', { name: 'Share this result' })));
    await screen.findByText('Read the note.');
    expect(JSON.stringify(sent[2])).toContain(privateNote.body);
  });

  it('a save made straight away shows Open and Undo, and Undo refuses when the item has changed', async () => {
    const tools = fakeTools({
      createNote: vi.fn((input: { title: string; markdown: string; folderId?: string | null }) => ({ id: 'note00001', title: input.title, body: input.markdown, folderId: input.folderId ?? null, createdAt: 5, updatedAt: 5, setId: null })),
      undoItem: vi.fn(() => false)
    });
    installAi([() => call('c1', 'create_note', { title: 'Cells', markdown: '# Cells\n\nNotes.' }), () => say('Saved.')]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Save a note on cells');
    await screen.findByText('Saved.');
    expect(tools.createNote).toHaveBeenCalledWith({ title: 'Cells', markdown: '# Cells\n\nNotes.', folderId: null });
    const done = card(/^Done: Save note “Cells”/);
    expect(within(done).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('#/note/note00001');
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(tools.undoItem).toHaveBeenCalledWith('note', 'note00001', 5);
    expect(within(done).getByText("Couldn't undo: it has changed since.")).toBeTruthy();
  });


  it('a failed reply that already saved something offers no Try again, so nothing is saved twice', async () => {
    const tools = fakeTools();
    const slowDown = () => new Response('{"error":{"message":"Slow down"}}', { status: 429 });
    // The 429 reply is retried twice before it fails, so queue one per attempt.
    // Shorten the retry backoff (500ms + 1000ms of real waiting) to zero.
    // The range keeps waitFor's 5000ms timeout (and sub-500ms polling
    // timers) real. The beforeEach unstubs globals, so this lasts one test.
    const realSetTimeout = globalThis.setTimeout;
    vi.stubGlobal(
      'setTimeout',
      ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
        realSetTimeout(fn, ms !== undefined && ms >= 500 && ms < 5000 ? 0 : ms, ...args)) as typeof setTimeout
    );
    installAi([() => call('c1', 'create_note', { title: 'Cells', markdown: '# Cells' }), slowDown, slowDown, slowDown]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Save a note on cells');
    await screen.findByRole('alert', {}, { timeout: 5000 });
    expect(tools.createNote).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Check connection' })).toBeTruthy();
  });

  it('one Undo reverses every item made by a batch study-pack call, newest first', async () => {
    const tools = fakeTools({
      createFolder: vi.fn((name: string, parentId?: string | null) => ({ id: 'folder002', name, parentId: parentId ?? null, createdAt: 5, updatedAt: 5, color: 'cobalt' as const, createdNew: true })),
      createNote: vi.fn((input: { title: string; markdown: string; folderId?: string | null }) => ({ id: 'note00002', title: input.title, body: input.markdown, folderId: input.folderId ?? null, createdAt: 5, updatedAt: 5, setId: null })),
      createSet: vi.fn(async () => ({ setId: 'set00001', created: true })),
      createQuiz: vi.fn((input: { title: string; questions: QuizQuestion[]; folderId?: string | null }) => ({ id: 'quiz00002', title: input.title, questions: input.questions, folderId: input.folderId ?? null, createdAt: 5, updatedAt: 5, best: null, last: null })),
      undoCreate: vi.fn(() => true),
      undoItem: vi.fn(() => true)
    });
    installAi([
      () =>
        call('batch1', 'create_study_packs', {
          packs: [
            {
              folder: { name: 'Chapter 1' },
              note: { title: 'Chapter 1 notes', markdown: '# Chapter 1' },
              set: { title: 'Chapter 1 cards', cards: CARDS },
              quiz: { title: 'Chapter 1 quiz', questions: [{ prompt: 'Q?', choices: ['a', 'b'], answer: 0 }] }
            }
          ]
        }),
      () => say('Built the pack.')
    ]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Make one chapter pack');
    await screen.findByText('Built the pack.');
    expect(tools.createFolder).toHaveBeenCalledWith('Chapter 1', null);
    expect(tools.createNote).toHaveBeenCalledWith({ title: 'Chapter 1 notes', markdown: '# Chapter 1', folderId: 'folder002' });
    expect(tools.createSet).toHaveBeenCalledWith(CARDS, 'Chapter 1 cards', 'folder002');
    expect(tools.createQuiz).toHaveBeenCalledWith({
      title: 'Chapter 1 quiz',
      questions: [{ prompt: 'Q?', choices: ['a', 'b'], answer: 0, why: '' }],
      folderId: 'folder002'
    });

    fireEvent.click(within(card(/^Done: Create 1 study pack/)).getByRole('button', { name: 'Undo' }));
    expect(tools.undoCreate).toHaveBeenCalledWith('set00001', notesFromCards('Chapter 1 cards', CARDS));
    expect(tools.undoItem).toHaveBeenCalledWith('quiz', 'quiz00002', 5);
    expect(tools.undoItem).toHaveBeenCalledWith('note', 'note00002', 5);
    expect(tools.undoItem).toHaveBeenCalledWith('folder', 'folder002', 5);
    const undoOrder = [
      ...vi.mocked(tools.undoCreate).mock.invocationCallOrder.map((order) => [order, 'set'] as const),
      ...vi.mocked(tools.undoItem).mock.invocationCallOrder.map((order, i) => [order, vi.mocked(tools.undoItem).mock.calls[i]![0]] as const)
    ].sort((a, b) => a[0] - b[0]).map(([, kind]) => kind);
    expect(undoOrder).toEqual(['quiz', 'set', 'note', 'folder']);
  });

  it('does not expose or write into a reused existing folder after a batch save', async () => {
    const tools = fakeTools({
      createFolder: vi.fn((name: string, parentId?: string | null) => ({ id: 'folder001', name, parentId: parentId ?? null, createdAt: 1, updatedAt: 1, color: 'cobalt' as const, createdNew: false })),
      createNote: vi.fn((input: { title: string; markdown: string; folderId?: string | null }) => ({ id: 'note00002', title: input.title, body: input.markdown, folderId: input.folderId ?? null, createdAt: 5, updatedAt: 5, setId: null })),
      createSet: vi.fn(async () => ({ setId: 'set00001', created: true })),
      createQuiz: vi.fn((input: { title: string; questions: QuizQuestion[]; folderId?: string | null }) => ({ id: 'quiz00002', title: input.title, questions: input.questions, folderId: input.folderId ?? null, createdAt: 5, updatedAt: 5, best: null, last: null }))
    });
    installAi([
      () =>
        call('batch1', 'create_study_packs', {
          packs: [
            {
              folder: { name: 'Chapter 1' },
              note: { title: 'Notes', markdown: 'Body' },
              set: { title: 'Cards', cards: CARDS },
              quiz: { title: 'Quiz', questions: [{ prompt: 'Q?', choices: ['a', 'b'], answer: 0 }] }
            }
          ]
        }),
      () => say('Done.')
    ]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Make the pack');
    await screen.findByText('Done.');
    expect(tools.createNote).not.toHaveBeenCalled();
    expect(tools.createSet).not.toHaveBeenCalled();
    expect(tools.createQuiz).not.toHaveBeenCalled();
    expect(tools.undoItem).not.toHaveBeenCalled();
  });

  it('adds to an existing folder when Ask AI may look without asking, and Undo leaves that folder', async () => {
    const tools = fakeTools({
      createFolder: vi.fn((name: string, parentId?: string | null) => ({ id: 'folder001', name, parentId: parentId ?? null, createdAt: 1, updatedAt: 1, color: 'cobalt' as const, createdNew: false })),
      createNote: vi.fn((input: { title: string; markdown: string; folderId?: string | null }) => ({ id: 'note00002', title: input.title, body: input.markdown, folderId: input.folderId ?? null, createdAt: 5, updatedAt: 5, setId: null })),
      createSet: vi.fn(async () => ({ setId: 'set00001', created: true }))
    });
    installAi([
      () => call('batch1', 'create_study_packs', { packs: [{ folder: { name: 'Chapter 1' }, note: { title: 'Notes', markdown: 'Body' }, set: { title: 'Cards', cards: CARDS } }] }),
      () => say('Done.')
    ]);
    render(<Assistant {...props(tools, false, false)} />);
    await ask('Make the pack');
    await screen.findByText('Done.');
    expect(tools.createNote).toHaveBeenCalledWith({ title: 'Notes', markdown: 'Body', folderId: 'folder001' });
    expect(tools.createSet).toHaveBeenCalledWith(CARDS, 'Cards', 'folder001');

    fireEvent.click(within(card(/^Done: Create 1 study pack/)).getByRole('button', { name: 'Undo' }));
    expect(tools.undoItem).toHaveBeenCalledWith('note', 'note00002', 5);
    expect(tools.undoItem).not.toHaveBeenCalledWith('folder', expect.anything(), expect.anything());
  });

  it('gives back a set the learner already has when Ask AI may look without asking', async () => {
    const tools = fakeTools({ createSet: vi.fn(async () => ({ setId: SET.id, created: false })) });
    const sent = installAi([() => call('c1', 'create_set', { title: 'Cells', cards: CARDS }), () => say('You already have it.')]);
    render(<Assistant {...props(tools, false, false)} />);
    await ask('Make a set');
    await screen.findByText('You already have it.');
    const result = JSON.parse(sent.at(-1).messages.filter((m: any) => m.role === 'tool').at(-1).content);
    expect(result).not.toHaveProperty('error');
    expect(JSON.stringify(result)).toContain(SET.id);
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('one request builds five chapter packs and one Undo removes every piece', async () => {
    let folder = 0;
    let note = 0;
    let set = 0;
    let quiz = 0;
    const tools = fakeTools({
      createFolder: vi.fn((name: string, parentId?: string | null) => ({ id: `folder${String(++folder).padStart(3, '0')}`, name, parentId: parentId ?? null, createdAt: 5, updatedAt: 5, color: 'cobalt' as const, createdNew: true })),
      createNote: vi.fn((input: { title: string; markdown: string; folderId?: string | null }) => ({ id: `note${String(++note).padStart(5, '0')}`, title: input.title, body: input.markdown, folderId: input.folderId ?? null, createdAt: 5, updatedAt: 5, setId: null })),
      createSet: vi.fn(async () => ({ setId: `set${String(++set).padStart(5, '0')}`, created: true })),
      createQuiz: vi.fn((input: { title: string; questions: QuizQuestion[]; folderId?: string | null }) => ({ id: `quiz${String(++quiz).padStart(5, '0')}`, title: input.title, questions: input.questions, folderId: input.folderId ?? null, createdAt: 5, updatedAt: 5, best: null, last: null })),
      undoCreate: vi.fn(() => true),
      undoItem: vi.fn(() => true)
    });
    const packs = Array.from({ length: 5 }, (_, i) => ({
      folder: { name: `Chapter ${i + 1}` },
      note: { title: `Chapter ${i + 1} notes`, markdown: `# Chapter ${i + 1}` },
      set: { title: `Chapter ${i + 1} cards`, cards: CARDS },
      quiz: { title: `Chapter ${i + 1} quiz`, questions: [{ prompt: `Q${i + 1}?`, choices: ['a', 'b'], answer: 0 }] }
    }));
    installAi([() => call('batch5', 'create_study_packs', { packs }), () => say('Built five packs.')]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Make a folder for each chapter with notes, cards and a quiz');
    await screen.findByText('Built five packs.');
    expect(tools.createFolder).toHaveBeenCalledTimes(5);
    expect(tools.createNote).toHaveBeenCalledTimes(5);
    expect(tools.createSet).toHaveBeenCalledTimes(5);
    expect(tools.createQuiz).toHaveBeenCalledTimes(5);

    fireEvent.click(within(card(/^Done: Create 5 study packs/)).getByRole('button', { name: 'Undo' }));
    expect(tools.undoCreate).toHaveBeenCalledTimes(5);
    expect(vi.mocked(tools.undoItem).mock.calls.filter((args) => args[0] === 'folder')).toHaveLength(5);
    expect(vi.mocked(tools.undoItem).mock.calls.filter((args) => args[0] === 'note')).toHaveLength(5);
    expect(vi.mocked(tools.undoItem).mock.calls.filter((args) => args[0] === 'quiz')).toHaveLength(5);
    expect(card(/^Undone: Create 5 study packs/)).toBeTruthy();
  });

  it('shows what a proposed batch will save before the learner approves it', async () => {
    const tools = fakeTools();
    installAi([
      () =>
        call('batch1', 'create_study_packs', {
          packs: [
            {
              folder: { name: 'Chapter 1' },
              note: { title: 'Chapter 1 notes', markdown: '# Chapter 1' },
              set: { title: 'Chapter 1 cards', cards: CARDS },
              quiz: { title: 'Chapter 1 quiz', questions: [{ prompt: 'Q?', choices: ['a', 'b'], answer: 0 }] }
            },
            { folder: { name: 'Chapter 2' }, set: { title: 'Chapter 2 cards', cards: CARDS } }
          ]
        }),
      () => say('Built.')
    ]);
    render(<Assistant {...props(tools, true)} />);
    await ask('Make two chapter packs');
    const proposed = card(/^Needs your OK: Create 2 study packs/);
    expect(within(proposed).getByText('Chapter 1 — note, set, quiz')).toBeTruthy();
    expect(within(proposed).getByText('Chapter 2 — set')).toBeTruthy();
    expect(tools.createFolder).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(within(proposed).getByRole('button', { name: 'Save all' }));
    });
    await screen.findByText('Built.');
    expect(tools.createFolder).toHaveBeenCalledTimes(2);
  });

  it('shows failures, and never runs unknown tools or bad input', async () => {
    const tools = fakeTools({ createSet: vi.fn(async () => Promise.reject(new Error('Those cards make more than 100 KB of notes.'))) });
    const sent = installAi([
      () => call('x1', 'delete_set', { setId: SET.id }),
      () => call('x2', 'add_cards', { setId: '../../javascript:alert(1)', cards: CARDS }),
      () => call('c1', 'create_set', { title: 'Big', cards: CARDS }),
      () => say('That failed.')
    ]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Do things');
    await screen.findByText('That failed.');
    expect(tools.addCards).not.toHaveBeenCalled();
    openActivity();
    expect(screen.getByText('Delete set').closest('.worklog-step')?.className).toContain('is-failed');
    expect(screen.getByText('Add cards').closest('.worklog-step')?.className).toContain('is-failed');
    expect(screen.queryByText(/Use delete_set|Use add_cards/)).toBeNull();
    expect(toolResult(sent[1]).error).toMatch(/no tool called delete_set/);
    const failed = card(/^Failed: Create set “Big”/);
    expect(failed.className).toContain('is-failed');
    expect(within(failed).getByText('Those cards make more than 100 KB of notes.')).toBeTruthy();
  });

  it('Esc closes the activity sheet without closing Ask AI behind it', async () => {
    const tools = fakeTools();
    installAi([() => call('c1', 'add_cards', { setId: SET.id, cards: CARDS }), () => say('Added.')]);
    const onClose = vi.fn();
    render(<Assistant {...props(tools, false)} onClose={onClose} />);
    await ask('Add');
    await approve(/^Needs your OK: Add 2 cards/, 'Add');
    await screen.findByText('Added.');
    openActivity();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close activity' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Activity' })).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('says so when Undo would touch later changes', async () => {
    const tools = fakeTools({ undoAdd: vi.fn(() => false) });
    installAi([() => call('c1', 'add_cards', { setId: SET.id, cards: CARDS }), () => say('Added.')]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Add');
    await approve(/^Needs your OK: Add 2 cards/, 'Add');
    await screen.findByText('Added.');
    openActivity();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(within(card(/^Done: Add 2 cards/)).getByText("Couldn't undo: it has changed since.")).toBeTruthy();
  });

  it('add_quiz_questions appends to the named quiz and Undo takes only the added tail back', async () => {
    const quizRow = { id: 'quiz00001', title: 'Cells quiz', folderId: null, questions: [{ prompt: 'Old?', choices: ['a', 'b'], answer: 0, why: '' }], createdAt: 1, updatedAt: 1, best: null, last: null };
    const tools = fakeTools({ quizzes: () => [quizRow] });
    installAi([
      () => call('q1', 'add_quiz_questions', { quizId: 'quiz00001', questions: [{ prompt: 'New?', choices: ['a', 'b'], answer: 1 }] }),
      () => say('Added the question.')
    ]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Add a question to my cells quiz');
    await approve(/^Needs your OK: Add 1 question/, 'Create');
    await screen.findByText('Added the question.');
    expect(tools.appendQuizQuestions).toHaveBeenCalledWith('quiz00001', [{ prompt: 'New?', choices: ['a', 'b'], answer: 1, why: '' }]);
    const done = card(/^Done: Add 1 question to “Cells quiz”/);
    expect(within(done).getByText('Added 1 question.')).toBeTruthy();
    expect(within(done).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('#/quiz/quiz00001');
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(tools.undoAppendQuizQuestions).toHaveBeenCalledWith('quiz00001', [{ prompt: 'New?', choices: ['a', 'b'], answer: 1, why: '' }]);
    expect(card(/^Undone: Add 1 question/).className).toContain('is-undone');
  });

  it('add_quiz_questions Undo says it cannot when the quiz no longer ends with the added tail', async () => {
    const quizRow = { id: 'quiz00001', title: 'Cells quiz', folderId: null, questions: [{ prompt: 'Old?', choices: ['a', 'b'], answer: 0, why: '' }], createdAt: 1, updatedAt: 1, best: null, last: null };
    const tools = fakeTools({ quizzes: () => [quizRow], undoAppendQuizQuestions: vi.fn(() => false) });
    installAi([
      () => call('q1', 'add_quiz_questions', { quizId: 'quiz00001', questions: [{ prompt: 'New?', choices: ['a', 'b'], answer: 1 }] }),
      () => say('Added the question.')
    ]);
    render(<Assistant {...props(tools, false)} />);
    await ask('Add a question to my cells quiz');
    await approve(/^Needs your OK: Add 1 question/, 'Create');
    await screen.findByText('Added the question.');
    openActivity();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(within(card(/^Done: Add 1 question/)).getByText("Couldn't undo: it has changed since.")).toBeTruthy();
  });

  it('keeps the transcript, draft and card states when the panel closes and reopens', async () => {
    const tools = fakeTools();
    installAi([() => call('c1', 'create_set', { title: 'Organelles', cards: CARDS })]);
    const first = render(<Assistant {...props(tools)} />);
    await ask('Make me a set');
    expect(card(/^Needs your OK/)).toBeTruthy();
    first.unmount();
    // A card left waiting can't finish any more: it comes back as cancelled, and nothing ran.
    render(<Assistant {...props(tools)} />);
    // Loaded history folds its work log; expand it to see the settled card.
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    expect(card(/^Cancelled: Create set “Organelles”/)).toBeTruthy();
    expect(screen.getByText('Stopped: Ask AI was closed before this finished.')).toBeTruthy();
    expect(tools.createSet).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'half a thought' } });
    cleanup();
    render(<Assistant {...props(tools)} />);
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('half a thought');
  });

  it('a reload mid-reply stops it and keeps the partial answer', async () => {
    const tools = fakeTools();
    // A reply that has written some words and is still streaming when the page goes.
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    installAi([
      () =>
        new Response(
          new ReadableStream({
            start: (c) => {
              stream = c;
              c.enqueue(new TextEncoder().encode(data({ choices: [{ index: 0, delta: { content: 'Mitochondria make ATP' } }] })));
            }
          }),
          { status: 200 }
        )
    ]);
    const view = render(<Assistant {...props(tools)} />);
    await ask('What do mitochondria do?');
    await screen.findByText('Mitochondria make ATP');
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    // What an aborted fetch does to its body in a browser.
    stream.error(new DOMException('Stopped', 'AbortError'));
    const saved = () => JSON.parse(localStorage.getItem(CONVERSATIONS_KEY)!)[0].messages;
    expect(saved().map((m: { role: string; content: string }) => [m.role, m.content])).toEqual([
      ['user', 'What do mitochondria do?'],
      ['assistant', 'Mitochondria make ATP\n\n*(stopped)*']
    ]);
    // The stopped stream settles into the same single message, not a second copy.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull());
    view.unmount();
    expect(saved()).toHaveLength(2);
  });

  it('records parse defensively and tell the model what happened', () => {
    expect(parseActions([{ id: 'a', tool: 'create_set', summary: 'Create set', state: 'running', write: true }, { id: 'b' }, 'x'])).toEqual([
      { id: 'a', tool: 'create_set', summary: 'Create set', write: true, state: 'cancelled', detail: 'Interrupted: the chat was closed before this finished.' }
    ]);
    expect(actionNotes([{ id: 'a', tool: 'add_cards', summary: 'Add 2 cards to “Cells”', write: true, state: 'done', detail: 'Added 2 cards.' }])).toBe(
      '(Action: Add 2 cards to “Cells”: done. Added 2 cards.)'
    );
    expect(historyTurns([{ role: 'assistant', content: '', at: 1, actions: [{ id: 'a', tool: 'create_set', summary: 'Create set “X”', write: true, state: 'cancelled' }] }])).toEqual([
      { role: 'assistant', content: '(Action: Create set “X”: cancelled)' }
    ]);
    expect(resultDetail('add_cards', { added: 0, skipped: 2 })).toBe('Nothing new to add (2 already there).');
    expect(resultDetail('add_cards', { added: 1, skipped: 0, overflow: 3 })).toBe('Added 1 card (3 cards over the 200-card limit).');
    expect(resultDetail('add_cards', { added: 0, skipped: 1, overflow: 1 })).toBe('Nothing new to add (1 already there; 1 card over the 200-card limit).');
    expect(resultDetail('create_study_packs', { created: { folders: 2, notes: 2, sets: 2, quizzes: 2 }, errors: [] })).toBe('Saved 2 folders, 2 notes, 2 sets and 2 quizzes.');
    expect(resultDetail('create_study_packs', { created: { folders: 1, notes: 1, sets: 1, quizzes: 0 }, errors: [{ pack: 1, part: 'quiz', error: 'bad' }] })).toBe(
      'Saved 1 folder, 1 note and 1 set; 1 part failed.'
    );
    expect(resultDetail('add_quiz_questions', { added: 2 })).toBe('Added 2 questions.');
    expect(resultDetail('create_set_from_quiz', {})).toBe('Saved as a set.');
    expect(resultDetail('set_daily_goal', { dailyGoal: 30 })).toBe('Daily goal set to 30 answers a day.');
    expect(resultHref('add_quiz_questions', { quizId: 'quiz00001' })).toBe('#/quiz/quiz00001');
    expect(resultHref('create_set_from_quiz', { setId: 'ab12cd34' })).toBe('#/set/ab12cd34');
    expect(resultHref('set_daily_goal', {})).toBe('#/dashboard');
  });

  it('keeps the cards of a long reply through a save and reload', () => {
    const many = Array.from({ length: 20 }, (_, i) => ({
      id: `call-${i}`,
      tool: 'create_note',
      summary: `Create note ${i}`,
      write: true,
      state: 'done',
      detail: 'Saved as a note.'
    }));
    expect(parseActions(many)).toHaveLength(20);
  });
});

describe('undo in the app (AI-6)', () => {
  const NOTES = `${SAMPLE_MARKDOWN}\n`;
  const studyFetch = (url: string, body: any): Response | null => {
    const json = (v: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(v) }) as Response;
    if (url === '/api/health') return json({ status: 'ok' });
    if (url === '/api/generate') return json(makeGenerateResponse());
    if (url === '/api/cards') return json({ cards: applyCardEdits(extractCards(body.sourceMarkdown), body.edits) });
    return null;
  };
  const openAsk = async (notes = NOTES, settings: { confirmReads?: boolean } = {}) => {
    setApiKey('openai', KEY);
    const conn = newConnection('openai', []);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...settings, welcomeDismissed: true, ai: { connections: [conn], active: { connectionId: conn.id, model: 'gpt-4.1-mini' } } }));
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: notes } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await goToMode('Fill in blanks');
    await screen.findByLabelText('Blank 1');
    fireEvent.keyDown(window, { key: 'j', metaKey: true });
    await screen.findByLabelText('Message');
  };

  beforeEach(() => history.replaceState(null, '', '/'));

  it('keeps the decoys the AI gives a set, adds them to cards it already has, and undoes them', async () => {
    const decoys = ['Lysosome', 'Peroxisome'];
    const madeId = () => loadRecent().find((row) => row.title === 'Organelles')?.id ?? '';
    const again = { setId: '', cards: [{ ...CARDS[1]!, decoys: ['Nucleolus', 'Nucleoid'] }] };
    installAi(
      [
        () => call('c1', 'create_set', { title: 'Organelles', cards: [{ ...CARDS[0]!, decoys }, CARDS[1]!] }),
        () => call('c2', 'add_cards', Object.assign(again, { setId: madeId() })),
        () => say('All done.')
      ],
      studyFetch
    );
    await openAsk();
    await ask('Make me a set, then make it harder');
    await screen.findByText('All done.');
    const made = [{ term: 'Ribosome', wrong: decoys }];
    expect(loadProgress(madeId()).edits).toEqual({ decoys: [...made, { term: 'Nucleus', wrong: ['Nucleolus', 'Nucleoid'] }] });
    const added = card(/^Done: Add 1 card/);
    expect(within(added).getByText('Added wrong answers for 1 card.')).toBeTruthy();
    fireEvent.click(within(added).getByRole('button', { name: 'Undo' }));
    expect(loadProgress(madeId()).edits).toEqual({ decoys: made });
    // The set is as the AI made it again, so making it can be undone too.
    fireEvent.click(within(card(/^Done: Create set/)).getByRole('button', { name: 'Undo' }));
    expect(madeId()).toBe('');
  });

  it('gives the cards of a saved set topics, keeps the ones they have, and undoes it', async () => {
    const madeId = () => loadRecent().find((row) => row.title === 'Organelles')?.id ?? '';
    const held = [{ term: 'Ribosome', topic: 'Builds proteins' }];
    installAi(
      [
        () => call('c1', 'create_set', { title: 'Organelles', cards: [{ ...CARDS[0]!, topic: held[0]!.topic }, CARDS[1]!] }),
        () => call('c2', 'add_cards', { setId: madeId(), cards: [{ ...CARDS[0]!, topic: 'Something else' }, { ...CARDS[1]!, topic: 'Control' }] }),
        () => say('All done.')
      ],
      studyFetch
    );
    await openAsk();
    await ask('Give these cards topics');
    await screen.findByText('All done.');
    expect(loadProgress(madeId()).edits.topics).toHaveLength(2);
    expect(loadProgress(madeId()).edits.topics).toEqual(expect.arrayContaining([...held, { term: 'Nucleus', topic: 'Control' }]));
    const added = card(/^Done: Add 2 cards/);
    expect(within(added).getByText('Added topics to 1 card.')).toBeTruthy();
    fireEvent.click(within(added).getByRole('button', { name: 'Undo' }));
    expect(loadProgress(madeId()).edits).toEqual({ topics: held });
  });

  it('deduplicates real stored sets without sharing their IDs or changing storage', async () => {
    const sent = installAi([
      () => call('r1','list_sets',{}),
      () => call('c1','create_notes_set',{markdown: NOTES.trim()}),
      () => say('Not shared.')
    ], studyFetch);
    await openAsk(NOTES.trim(), { confirmReads: true });
    const before = loadRecent();
    const original = before.find(row => row.sourceMarkdown === NOTES.trim())!;
    await ask('Keep existing sets private');
    await approve(/^Needs your OK: Look at your sets/, 'Don’t share');
    await screen.findByText('Not shared.');
    // The open study set is explicitly attached by the keyboard shortcut;
    // the duplicate result itself must not contain a saved ID or link.
    const results = sent.at(-1).messages.filter((m: any) => m.role === 'tool').map((m: any) => JSON.parse(m.content));
    expect(results.at(-1)).toHaveProperty('error');
    expect(JSON.stringify(results)).not.toContain(original.id);
    expect(loadRecent()).toEqual(before);
  });

  it('adds confirmed cards to stored progress, and Undo puts the edits back exactly', async () => {
    const args = { setId: '', cards: CARDS };
    installAi([() => call('c1', 'add_cards', args), () => say('Added them.')], studyFetch);
    await openAsk();
    const id = loadRecent().find((row) => row.sourceMarkdown === NOTES)!.id;
    args.setId = id;
    const before = loadProgress(id).edits;
    await ask('Add two cards');
    await screen.findByText('Added them.');
    expect(card(/^Done: Add 2 cards/)).toBeTruthy();
    expect(loadProgress(id).edits.added?.map((c) => c.term)).toEqual(['Ribosome', 'Nucleus']);
    fireEvent.click(within(card(/^Done: Add 2 cards/)).getByRole('button', { name: 'Undo' }));
    expect(loadProgress(id).edits).toEqual(before);
    expect(card(/^Undone: Add 2 cards/)).toBeTruthy();
  });

  it('creates a confirmed set, can add to it in the same reply, and Undo removes only that new set', async () => {
    let had: string[] = [];
    installAi(
      [
        () => call('c1', 'create_set', { title: 'Organelles', cards: CARDS }),
        () => {
          const made = loadRecent().find((s) => !had.includes(s.id));
          return call('c2', 'add_cards', { setId: made?.id, cards: [{ term: 'Golgi apparatus', definition: 'Packages proteins' }] });
        },
        () => say('Made it.')
      ],
      studyFetch
    );
    await openAsk();
    had = loadRecent().map((s) => s.id);
    await ask('Make a set');
    // Both saves run straight away; the second call sees the set the first one made.
    await screen.findByText('Made it.');
    const made = loadRecent().find((s) => !had.includes(s.id));
    const newId = made?.id;
    expect(newId).toBeTruthy();
    expect(loadProgress(newId!).edits.added?.map((c) => c.term)).toEqual(['Golgi apparatus']);
    fireEvent.click(within(card(/^Done: Create set “Organelles”/)).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(loadRecent().map((s) => s.id)).toEqual(had));
    expect(screen.getByText('Deleted Organelles.')).toBeTruthy();
  });

  it('does not undo an AI-created set after its notes were edited under the same stable id (#276)', async () => {
    let had: string[] = [];
    installAi([() => call('c1', 'create_set', { title: 'Organelles', cards: CARDS }), () => say('Made it.')], studyFetch);
    await openAsk();
    had = loadRecent().map((s) => s.id);
    await ask('Make a set');
    await screen.findByText('Made it.');
    const made = loadRecent().find((s) => !had.includes(s.id))!;

    saveRecent(loadRecent().map((row) => (row.id === made.id ? { ...row, sourceMarkdown: `${row.sourceMarkdown}\nLearner edit.` } : row)));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: RECENT_KEY }));
    });
    fireEvent.click(within(card(/^Done: Create set “Organelles”/)).getByRole('button', { name: 'Undo' }));

    expect(loadRecent().some((s) => s.id === made.id)).toBe(true);
    expect(screen.queryByRole('group', { name: /^Undone: Create set “Organelles”/ })).toBeNull();
  });

  it('does not undo an AI-created set after the learner changes its progress', async () => {
    let had: string[] = [];
    installAi([() => call('c1', 'create_set', { title: 'Organelles', cards: CARDS }), () => say('Made it.')], studyFetch);
    await openAsk();
    had = loadRecent().map((s) => s.id);
    await ask('Make a set');
    await screen.findByText('Made it.');
    const made = loadRecent().find((s) => !had.includes(s.id))!;
    act(() => {
      updateStoredProgress(made.id, (p) => ({ ...p, starred: [...p.starred, 'card_0000000000000001'] }));
    });
    fireEvent.click(within(card(/^Done: Create set “Organelles”/)).getByRole('button', { name: 'Undo' }));
    expect(loadRecent().some((s) => s.id === made.id)).toBe(true);
    expect(screen.queryByRole('group', { name: /^Undone: Create set “Organelles”/ })).toBeNull();
  });

  it('does not undo an AI-created set the learner studied before a later AI change', async () => {
    let had: string[] = [];
    const madeId = () => loadRecent().find((s) => !had.includes(s.id))!.id;
    const starId = extractCards(notesFromCards('Organelles', CARDS))[0]!.id;
    const folder = createFolder('AI target', null)!;
    installAi(
      [
        () => call('c1', 'create_set', { title: 'Organelles', cards: CARDS }),
        () => say('Made it.'),
        () => call('c2', 'add_cards', { setId: madeId(), cards: [{ term: 'Golgi apparatus', definition: 'Packages proteins' }] }),
        () => call('c3', 'star_cards', { setId: madeId(), cardIds: [starId], starred: true }),
        () => call('c4', 'move_to_folder', { kind: 'set', id: madeId(), folderId: folder.id }),
        () => say('Added, starred and moved.')
      ],
      studyFetch
    );
    await openAsk();
    had = loadRecent().map((s) => s.id);
    await ask('Make a set');
    await screen.findByText('Made it.');
    const id = madeId();
    act(() => {
      updateStoredProgress(id, (p) => ({ ...p, attempts: [...p.attempts, { at: Date.now(), mode: 'test', correct: 1, total: 2, missed: [] }] }));
    });
    await ask('Add a card, star one and move it');
    await screen.findByText('Added, starred and moved.');
    // The set was made in the first turn, so its card is in that turn's activity sheet.
    fireEvent.click(screen.getAllByRole('button', { name: /^(Worked|Working|Thought)/ })[0]!);
    fireEvent.click(within(card(/^Done: Create set “Organelles”/)).getByRole('button', { name: 'Undo' }));
    expect(loadRecent().some((s) => s.id === id)).toBe(true);
    expect(loadProgress(id).attempts).toHaveLength(1);
    expect(screen.queryByRole('group', { name: /^Undone: Create set “Organelles”/ })).toBeNull();
  });

  it('still undoes an AI-created set after it is opened and its card count is reconciled', async () => {
    let had: string[] = [];
    installAi([() => call('c1', 'create_set', { title: 'Organelles', cards: CARDS }), () => say('Made it.')], studyFetch);
    await openAsk();
    had = loadRecent().map((s) => s.id);
    await ask('Make a set');
    await screen.findByText('Made it.');
    const made = loadRecent().find((s) => !had.includes(s.id))!;
    act(() => {
      updateStoredProgress(made.id, (p) => ({ ...p, cardCount: CARDS.length }));
    });
    fireEvent.click(within(card(/^Done: Create set “Organelles”/)).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(loadRecent().map((s) => s.id)).toEqual(had));
  });

  it('undoes an AI star and then the AI-created set it was added to', async () => {
    let had: string[] = [];
    const starId = extractCards(notesFromCards('Organelles', CARDS))[0]!.id;
    installAi(
      [
        () => call('c1', 'create_set', { title: 'Organelles', cards: CARDS }),
        () => {
          const made = loadRecent().find((s) => !had.includes(s.id));
          return call('c2', 'star_cards', { setId: made?.id, cardIds: [starId], starred: true });
        },
        () => say('Made and starred.')
      ],
      studyFetch
    );
    await openAsk();
    had = loadRecent().map((s) => s.id);
    await ask('Make and star a set');
    await screen.findByText('Made and starred.');
    const made = loadRecent().find((s) => !had.includes(s.id))!;
    expect(loadProgress(made.id).starred).toContain(starId);
    fireEvent.click(within(card(/^Done: Star 1 card in/)).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(loadProgress(made.id).starred).not.toContain(starId));
    fireEvent.click(within(card(/^Done: Create set “Organelles”/)).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(loadRecent().map((s) => s.id)).toEqual(had));
  });

  it('undoes an AI move and then the AI-created set it moved', async () => {
    let had: string[] = [];
    const folder = createFolder('AI target', null)!;
    installAi(
      [
        () => call('c1', 'create_set', { title: 'Organelles', cards: CARDS }),
        () => {
          const made = loadRecent().find((s) => !had.includes(s.id));
          return call('c2', 'move_to_folder', { kind: 'set', id: made?.id, folderId: folder.id });
        },
        () => say('Made and moved.')
      ],
      studyFetch
    );
    await openAsk();
    had = loadRecent().map((s) => s.id);
    await ask('Make a set and move it');
    await screen.findByText('Made and moved.');
    const made = loadRecent().find((s) => !had.includes(s.id))!;
    expect(made.folderId).toBe(folder.id);
    fireEvent.click(within(card(/^Done: Move/)).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(loadRecent().find((s) => s.id === made.id)?.folderId ?? null).toBeNull());
    fireEvent.click(within(card(/^Done: Create set “Organelles”/)).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(loadRecent().map((s) => s.id)).toEqual(had));
  });
});

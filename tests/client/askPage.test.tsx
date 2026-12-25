// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { newConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
import type { AppTools } from '../../src/client/ai/actions';
import { loadConversations, newConversation, saveConversations } from '../../src/client/ai/conversations';
import { noteStore } from '../../src/client/notes';
import Assistant from '../../src/client/components/Assistant';

const KEY = '[REDACTED]';
const SET = { id: 'set1', title: 'Cell biology', sourceMarkdown: '# Cells\n\n- **Mitochondria**: makes ATP\n' };

function aiSettings(): AiSettings {
  setApiKey('openai', KEY);
  const conn = newConnection('openai', []);
  return { connections: [conn], active: { connectionId: conn.id, model: 'gpt-4.1-mini' } };
}

function props(over: Record<string, unknown> = {}) {
  return {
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
}

const data = (v: unknown) => `data: ${JSON.stringify(v)}\n\n`;
function sse(chunks: string[]): Response {
  return new Response(
    new ReadableStream({
      start: (c) => (chunks.forEach((x) => c.enqueue(new TextEncoder().encode(x))), c.close())
    }),
    { status: 200 }
  );
}
const say = (text: string) => sse([data({ choices: [{ index: 0, delta: { content: text } }] }), data({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }), 'data: [DONE]\n\n']);
const call = (id: string, name: string, args: unknown) =>
  sse([
    data({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] }),
    data({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
    'data: [DONE]\n\n'
  ]);
const calls = (list: Array<[string, string, unknown]>) =>
  sse([
    ...list.map(([id, name, args], index) =>
      data({ choices: [{ index: 0, delta: { tool_calls: [{ index, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] })
    ),
    data({ choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
    'data: [DONE]\n\n'
  ]);

function installAi(replies: Response[]) {
  let i = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => replies[i++] ?? say('(no more replies)'))
  );
}

function fakeTools(over: Partial<AppTools> = {}): AppTools {
  const folders: Array<{ id: string; name: string; parentId: string | null; createdAt: number; color: string }> = [{ id: 'folder001', name: 'Biology', parentId: null, createdAt: 1, color: 'cobalt' }];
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
    createFolder: vi.fn((name: string, parentId?: string | null) => {
      const folder = { id: 'folder002', name, parentId: parentId ?? null, createdAt: 5, color: 'cobalt' };
      folders.push(folder);
      return folder;
    }),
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
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  });
}
const box = () => screen.getByLabelText('Message') as HTMLTextAreaElement;

beforeEach(() => {
  localStorage.clear();
  forgetAllKeys();
  vi.unstubAllGlobals();
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => (fn(0), 0));
});
afterEach(cleanup);

describe('the Ask AI page', () => {
  it('shows the heading and starters, and a starter fills the composer without sending', async () => {
    render(<Assistant {...props({ layout: 'page' })} />);
    expect(screen.getByRole('heading', { name: 'What are you studying?' })).toBeTruthy();
    // One side panel: the conversation list stays hidden until History opens it.
    expect(screen.queryByRole('region', { name: 'Conversations' })).toBeNull();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeTruthy();
    // The starters are chips under the box; More adds the rest.
    const chips = within(screen.getByRole('list', { name: 'Start with' })).getAllByRole('button');
    expect(chips.map((c) => c.textContent)).toEqual(['Study pack', 'Flashcards', 'Quiz', 'Notes', 'Explain', 'More…']);
    expect(screen.getByRole('list', { name: 'Start with' }).compareDocumentPosition(box()) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Notes' }));
    await act(async () => {});
    expect(box().value).toBe('Write notes about ');
    fireEvent.click(screen.getByRole('button', { name: 'Study pack' }));
    await act(async () => {});
    expect(box().value).toBe('Make a full study pack about ');
    // A topic typed after one tile is kept when another is picked instead.
    fireEvent.change(box(), { target: { value: 'Make a full study pack about photosynthesis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Explain' }));
    await act(async () => {});
    expect(box().value).toContain('photosynthesis');
    expect(box().value).not.toContain('study pack');
  });

  it('keeps unrelated composer references out of a one-click note request', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => {
      calls.push(String(init?.body));
      return say('First question.');
    }));
    // Let React commit the attachment before the scheduled automatic send.
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => setTimeout(() => run(0), 0));
    noteStore.put({ id: 'note00001', title: 'Water cycle', body: 'Evaporation marker', folderId: null, createdAt: 1, updatedAt: 1, setId: null });
    const state = props({ layout: 'page' });
    const view = render(<Assistant {...state} />);
    fireEvent.click(screen.getByRole('button', { name: 'Study actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Attach files/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Cell biology/ }));
    view.rerender(<Assistant {...state} request={{ id: 9, text: 'Quiz me on this note', setId: null, auto: true, noteId: 'note00001' }} />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toContain('Evaporation marker');
    expect(calls[0]).not.toContain('makes ATP');
    await screen.findAllByText('First question.');
    expect(within(screen.getByRole('list', { name: 'Attached references' })).getByText('Set: Cell biology')).toBeTruthy();
  });

  it('explains, once dismissibly, when the chosen model cannot save or open games', () => {
    // A tools-capable model (the default harness) shows no hint.
    const capable = render(<Assistant {...props({ layout: 'page', tools: fakeTools() })} />);
    expect(screen.queryByText(/can't save notes or sets/)).toBeNull();
    capable.unmount();
    // Pollinations never takes tools: chat works, saving does not.
    const conn = newConnection('pollinations', []);
    render(<Assistant {...props({ layout: 'page', tools: fakeTools(), ai: { connections: [conn], active: { connectionId: conn.id, model: 'openai-fast' } } })} />);
    expect(screen.getByText(/can't save notes or sets, or open games/)).toBeTruthy();
    expect(screen.getByText(/“tools” badge/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText(/can't save notes or sets/)).toBeNull();
  });

  it('saves a reply as a note once, then shows Saved disabled', async () => {
    const onSaveNote = vi.fn();
    render(<Assistant {...props({ layout: 'page', onSaveNote })} />);
    installAi([say('Here is the summary you asked for.')]);
    await ask('Write a summary');
    await screen.findByText('Here is the summary you asked for.');
    const button = screen.getByRole('button', { name: 'Save as note' });
    fireEvent.click(button);
    expect(onSaveNote).toHaveBeenCalledTimes(1);
    expect(onSaveNote.mock.calls[0]![0]).toContain('Here is the summary');
    const saved = screen.getByRole('button', { name: 'Saved' });
    expect(saved).toHaveProperty('disabled', true);
  });

  it('keeps the conversation list in a drawer behind a History button', () => {
    const { container } = render(<Assistant {...props({ layout: 'page', contextSetId: 'set1' })} />);
    const root = container.querySelector('aside')!;
    const history = screen.getByRole('button', { name: 'History' });
    expect(history.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(history);
    expect(history.getAttribute('aria-expanded')).toBe('true');
    expect(root.className).toContain('is-history-open');
    expect(screen.getByRole('region', { name: 'Conversations' })).toBeTruthy();
    expect(screen.getByLabelText('Search conversations')).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText('Search conversations'), { key: 'Escape' });
    expect(history.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(history);
  });

  it('does not close on Escape, and shows no token or price readout anywhere', () => {
    const onClose = vi.fn();
    const { container } = render(<Assistant {...props({ layout: 'page', onClose })} />);
    fireEvent.keyDown(container.querySelector('aside')!, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/could cost|Send anyway|\$\d|per M|\b\d+k? tokens?\b/);
  });

  it('shows a one-sentence connect state when nothing is connected yet', () => {
    render(<Assistant {...props({ layout: 'page', ai: { connections: [], active: null } })} />);
    expect(screen.getByText('It can explain your notes and make notes, flashcards and quizzes for you.')).toBeTruthy();
    expect(screen.getByRole('group', { name: 'Add a connection' })).toBeTruthy();
  });

  it('starts free in one press, and keeps the provider list behind Choose an AI', () => {
    const onAiChange = vi.fn();
    render(<Assistant {...props({ layout: 'page', ai: { connections: [], active: null }, onAiChange })} />);
    const add = within(screen.getByRole('group', { name: 'Add a connection' }));
    expect(add.getAllByRole('button')).toHaveLength(2);
    const choose = add.getByRole('button', { name: /^Choose an AI/ });
    fireEvent.click(choose);
    expect(choose.getAttribute('aria-expanded')).toBe('true');
    expect(add.getByRole('button', { name: 'Claude' })).toBeTruthy();
    // Start free is Kilo, so the list does not offer it a second time.
    expect(add.queryByRole('button', { name: 'Kilo' })).toBeNull();

    // What the free service may do with a message is said before it is chosen.
    const free = add.getByRole('button', { name: /^Start free/ });
    expect(free.textContent).toContain('may keep and train on what you send and any saved notes it reads');
    fireEvent.click(free);
    const next = onAiChange.mock.calls[0]![0];
    expect(next.connections.map((c: { type: string }) => c.type)).toEqual(['kilo']);
    expect(next.active.connectionId).toBe(next.connections[0].id);
  });

  it.each(['page', 'dock'] as const)('hands off first-provider focus in the %s', (layout) => {
    const onAiChange = vi.fn();
    const options = { layout, ai: { connections: [], active: null }, onAiChange };
    const view = render(<Assistant {...props(options)} />);
    const free = screen.getByRole('button', { name: /^Start free/ });
    free.focus();
    fireEvent.click(free);
    view.rerender(<Assistant {...props({ ...options, ai: onAiChange.mock.calls[0]![0] })} />);
    expect(document.activeElement).toBe(screen.getByLabelText('Message'));
  });

  it.each(['page', 'dock'] as const)('focuses required key setup after choosing Claude in the %s', (layout) => {
    const onAiChange = vi.fn();
    const options = { layout, ai: { connections: [], active: null }, onAiChange };
    const view = render(<Assistant {...props(options)} />);
    fireEvent.click(screen.getByRole('button', { name: /^Choose an AI/ }));
    const claude = screen.getByRole('button', { name: 'Claude' });
    claude.focus();
    fireEvent.click(claude);
    view.rerender(<Assistant {...props({ ...options, ai: onAiChange.mock.calls[0]![0] })} />);
    expect(document.activeElement).toBe(screen.getByLabelText('Claude API key'));
  });

  it('lists your messages in a strip beside the page chat, not in the dock', () => {
    const chat = newConversation({ id: 'chatjump1', now: 1_000 });
    saveConversations([
      {
        ...chat,
        title: 'Cells',
        messages: [
          { role: 'user', content: 'What makes ATP?', at: 1_001 },
          { role: 'assistant', content: 'Mitochondria.', at: 1_002 },
          { role: 'user', content: 'Quiz me on it', at: 1_003 },
          { role: 'assistant', content: 'Sure.', at: 1_004 }
        ]
      }
    ]);
    render(<Assistant {...props({ layout: 'page' })} />);
    const strip = screen.getByRole('navigation', { name: 'Jump back in this chat' });
    const ticks = within(strip).getAllByRole('button');
    expect(ticks.map((t) => t.getAttribute('aria-label'))).toEqual(['Jump to 1 of 2: What makes ATP?', 'Jump to 2 of 2: Quiz me on it']);
    fireEvent.click(ticks[0]!);
    expect(ticks[0]!.getAttribute('aria-current')).toBe('location');
    cleanup();
    render(<Assistant {...props()} />);
    expect(screen.queryByRole('navigation', { name: 'Jump back in this chat' })).toBeNull();
  });

  it('the dock offers the full page, and still closes on Escape', () => {
    const onClose = vi.fn();
    const onExpand = vi.fn();
    const { container } = render(<Assistant {...props({ onClose, onExpand })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open full page' }));
    expect(onExpand).toHaveBeenCalled();
    fireEvent.keyDown(container.querySelector('aside')!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalled();
  });
});

describe('saving from the chat', () => {
  it('a tool save runs at once, shows Done with Open, and Undo removes it', async () => {
    const tools = fakeTools();
    installAi([call('c1', 'create_note', { title: 'Cells', markdown: '# Cells\n\nNotes body.' }), say('Saved.')]);
    render(<Assistant {...props({ layout: 'page', tools })} />);
    await ask('Save a note on cells');
    await screen.findByText('Saved.');
    expect(tools.createNote).toHaveBeenCalledWith({ title: 'Cells', markdown: '# Cells\n\nNotes body.', folderId: null });
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const done = screen.getByRole('group', { name: /^Done: Save note “Cells”/ });
    expect(within(done).getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('#/note/note00001');
    fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
    expect(tools.undoItem).toHaveBeenCalledWith('note', 'note00001', 7);
    expect(screen.getByRole('group', { name: /^Undone: Save note/ })).toBeTruthy();
  });

  it('Undo on a save still works long afterwards (no minute-long expiry)', async () => {
    const tools = fakeTools();
    installAi([call('c1', 'create_note', { title: 'Cells', markdown: '# Cells\n\nNotes body.' }), say('Saved.')]);
    render(<Assistant {...props({ layout: 'page', tools })} />);
    await ask('Save a note on cells');
    await screen.findByText('Saved.');
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const done = screen.getByRole('group', { name: /^Done: Save note “Cells”/ });
    const realNow = Date.now;
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 3_600_000);
    try {
      fireEvent.click(within(done).getByRole('button', { name: 'Undo' }));
      expect(tools.undoItem).toHaveBeenCalledWith('note', 'note00001', 7);
      expect(screen.getByRole('group', { name: /^Undone: Save note/ })).toBeTruthy();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('a one-card cards reply still offers to save it as a set', async () => {
    installAi([say('```cards\nATP | energy\n```')]);
    render(<Assistant {...props()} />);
    await ask('Make one flashcard');
    await screen.findByRole('button', { name: 'Save to a set' });
  });

  it('makes a whole pack in one go: folder, then note, set and quiz into it', async () => {
    const tools = fakeTools();
    const quizQ = [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: 'It burns fuel.' }];
    installAi([
      call('c1', 'create_folder', { name: 'Cell biology' }),
      calls([
        ['c2', 'create_note', { title: 'Cells', markdown: '# Cells\n\nBody.', folderId: 'folder002' }],
        ['c3', 'create_set', { title: 'Cells cards', cards: [{ term: 'ATP', definition: 'energy' }], folderId: 'folder002' }],
        ['c4', 'create_quiz', { title: 'Cells quiz', questions: quizQ, folderId: 'folder002' }]
      ]),
      say('Your pack is ready.')
    ]);
    render(<Assistant {...props({ layout: 'page', tools })} />);
    await ask('Make a full study pack on cells');
    await screen.findByText('Your pack is ready.');
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    expect(tools.createFolder).toHaveBeenCalledWith('Cell biology', null);
    expect(tools.createNote).toHaveBeenCalledWith({ title: 'Cells', markdown: '# Cells\n\nBody.', folderId: 'folder002' });
    expect(tools.createSet).toHaveBeenCalledWith([{ term: 'ATP', definition: 'energy' }], 'Cells cards', 'folder002');
    expect(tools.createQuiz).toHaveBeenCalledWith({ title: 'Cells quiz', questions: quizQ, folderId: 'folder002' });
    expect(screen.getByRole('group', { name: /^Done: Create folder/ })).toBeTruthy();
    expect(screen.getByRole('group', { name: /^Done: Create quiz/ })).toBeTruthy();
  });

  it('without tools, a finished reply offers Copy, Save as note, a set save and a quiz save', async () => {
    const onSaveNote = vi.fn();
    const onSaveQuiz = vi.fn();
    const reply = [
      'Here is your quiz and cards.',
      '',
      '```quiz',
      JSON.stringify({ title: 'Cells quiz', questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: 'Fuel.' }] }),
      '```',
      '',
      '```cards',
      'ATP | energy',
      'DNA | code',
      '```'
    ].join('\n');
    installAi([say(reply)]);
    render(<Assistant {...props({ onSaveNote, onSaveQuiz })} />);
    await ask('Quiz me and make cards');
    await screen.findByText('Here is your quiz and cards.');
    expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save as note' }));
    expect(onSaveNote).toHaveBeenCalledWith('Here is your quiz and cards.');
    expect(screen.getByRole('button', { name: 'Save to a set' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save quiz' }));
    expect(onSaveQuiz).toHaveBeenCalledWith({
      title: 'Cells quiz',
      questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: 'Fuel.' }]
    });
    expect(screen.queryByText(/```quiz/)).toBeNull();
  });

  it('does not offer Save quiz or Save to a set when the same reply already saved them by tool', async () => {
    const tools = fakeTools();
    const reply = [
      'Saved your quiz and cards.',
      '',
      '```quiz',
      JSON.stringify({ title: 'Cells quiz', questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: 'Fuel.' }] }),
      '```',
      '',
      '```cards',
      'ATP | energy',
      'DNA | code',
      '```'
    ].join('\n');
    installAi([
      calls([
        ['c1', 'create_quiz', { title: 'Cells quiz', questions: [{ prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0 }] }],
        ['c2', 'create_set', { title: 'Cells cards', cards: [{ term: 'ATP', definition: 'energy' }] }]
      ]),
      say(reply)
    ]);
    render(<Assistant {...props({ layout: 'page', tools, onSaveQuiz: () => {}, onSaveNote: () => {} })} />);
    await ask('Make a quiz and flashcards about cells and save them');
    await screen.findByText('Saved your quiz and cards.');
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    expect(screen.getByRole('group', { name: /^Done: Create quiz/ })).toBeTruthy();
    expect(screen.getByRole('group', { name: /^Done: Create a set|Done: Create set/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save quiz' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save to a set' })).toBeNull();
  });

  it('keeps the reply and its open_screen card when the screen change unmounts the chat', async () => {
    const tools = fakeTools();
    installAi([call('c1', 'open_screen', { destination: '#/review' }), say('Opening Review for you.')]);
    render(<Assistant {...props({ layout: 'page', tools })} />);
    await ask('Open the Review screen');
    await screen.findByText('Opening Review for you.');
    await waitFor(() => expect(window.location.hash).toBe('#/review'));
    cleanup();
    const messages = loadConversations()[0]!.messages;
    const last = messages[messages.length - 1]!;
    expect(last.role).toBe('assistant');
    expect(last.content).toContain('Opening Review for you.');
    expect(last.actions?.map((a) => a.tool)).toEqual(['open_screen']);
  });
});

describe('the one-line composer', () => {
  function stubRecorder() {
    class FakeRecorder {}
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    vi.stubGlobal('navigator', { ...navigator, mediaDevices: { getUserMedia: vi.fn(() => new Promise(() => {})) } });
  }

  it('shows the mic while the box is empty and Send once there is something to send; Stop while a reply runs', async () => {
    stubRecorder();
    let finish: (r: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => (finish = resolve))));
    render(<Assistant {...props({ layout: 'page' })} />);
    expect(screen.getByRole('button', { name: 'Record audio' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    // The paperclip lives in + now.
    expect(screen.queryByRole('button', { name: /Attach materials/ })).toBeNull();

    fireEvent.change(box(), { target: { value: 'Explain osmosis' } });
    expect(screen.queryByRole('button', { name: 'Record audio' })).toBeNull();
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(send);
    });
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    await act(async () => finish(say('Water moves across a membrane.')));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Record audio' })).toBeTruthy());
  });

  it('keeps the recording controls while recording, even after typing', async () => {
    stubRecorder();
    render(<Assistant {...props({ layout: 'page' })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Record audio' }));
    expect(screen.getByText('Waiting for the microphone…')).toBeTruthy();
    fireEvent.change(box(), { target: { value: 'and this' } });
    expect(screen.getByText('Waiting for the microphone…')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Send' })).toBeTruthy();
  });

  it('hides the context meter until the chat is half full', async () => {
    const { default: ContextMeter } = await import('../../src/client/components/ContextMeter');
    const at = (inputTokens: number, contextWindow?: number) => ({ inputTokens, outputTokens: 0, totalTokens: inputTokens, contextWindow, over: false, overBy: 0 });
    const { rerender } = render(<ContextMeter estimate={at(4_000, 10_000)} minFraction={0.5} />);
    expect(screen.queryByRole('button', { name: /Context window/ })).toBeNull();
    rerender(<ContextMeter estimate={at(6_200, 10_000)} minFraction={0.5} />);
    expect(screen.getByRole('button', { name: /Context window: 6.2k of 10k tokens used \(62%\)/ })).toBeTruthy();
    rerender(<ContextMeter estimate={at(6_200)} minFraction={0.5} />);
    expect(screen.queryByRole('button', { name: /Context/ })).toBeNull();
    rerender(<ContextMeter estimate={at(1_000, 10_000)} />);
    expect(screen.getByRole('button', { name: /Context window/ })).toBeTruthy();
  });
});

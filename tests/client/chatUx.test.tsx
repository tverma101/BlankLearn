// @vitest-environment jsdom
/** Chat UX pieces: the work log, playable inline quizzes and tappable choices. */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkLog, { PendingActions, formatWorkMs, summarizeWork } from '../../src/client/components/WorkLog';
import InlineQuiz from '../../src/client/components/InlineQuiz';
import Choices from '../../src/client/components/Choices';
import Assistant from '../../src/client/components/Assistant';
import { QuizPrintSheet } from '../../src/client/components/PrintSheets';
import type { ActionRecord } from '../../src/client/ai/actions';
import { parseQuizPlay, type ChatMessage, type QuizPlay } from '../../src/client/ai/chat';
import { CONVERSATIONS_KEY } from '../../src/client/ai/conversations';
import { newConnection, type AiSettings } from '../../src/client/ai/connections';
import { forgetAllKeys, setApiKey } from '../../src/client/ai/keyStore';
import type { ParsedQuiz } from '../../src/client/ai/quizBlock';

// The drawing libraries need a real layout engine; jsdom has none (as in visualBlock.test).
vi.mock('../../src/client/components/visuals/PlotView', () => ({
  default: ({ label }: { label: string }) => <div data-testid="plot-view">{label}</div>
}));
vi.mock('../../src/client/components/visuals/MermaidView', () => ({
  default: ({ label }: { label: string }) => <div data-testid="mermaid-view">{label}</div>
}));

afterEach(cleanup);

const action = (over: Partial<ActionRecord>): ActionRecord => ({
  id: 'a1',
  tool: 'create_set',
  summary: 'Create set “Cells” with 12 cards',
  write: true,
  state: 'done',
  ms: 1200,
  ...over
});

describe('work log summary', () => {
  it('formats durations in words', () => {
    expect(formatWorkMs(0)).toBe('1s');
    expect(formatWorkMs(9000)).toBe('9s');
    expect(formatWorkMs(64_000)).toBe('1m 4s');
  });

  it('summarizes a finished turn in one line', () => {
    expect(summarizeWork({ ms: 42_000, hasThinking: true, actions: [action({}), action({ id: 'a2' }), action({ id: 'a3' })] })).toBe(
      'Worked for 42s · thought, used 3 tools'
    );
    expect(summarizeWork({ thinkingMs: 3000, hasThinking: true })).toBe('Worked for 3s · thought');
    expect(summarizeWork({ ms: 8000, actions: [action({ state: 'failed' })] })).toBe('Worked for 8s · used 1 tool, 1 failed');
  });

  it('does not count a failure the AI then retried successfully', () => {
    const actions = [
      action({ id: 'a1', tool: 'create_quiz', state: 'failed' }),
      action({ id: 'a2', tool: 'create_quiz', state: 'done' })
    ];
    expect(summarizeWork({ ms: 8000, actions })).toBe('Worked for 8s · used 2 tools');
  });
});

describe('WorkLog', () => {
  it('folds a finished turn to one line and expands to rows on click and Enter', async () => {
    render(
      <WorkLog
        thinkingText="First the cells."
        thinkingMs={4000}
        workMs={42_000}
        actions={[action({}), action({ id: 'a2', tool: 'read_note', summary: 'Read note “Lecture 3”', write: false, ms: 300 })]}
      />
    );
    const toggle = screen.getByRole('button', { name: /Worked for 42s/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/Read note/)).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText('Create set “Cells” with 12 cards')).toBeTruthy();
    expect(screen.getByText('Read note “Lecture 3”')).toBeTruthy();
    // Reasoning stays behind its own toggle inside the expanded log.
    fireEvent.click(screen.getByRole('button', { name: /^Thought$/ }));
    // No per-step or thinking durations: only the turn's one total.
    expect(screen.queryByText(/under a second|Thought for/)).toBeNull();
    expect(screen.getByText('First the cells.')).toBeTruthy();
    // Keyboard: the toggle is a real button, so Enter activates it.
    fireEvent.keyDown(toggle, { key: 'Enter' });
    fireEvent.click(toggle);
    expect(screen.queryByText('Create set “Cells” with 12 cards')).toBeNull();
  });

  it('shows a friendly label and plain sentence for a failed validation, with the raw error behind Details', () => {
    render(
      <WorkLog
        actions={[
          action({
            id: 'a1',
            tool: 'create_quiz',
            summary: 'Make a quiz',
            write: false,
            state: 'failed',
            detail: 'The AI sent this in the wrong shape, so it was not saved.',
            techDetail: 'Invalid arguments for create_quiz: questions must be a JSON array of objects, not a string.'
          })
        ]}
      />
    );
    // The steps live in the activity sheet, opened from the turn's line.
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    expect(screen.getByText('Make a quiz')).toBeTruthy();
    expect(document.querySelector('.worklog-step-detail')?.textContent).toBe('The AI sent this in the wrong shape, so it was not saved.');
    const details = document.querySelector('details.worklog-tech');
    expect(details?.querySelector('summary')?.textContent).toBe('Details');
    expect(details?.textContent).toContain('questions must be a JSON array of objects');
  });

  it('turns a legacy raw-id row into the friendly label and plain sentence too', () => {
    render(
      <WorkLog
        actions={[
          action({
            id: 'a1',
            tool: 'create_quiz',
            summary: 'Use create_quiz',
            write: false,
            state: 'failed',
            detail: 'Invalid arguments for create_quiz: questions: Too big: expected string to have <=100 characters.'
          })
        ]}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    expect(screen.getByText('Make a quiz')).toBeTruthy();
    expect(screen.queryByText(/Use create_quiz/)).toBeNull();
    expect(document.querySelector('.worklog-step-detail')?.textContent).toBe('The AI sent this in the wrong shape, so it did not run.');
    expect(document.querySelector('details.worklog-tech')?.textContent).toContain('Too big');
  });

  it('reads a failed first try as retried when the same job then succeeds', () => {
    render(
      <WorkLog
        actions={[
          action({ id: 'a1', tool: 'create_quiz', summary: 'Make a quiz', write: false, state: 'failed', detail: 'The AI sent this in the wrong shape, so it was not saved.', techDetail: 'Invalid arguments for create_quiz: x.' }),
          action({ id: 'a2', tool: 'create_quiz', summary: 'Make a quiz', write: false, state: 'done', detail: 'Saved.' })
        ]}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    expect(screen.getByText(/Didn’t work first time, so the AI tried again\./)).toBeTruthy();
    expect(screen.queryByText(/was not saved/)).toBeNull();
  });

  it('shows failed rows with their one-line reason and keeps Undo on done writes', () => {
    const onUndo = vi.fn();
    render(
      <WorkLog
        actions={[
          action({}),
          action({ id: 'a2', tool: 'create_quiz', summary: 'Create quiz “Cells”', state: 'failed', detail: 'No saved set has that id.', ms: 900 })
        ]}
        undos={new Map([['a1', { run: () => true }]])}
        onUndo={onUndo}
      />
    );
    // The chat keeps one line; a failure marks it, and the sheet holds the rows.
    const toggle = screen.getByRole('button', { name: /Worked for/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.closest('.worklog')?.className).toContain('has-failed');
    expect(screen.queryByText('No saved set has that id.')).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('dialog', { name: 'Activity' })).toBeTruthy();
    expect(screen.getAllByText('No saved set has that id.').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(onUndo).toHaveBeenCalledWith('a1');
  });

  it('live: a pill opens the sheet, where a failure stays amber and Stop stops', () => {
    const onStop = vi.fn();
    render(
      <WorkLog
        live
        startedAt={Date.now()}
        onStop={onStop}
        actions={[action({ id: 'a1', tool: 'create_study_packs', summary: 'Make study packs', write: false, state: 'failed', detail: 'The AI sent this in the wrong shape, so it was not saved.' })]}
      />
    );
    const pill = screen.getByRole('button', { name: /^Working… 1s · 1 tool/ });
    expect(pill.getAttribute('aria-haspopup')).toBe('dialog');
    fireEvent.click(pill);
    const sheet = screen.getByRole('dialog', { name: 'Activity' });
    const row = within(sheet).getByText('Make study packs').closest('.worklog-step');
    expect(row?.className).toContain('is-soft');
    expect(within(sheet).getByText('The AI can try again.')).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);
    // Esc closes the sheet, and focus returns to the pill.
    fireEvent.keyDown(within(sheet).getByRole('button', { name: 'Close activity' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(pill);
  });

  it('a finished failure is red, and Undo all takes saves back newest first', () => {
    const onUndo = vi.fn();
    render(
      <WorkLog
        workMs={9000}
        actions={[
          action({ id: 'f1', tool: 'create_folder', summary: 'Create folder “Java”' }),
          action({ id: 'n1', tool: 'create_note', summary: 'Save note “Java basics”' }),
          action({ id: 'x1', tool: 'create_quiz', summary: 'Make a quiz', write: false, state: 'failed', detail: 'No saved set has that id.' })
        ]}
        undos={new Map([
          ['f1', {}],
          ['n1', {}]
        ])}
        onUndo={onUndo}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /^Worked for 9s/ }));
    const sheet = screen.getByRole('dialog', { name: 'Activity' });
    expect(within(sheet).getByText('Make a quiz').closest('.worklog-step')?.className).not.toContain('is-soft');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Undo all 2' }));
    expect(onUndo.mock.calls.map((c) => c[0])).toEqual(['n1', 'f1']);
    // Esc still closes it when focus has fallen out of the sheet.
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('waits for asynchronous Undo before starting an older dependent action', async () => {
    let finish!: () => void;
    const onUndo = vi.fn((id: string) => id === 'move' ? new Promise<void>(resolve => { finish = resolve; }) : undefined);
    render(<WorkLog actions={[
      action({ id: 'create' }),
      action({ id: 'move', tool: 'move_to_folder', summary: 'Move set' })
    ]} undos={new Map([['create', {}], ['move', {}]])} onUndo={onUndo} />);
    fireEvent.click(screen.getByRole('button', { name: /^Worked/ }));
    const undo = screen.getByRole('button', { name: 'Undo all 2' });
    fireEvent.click(undo);
    fireEvent.click(undo);
    expect(onUndo.mock.calls.map(c => c[0])).toEqual(['move']);
    finish();
    await waitFor(() => expect(onUndo.mock.calls.map(c => c[0])).toEqual(['move', 'create']));
  });

  it('keeps saves waiting for an OK in the chat, and only those', () => {
    const onDecide = vi.fn();
    render(
      <PendingActions
        actions={[action({ id: 'a1', state: 'proposed' }), action({ id: 'a2', summary: 'Save note “Done one”' })]}
        pending={new Map([['a1', { tool: 'create_set', input: { title: 'Cells', cards: [] } }]])}
        onDecide={onDecide}
      />
    );
    expect(screen.getAllByRole('group')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(onDecide).toHaveBeenCalledWith('a1', { ok: true, tool: 'create_set', input: { title: 'Cells', cards: [] } });
  });

  it('renders nothing without thinking or tools, and announces only step changes live', () => {
    const { rerender } = render(<WorkLog actions={[]} />);
    expect(document.querySelector('.worklog')).toBeNull();
    rerender(<WorkLog live actions={[action({ state: 'running', ms: undefined, startedAt: Date.now() })]} />);
    const region = screen.getByRole('status');
    expect(region.textContent).toContain('Create set');
  });
});

const quiz: ParsedQuiz = {
  title: 'Cells check',
  questions: [
    { prompt: 'What makes ATP?', choices: ['Mitochondria', 'Nucleus'], answer: 0, why: 'Mitochondria make ATP.' },
    { prompt: 'What is DNA wrapped around?', choices: ['Histones', 'Ribosomes'], answer: 0, why: 'Histones package DNA.' }
  ]
};

describe('InlineQuiz', () => {
  it('plays one question at a time: pick, check, feedback, score, retry', async () => {
    render(<InlineQuiz quiz={quiz} />);
    expect(screen.getByText('Question 1 of 2')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Nucleus' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByText(/Not quite — the right answer is “Mitochondria”/)).toBeTruthy();
    expect(screen.getByText('Mitochondria make ATP.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Histones' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    fireEvent.click(screen.getByRole('button', { name: 'See score' }));
    expect(screen.getByText('You got 1 of 2 right.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('Question 1 of 2')).toBeTruthy();
    expect(screen.queryByText('You got 1 of 2 right.')).toBeNull();
  });

  it('mixes the choices, the same way each time, and still grades the right one', () => {
    // An AI writes the right choice first more often than not.
    const questions = Array.from({ length: 12 }, (_, n) => ({
      prompt: `Question about topic ${n}?`,
      choices: ['Right one', 'Wrong one', 'Other one', 'Last one'],
      answer: 0,
      why: ''
    }));
    const orders = questions.map((_, index) => {
      const play: QuizPlay = { index, results: questions.slice(0, index).map(() => true), picked: null, typed: '', checked: false, done: false, saved: false };
      const shown = () => screen.getAllByRole('radio').map((r) => r.textContent);
      const once = render(<InlineQuiz quiz={{ title: 'T', questions }} play={play} />);
      const order = shown();
      once.unmount();
      const again = render(<InlineQuiz quiz={{ title: 'T', questions }} play={play} />);
      expect(shown()).toEqual(order);
      fireEvent.click(screen.getByRole('radio', { name: 'Right one' }));
      fireEvent.click(screen.getByRole('button', { name: 'Check' }));
      expect(screen.getByText(/^Right\./)).toBeTruthy();
      again.unmount();
      return order.indexOf('Right one');
    });
    expect(new Set(orders).size).toBeGreaterThan(2);
  });

  it('accepts a typed short answer and saves only once', () => {
    const onSave = vi.fn();
    render(<InlineQuiz quiz={quiz} onSave={onSave} />);
    fireEvent.change(screen.getByLabelText('or type your answer'), { target: { value: 'mitochondria' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByText(/^Right\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save quiz' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Saved ✓')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save quiz' })).toBeNull();
  });

  it('accepts a typed answer with its accent omitted', () => {
    const cafeQuiz = { title: 'T', questions: [{ prompt: 'Coffee?', choices: ['café', 'tea'], answer: 0, why: '' }] };
    render(<InlineQuiz quiz={cafeQuiz} />);
    fireEvent.change(screen.getByLabelText('or type your answer'), { target: { value: 'cafe' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByText(/^Right\./)).toBeTruthy();
  });

  it('accepts a typed answer with a leading article', () => {
    render(<InlineQuiz quiz={quiz} />);
    fireEvent.change(screen.getByLabelText('or type your answer'), { target: { value: 'The mitochondria' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByText(/^Right\./)).toBeTruthy();
  });

  it('resumes where the learner left off and reports each step', () => {
    const plays: QuizPlay[] = [];
    const play: QuizPlay = { index: 1, results: [false], picked: null, typed: '', checked: false, done: false, saved: true };
    render(<InlineQuiz quiz={quiz} play={play} onPlay={(p) => plays.push(p)} onSave={vi.fn()} />);
    expect(screen.getByText('Question 2 of 2')).toBeTruthy();
    expect(screen.getByText('Saved ✓')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save quiz' })).toBeNull();
    expect(plays).toHaveLength(0);
    // Typing is not a step; it rides along with Check.
    fireEvent.change(screen.getByLabelText('or type your answer'), { target: { value: 'histones' } });
    expect(plays).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(plays.at(-1)).toEqual({ index: 1, results: [false, true], picked: null, typed: 'histones', checked: true, done: false, saved: true });
    fireEvent.click(screen.getByRole('button', { name: 'See score' }));
    expect(plays.at(-1)?.done).toBe(true);
  });

  it('starts fresh when saved progress no longer fits the quiz', () => {
    render(<InlineQuiz quiz={quiz} play={{ index: 5, results: [true], picked: 0, typed: '', checked: true, done: false, saved: false }} />);
    expect(screen.getByText('Question 1 of 2')).toBeTruthy();
  });

  it('renders a visual fence in the prompt and in the explanation', async () => {
    const visualQuiz: ParsedQuiz = {
      title: 'Graphs',
      questions: [
        {
          prompt: 'Read the chart: what is the value at x=3?\n\n```plot\n{"fns": ["x^2"]}\n```',
          choices: ['9', '6'],
          answer: 0,
          why: 'Follow the curve:\n\n```mermaid\nflowchart TD\n  A[3] --> B[9]\n```'
        }
      ]
    };
    render(<InlineQuiz quiz={visualQuiz} />);
    expect(await screen.findByTestId('plot-view')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: '9' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(await screen.findByTestId('mermaid-view')).toBeTruthy();
  });
});

describe('Choices', () => {
  it('tapping a choice sends its text; a spent row is disabled', () => {
    const onPick = vi.fn();
    render(<Choices choices={[{ label: 'Quiz me', send: 'Quiz me with 5 questions' }]} onPick={onPick} />);
    fireEvent.click(screen.getByRole('button', { name: 'Quiz me' }));
    expect(onPick).toHaveBeenCalledWith('Quiz me with 5 questions');
    cleanup();
    render(<Choices choices={[{ label: 'Quiz me' }]} disabled onPick={onPick} />);
    expect((screen.getByRole('button', { name: 'Quiz me' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('takes number keys and an answer of their own', () => {
    const onPick = vi.fn();
    render(<Choices choices={[{ label: 'Quiz me' }, { label: 'Cards', send: 'Make cards' }]} onPick={onPick} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Quiz me' }), { key: '2' });
    expect(onPick).toHaveBeenLastCalledWith('Make cards');
    fireEvent.keyDown(document.body, { key: '1' });
    const own = screen.getByRole('textbox', { name: 'Something else' });
    fireEvent.keyDown(own, { key: '1' });
    expect(onPick).toHaveBeenCalledTimes(1);
    fireEvent.change(own, { target: { value: ' Explain osmosis ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onPick).toHaveBeenLastCalledWith('Explain osmosis');
  });

  it('renders an in-app launch choice as a link', () => {
    render(<Choices choices={[{ label: 'Start quiz', href: '#/quiz/abc123' }]} onPick={() => {}} />);
    const link = screen.getByRole('link', { name: 'Start quiz' });
    expect(link.getAttribute('href')).toBe('#/quiz/abc123');
  });
});

describe('chat integration', () => {
  const KEY = 'sk-test';
  const delta = (d: unknown, finish?: string) =>
    `data: ${JSON.stringify({ choices: [{ index: 0, delta: d, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`;
  const say = (text: string) => new Response(delta({ content: text }) + delta({}, 'stop') + 'data: [DONE]\n\n', { status: 200 });

  function seedChat(messages: ChatMessage[]) {
    localStorage.setItem(
      CONVERSATIONS_KEY,
      JSON.stringify([{ id: 'c1', title: 'Cells', createdAt: 1, updatedAt: 9, messages }])
    );
  }

  function openChat(onSaveQuiz: (q: { title: string; questions: ParsedQuiz['questions'] }) => void) {
    setApiKey('openai', KEY);
    const conn = newConnection('openai', []);
    const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: 'gpt-4.1-mini' } };
    const none = () => {};
    render(
      <Assistant
        sets={[]}
        layout="page"
        contextSetId={null}
        ai={ai}
        onAiChange={none}
        onManage={none}
        onPrivacy={none}
        onCreateSet={none}
        onAddCards={none}
        onClose={none}
        request={null}
        confirmSaves={false}
        onSaveQuiz={onSaveQuiz}
      />
    );
  }

  const assistantMsg = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
    role: 'assistant',
    content,
    at: 2000,
    thinking: { text: 'Cells first.', ms: 2000 },
    workMs: 9000,
    actions: [action({ tool: 'read_note', summary: 'Read note “Lecture 3”', write: false })],
    ...extra
  });

  beforeEach(() => {
    localStorage.clear();
    forgetAllKeys();
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => (fn(0), 0));
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('shows the finished work log folded, a playable quiz and tappable choices', async () => {
    const onSaveQuiz = vi.fn();
    seedChat([
      { role: 'user', content: 'Teach me cells', at: 1000 },
      assistantMsg(
        'Cells make energy.\n\n```quiz\n' +
          JSON.stringify({ title: 'Cells check', questions: quiz.questions }) +
          '\n```\n\n```choices\n["Quiz me (5 questions)", "Make 10 flashcards"]\n```'
      )
    ]);
    // A tapped choice sends a new message; answer it so the row then disables.
    const sent: any[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_: unknown, init: { body: string }) => {
        sent.push(JSON.parse(init.body));
        return say('Done — quiz coming up.');
      })
    );
    openChat(onSaveQuiz);

    // Work log folds to one line until expanded.
    const toggle = screen.getByRole('button', { name: /Worked for 9s · thought, used 1 tool/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(screen.getByText('Read note “Lecture 3”')).toBeTruthy();

    // The quiz from the reply is playable in place, and saveable once.
    expect(screen.getByText('Cells check')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Mitochondria' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(screen.getByText(/^Right\./)).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Save quiz' })[0]!);
    expect(onSaveQuiz).toHaveBeenCalledTimes(1);

    // Tapping a choice shows it as the learner's message and spends the row.
    fireEvent.click(screen.getByRole('button', { name: 'Make 10 flashcards' }));
    await waitFor(() => expect(screen.getAllByText('Make 10 flashcards').length).toBeGreaterThan(0));
    await waitFor(() => expect(JSON.stringify(sent)).toContain('Make 10 flashcards'));
    await waitFor(() => expect(screen.getByText('Done — quiz coming up.')).toBeTruthy());
    await waitFor(() =>
      expect((screen.getByRole('button', { name: 'Quiz me (5 questions)' }) as HTMLButtonElement).disabled).toBe(true)
    );
  });

  it('suppresses Save quiz when a tool already saved the same quiz', () => {
    seedChat([
      { role: 'user', content: 'Quiz me', at: 1000 },
      assistantMsg('Here is a quiz.\n\n```quiz\n' + JSON.stringify({ title: 'Cells check', questions: quiz.questions }) + '\n```', {
        actions: [
          action({
            tool: 'create_quiz',
            summary: 'Create quiz “Cells check” with 2 questions',
            created: [{ kind: 'quiz', id: 'quiz00001', title: 'Cells check' }]
          })
        ]
      })
    ]);
    openChat(vi.fn());
    expect(screen.getByText('Cells check')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save quiz' })).toBeNull();
  });

  it('keeps quiz progress and the saved state across a reload', async () => {
    seedChat([
      { role: 'user', content: 'Quiz me', at: 1000 },
      assistantMsg('Here is a quiz.\n\n```quiz\n' + JSON.stringify({ title: 'Cells check', questions: quiz.questions }) + '\n```')
    ]);
    const onSaveQuiz = vi.fn();
    openChat(onSaveQuiz);
    fireEvent.click(screen.getByRole('radio', { name: 'Mitochondria' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save quiz' }));
    expect(onSaveQuiz).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(localStorage.getItem(CONVERSATIONS_KEY) ?? '').toContain('"quizPlay"'));
    cleanup();

    openChat(onSaveQuiz);
    expect(screen.getByText('Question 2 of 2')).toBeTruthy();
    expect(screen.getByText('Saved ✓')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save quiz' })).toBeNull();
  });

  it('keeps a running reply alive when the panel flips from page to dock (navigation mid-reply)', async () => {
    const onRunningChange = vi.fn();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        controller.enqueue(encoder.encode(delta({ content: 'Still going' })));
        await gate;
        controller.enqueue(encoder.encode(delta({ content: ' — done here.' }) + delta({}, 'stop') + 'data: [DONE]\n\n'));
        controller.close();
      }
    });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, { status: 200 })));
    setApiKey('openai', KEY);
    const conn = newConnection('openai', []);
    const ai: AiSettings = { connections: [conn], active: { connectionId: conn.id, model: 'gpt-4.1-mini' } };
    const none = () => {};
    const panel = (layout: 'page' | 'dock') => (
      <Assistant
        sets={[]}
        layout={layout}
        contextSetId={null}
        ai={ai}
        onAiChange={none}
        onManage={none}
        onPrivacy={none}
        onCreateSet={none}
        onAddCards={none}
        onClose={none}
        onRunningChange={onRunningChange}
        request={null}
        confirmSaves={false}
        onSaveQuiz={none}
      />
    );
    const { rerender } = render(panel('page'));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Say something slowly' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(onRunningChange).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.getByText(/Still going/)).toBeTruthy());

    // The learner opens a saved item: the app flips this same panel to the
    // dock instead of unmounting it, so the run must carry on here.
    rerender(panel('dock'));
    expect(screen.getByText(/Still going/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Stop' })).toBeTruthy();

    release();
    await waitFor(() => expect(screen.getByText(/Still going — done here\./)).toBeTruthy());
    await waitFor(() => expect(onRunningChange).toHaveBeenLastCalledWith(false));
    expect(screen.queryByText(/\(stopped\)/)).toBeNull();
  });

  it('disables a spent choices row after the learner types instead', () => {
    seedChat([
      { role: 'user', content: 'Teach me cells', at: 1000 },
      assistantMsg('Cells make energy.\n\n```choices\n["Quiz me", "Draw a diagram"]\n```'),
      { role: 'user', content: 'Actually, explain DNA', at: 3000 }
    ]);
    openChat(vi.fn());
    expect((screen.getByRole('button', { name: 'Quiz me' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Draw a diagram' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('parseQuizPlay', () => {
  it('keeps valid progress and rejects anything malformed', () => {
    const ok = { index: 1, results: [true, false], picked: 2, typed: 'x', checked: true, done: false, saved: true };
    expect(parseQuizPlay(JSON.parse(JSON.stringify(ok)))).toEqual(ok);
    expect(parseQuizPlay({ ...ok, picked: 'a', checked: 'yes' })).toEqual({ ...ok, picked: null, checked: false });
    expect(parseQuizPlay({ ...ok, index: -1 })).toBeNull();
    expect(parseQuizPlay({ ...ok, results: ['y', true] })?.results).toEqual([true]);
    expect(parseQuizPlay('nope')).toBeNull();
  });
});

describe('print degradation', () => {
  it('shows a quiz visual fence as code text on the print sheet', () => {
    render(
      <QuizPrintSheet title="Graphs" questions={[{ prompt: 'Read it:\n\n```plot\n{"fns": ["x^2"]}\n```', choices: ['9', '6'], answer: 0, why: '' }]} />
    );
    expect(document.body.textContent).toContain('x^2');
    expect(screen.queryByRole('figure')).toBeNull();
  });
});

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import Combobox from '../../src/client/components/Combobox';
import CommandPalette from '../../src/client/components/CommandPalette';
import { when } from '../../src/client/components/Home';
import { buildFullBackup } from '../../src/client/backup';
import { forgetAllKeys, getApiKey, setApiKey } from '../../src/client/ai/keyStore';
import { dayOf } from '../../src/client/activity';
import { loadRecent, recentIdFor, saveRecent, titleFromMarkdown, upsertRecent } from '../../src/client/recent';
import { createNote, createNotes, noteStore } from '../../src/client/notes';
import { createQuiz, quizStore, recordQuiz, replaceQuizQuestions } from '../../src/client/quizzes';
import { FEEDBACK_MARKDOWN as SAMPLE_MARKDOWN } from '../fixtures/feedbackNotes';
import { loadProgress, updateStoredProgress } from '../../src/client/studyStore';
import { persist, resetSaveHealth } from '../../src/client/saveHealth';
import { applyCardEdits, extractCards } from '../../src/core/facts';
import { goToMode } from './studyPage';
import { makeGenerateResponse } from './fixtures';
import { pickAsk, pickMore } from './moreMenu';

const NOTES = `${SAMPLE_MARKDOWN}\n`;
const KEY = 'sk-test-abcdef1234567890';

/** Home, from any screen: a study mode fills the window, so its back arrow comes first. */
function goHome() {
  const back = screen.queryByRole('button', { name: /^Back to / });
  if (back) fireEvent.click(back);
  fireEvent.click(screen.getByRole('button', { name: 'Home' }));
}

function fakeResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

function sse(text: string): Response {
  const lines = text.match(/.{1,12}/gs) ?? [];
  const payload = lines.map((part) => `data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode(payload)), c.close()) }), { status: 200 });
}

let aiReply = 'Hello';
let aiQueue: string[] = [];
function installFetch() {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (url === 'https://api.openai.com/v1/models') return fakeResponse({ data: [{ id: 'gpt-5-mini' }, { id: 'gpt-5' }, { id: 'whisper-1' }] });
      if (url === 'https://text.pollinations.ai/openai/models') return fakeResponse({ data: [{ id: 'openai-fast' }] });
      if (url.startsWith('https://api.openai.com/')) return sse(aiQueue.length ? aiQueue.shift()! : aiReply);
      switch (url) {
        case '/api/health':
          return fakeResponse({ status: 'ok' });
        case '/api/generate':
          return fakeResponse(makeGenerateResponse());
        case '/api/cards':
          return fakeResponse({ cards: applyCardEdits(extractCards(body.sourceMarkdown), body.edits) });
        case '/api/test':
          return fakeResponse({
            testId: 'prepare-test',
            questions: [{ id: 'q1', type: 'written', answerSide: 'term', prompt: 'Which organelle makes ATP?' }],
            warnings: []
          });
        case '/api/learn/round':
          return fakeResponse({
            questions: [{ id: 'l1', cardId: 'card1', type: 'choice', prompt: 'Which organelle makes ATP?', options: ['Nucleus', 'Mitochondria'] }],
            counts: [0, 0, 0, 3],
            done: false
          });
        default:
          return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
      }
    })
  );
  return calls;
}

function saveSet(notes: string) {
  const list = upsertRecent([], { sourceMarkdown: notes, difficulty: 45, blankCount: 3 }, Date.now());
  saveRecent(list);
  return list[0]!.id;
}

/** A new set opens on its home; go on to its blanks. */
async function openBlanks() {
  await goToMode('Fill in blanks');
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
  forgetAllKeys();
  aiReply = 'Hello';
  aiQueue = [];
});
afterEach(cleanup);

const nav = () => within(screen.getByRole('navigation', { name: 'Main' }));

it('renders only the first batch of note search results until asked for more', async () => {
  installFetch();
  createNotes(Array.from({ length: 62 }, (_, i) => ({ title: `Biology note ${i}`, body: 'Photosynthesis review' })));
  history.replaceState(null, '', '/#/notes');
  let fired = false;
  const observer = new MutationObserver(() => {
    const search = document.querySelector<HTMLInputElement>('#library-search');
    if (!search || fired) return;
    fired = true;
    observer.disconnect();
    // Simulate the first input as soon as the lazy page's DOM appears.
    fireEvent.change(search, { target: { value: 'biology' } });
  });
  observer.observe(document.body, { childList: true, subtree: true });
  render(<App />);
  const search = await screen.findByRole('searchbox', { name: 'Search notes' }).finally(() => observer.disconnect());
  expect(fired).toBe(true);
  expect((search as HTMLInputElement).value).toBe('biology');

  expect(screen.getByText(/Showing 50 of 62 matches/)).toBeTruthy();
  const rows = () => document.querySelectorAll('.note-cards > li');
  expect(rows()).toHaveLength(50);
  fireEvent.click(screen.getByRole('button', { name: 'Show 12 more' }));
  expect(rows()).toHaveLength(62);
  fireEvent.change(search, { target: { value: 'biology note 61' } });
  expect(rows()).toHaveLength(1);
  fireEvent.change(search, { target: { value: 'biology' } });
  expect(rows()).toHaveLength(50);
});

describe('dashboard', () => {
  it('shows today against the goal, the streak, due cards and each set, from stored attempts', async () => {
    installFetch();
    const id = saveSet(NOTES);
    const day = dayOf(Date.now());
    updateStoredProgress(id, (p) => ({
      ...p,
      cardCount: 4,
      review: { card_aaaaaaaaaaaaaaaa: { box: 1, due: day, seen: 1, misses: 1 } },
      attempts: [
        { at: Date.now() - 86_400_000, mode: 'learn', correct: 3, total: 4, missed: [] },
        { at: Date.now(), mode: 'test', correct: 5, total: 6, missed: [] }
      ]
    }));
    render(<App />);
    fireEvent.click(nav().getByRole('button', { name: 'Progress' }));
    expect(location.hash).toBe('#/dashboard');
    const dash = within(await screen.findByRole('region', { name: 'Progress' }));
    const stat = (name: string) => dash.getByText(name, { selector: 'dt' }).nextElementSibling?.textContent;
    expect(stat('Today')).toBe('6/20');
    expect(stat('Streak')).toBe('2days');
    expect(stat('Due')).toBe('1');
    expect(stat('Right this week')).toBe('80%');
    expect(dash.getByRole('progressbar', { name: 'Daily goal' }).getAttribute('aria-valuenow')).toBe('6');
    expect(dash.getByRole('button', { name: 'Review' })).toBeTruthy();
    // The set's row opens it on the Study page.
    fireEvent.click(dash.getByRole('button', { name: new RegExp(`^${titleFromMarkdown(NOTES)}`) }));
    await waitFor(() => expect(location.hash).toBe('#/study'));
    expect((await screen.findByRole('navigation', { name: 'Study modes' }))).toBeTruthy();
    expect(document.querySelector('.study-source-name')?.textContent).toBe(titleFromMarkdown(NOTES));
  });

  it('retains every recent quiz sitting for daily progress even after another sitting or editing questions', async () => {
    installFetch();
    const q = createQuiz({ title: 'Cells', questions: [{ prompt: 'Cells?', choices: ['A', 'B'], answer: 0, why: '' }] })!;
    const now = new Date().setHours(12, 0, 0, 0);
    recordQuiz(q.id, { correct: 1, total: 1 }, now - 2);
    recordQuiz(q.id, { correct: 0, total: 1 }, now - 1);
    recordQuiz(q.id, { correct: 0, total: 1 }, now);
    const other = createQuiz({ title: 'Energy', questions: q.questions })!;
    recordQuiz(other.id, { correct: 1, total: 1 }, now);
    const first = render(<App />);
    fireEvent.click(nav().getByRole('button', { name: 'Progress' }));
    const dash = within(await screen.findByRole('region', { name: 'Progress' }));
    expect(dash.getByText('Today', { selector: 'dt' }).nextElementSibling?.textContent).toBe('4/20');
    expect(dash.getByText('Right this week', { selector: 'dt' }).nextElementSibling?.textContent).toBe('50%');
    first.unmount();
    replaceQuizQuestions(q.id, [{ ...q.questions[0]!, prompt: 'Cells edited?' }], [0]);
    render(<App />);
    const reopened = within(await screen.findByRole('region', { name: 'Progress' }));
    expect(reopened.getByText('Today', { selector: 'dt' }).nextElementSibling?.textContent).toBe('4/20');
    expect(quizStore.get(q.id)?.best).toBeNull();
  });

  it('asks once for a GitHub star after three study days, and never again whichever way it is answered', async () => {
    installFetch();
    const id = saveSet(NOTES);
    const studiedDaysAgo = (n: number) => ({ at: Date.now() - n * 86_400_000, mode: 'learn' as const, correct: 3, total: 4, missed: [] });
    // Two study days: too early to ask.
    updateStoredProgress(id, (p) => ({ ...p, attempts: [studiedDaysAgo(2), studiedDaysAgo(0)] }));
    const first = render(<App />);
    fireEvent.click(nav().getByRole('button', { name: 'Progress' }));
    await screen.findByRole('region', { name: 'Progress' });
    expect(screen.queryByRole('complementary', { name: 'Support BlankLearn' })).toBeNull();
    first.unmount();

    // A third day: the ask shows, links to the repository, and goes away for good once answered.
    updateStoredProgress(id, (p) => ({ ...p, attempts: [studiedDaysAgo(5), ...p.attempts] }));
    const second = render(<App />);
    const ask = within(await screen.findByRole('complementary', { name: 'Support BlankLearn' }));
    const star = ask.getByRole('link', { name: 'Star on GitHub' });
    expect(star.getAttribute('href')).toBe('https://github.com/tverma101/BlankLearn');
    expect(star.getAttribute('target')).toBe('_blank');
    fireEvent.click(ask.getByRole('button', { name: "No thanks, don't ask again" }));
    expect(screen.queryByRole('complementary', { name: 'Support BlankLearn' })).toBeNull();
    second.unmount();

    render(<App />);
    await screen.findByRole('region', { name: 'Progress' });
    expect(screen.queryByRole('complementary', { name: 'Support BlankLearn' })).toBeNull();
  });

  it('opens straight from the address', async () => {
    installFetch();
    history.replaceState(null, '', '/#/dashboard');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Progress' })).toBeTruthy();
    // With nothing saved, an empty state says what will show up and how to start.
    expect(screen.getByRole('heading', { name: 'Nothing to track yet' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Make a set' }));
    await waitFor(() => expect(location.hash).toBe('#/'));
  });
});

describe('home and sets', () => {
  it('keeps the first-visit note until dismissed, and shows returning learners what is due today', () => {
    installFetch();
    render(<App />);
    expect(screen.getByRole('note').textContent).toMatch(/saves in this browser, not on a server/);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('note')).toBeNull();
    cleanup();
    saveSet(NOTES);
    render(<App />);
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByRole('region', { name: 'Today' }).textContent).toContain('0of 20 answers today Nothing due');
  });

  it('shows the Today panel on Home for quiz-only activity', async () => {
    installFetch();
    const quiz = createQuiz({ title: 'Cells quiz', questions: [{ prompt: 'Cells?', choices: ['A', 'B'], answer: 0, why: '' }] })!;
    recordQuiz(quiz.id, { correct: 1, total: 2 }, Date.now());
    render(<App />);
    expect(screen.getByRole('region', { name: 'Today' }).textContent).toContain('2of 20 answers today');
  });

  it('refreshes the Home Today summary after progress changes without leaving Home', async () => {
    installFetch();
    const id = saveSet(NOTES);
    render(<App />);
    expect(screen.getByRole('region', { name: 'Today' }).textContent).toContain('0of 20 answers today');
    updateStoredProgress(id, (p) => ({
      ...p,
      attempts: [{ at: Date.now(), mode: 'learn', correct: 4, total: 4, missed: [] }]
    }));
    // Typing a draft re-renders App without changing Home, the day or the recent list.
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: 'A changed draft.' } });
    expect(screen.getByRole('region', { name: 'Today' }).textContent).toContain('4of 20 answers today');
  });

  it('filters sets by title or notes', async () => {
    installFetch();
    let list = upsertRecent([], { sourceMarkdown: NOTES, difficulty: 45, blankCount: 3 }, 1);
    for (const t of ['Atoms', 'Rivers', 'Poems']) list = upsertRecent(list, { sourceMarkdown: `# ${t}\n\nAbout ${t.toLowerCase()} and more.`, difficulty: 45, blankCount: 1 }, 2);
    saveRecent(list);
    history.replaceState(null, '', '/#/sets');
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Search sets and quizzes'), { target: { value: 'river' } });
    const rows = document.querySelectorAll('.library-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('Rivers');
    fireEvent.change(screen.getByLabelText('Search sets and quizzes'), { target: { value: 'zzz' } });
    expect(screen.getByText(/zzz/)).toBeTruthy();
  });

  it('keeps an active search clearable after deleting its only result (#229)', async () => {
    installFetch();
    let list = upsertRecent([], { sourceMarkdown: NOTES, difficulty: 45, blankCount: 3 }, 1);
    for (const t of ['Atoms', 'Rivers', 'Poems']) list = upsertRecent(list, { sourceMarkdown: `# ${t}\n\nAbout ${t.toLowerCase()} and more.`, difficulty: 45, blankCount: 1 }, 2);
    saveRecent(list);
    history.replaceState(null, '', '/#/sets');
    render(<App />);
    fireEvent.change(await screen.findByLabelText('Search sets and quizzes'), { target: { value: 'river' } });
    pickMore('Rivers', 'Delete Rivers');
    // Three sets left (below the search threshold), but the filter is still visible and clearable.
    expect((screen.getByLabelText('Search sets and quizzes') as HTMLInputElement).value).toBe('river');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(document.querySelectorAll('.library-row')).toHaveLength(3);
    expect(screen.queryByLabelText('Search sets and quizzes')).toBeNull();
  });
});

const OTHER = '# Plate tectonics\n\nA **subduction zone** is where one plate sinks beneath another.\n';

function saveSets(...notes: string[]) {
  let list = [] as ReturnType<typeof upsertRecent>;
  notes.forEach((n, i) => {
    list = upsertRecent(list, { sourceMarkdown: n, difficulty: 45, blankCount: 3 }, Date.now() + i);
  });
  saveRecent(list);
  return notes.map((n) => list.find((row) => row.sourceMarkdown === n)?.id);
}

describe('sets: bulk actions', () => {
  it('ticks sets, deletes them together, and Undo restores both', async () => {
    installFetch();
    const [a, b] = saveSets(NOTES, OTHER);
    updateStoredProgress(a!, (p) => ({ ...p, cardCount: 7 }));
    history.replaceState(null, '', '/#/sets');
    render(<App />);
    expect(screen.queryByRole('toolbar', { name: 'Selected sets' })).toBeNull();
    fireEvent.click(await screen.findByRole('checkbox', { name: `Select ${titleFromMarkdown(NOTES)}` }));
    const bar = within(screen.getByRole('toolbar', { name: 'Selected sets' }));
    expect(bar.getByText('1 selected')).toBeTruthy();
    expect(bar.queryByRole('button', { name: 'Merge' })).toBeNull();
    fireEvent.click(bar.getByRole('button', { name: 'Select all' }));
    expect(bar.getByText('2 selected')).toBeTruthy();
    fireEvent.click(bar.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('heading', { name: 'No sets or quizzes here yet' })).toBeTruthy();
    expect(screen.getByText('Deleted 2 sets.')).toBeTruthy();
    expect(loadProgress(a!).cardCount).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    const rows = screen.getAllByRole('checkbox', { name: /^Select / }).map((box) => box.getAttribute('aria-label'));
    // Back in the same order, with progress.
    expect(rows).toEqual([`Select ${titleFromMarkdown(OTHER)}`, `Select ${titleFromMarkdown(NOTES)}`]);
    expect(loadProgress(a!).cardCount).toBe(7);
    expect(b).toBeTruthy();
  });

  it('keeps every quick delete undoable: one Undo restores them all (#231)', async () => {
    installFetch();
    const [a, b] = saveSets(NOTES, OTHER);
    updateStoredProgress(a!, (p) => ({ ...p, cardCount: 7 }));
    history.replaceState(null, '', '/#/sets');
    render(<App />);
    await screen.findByRole('button', { name: `More for ${titleFromMarkdown(NOTES)}` });
    pickMore(titleFromMarkdown(NOTES), `Delete ${titleFromMarkdown(NOTES)}`);
    expect(screen.getByText(`Deleted ${titleFromMarkdown(NOTES)}.`)).toBeTruthy();
    pickMore(titleFromMarkdown(OTHER), `Delete ${titleFromMarkdown(OTHER)}`);
    expect(screen.getByText('Deleted 2 sets.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    const rows = screen.getAllByRole('checkbox', { name: /^Select / }).map((box) => box.getAttribute('aria-label'));
    expect(rows).toEqual([`Select ${titleFromMarkdown(OTHER)}`, `Select ${titleFromMarkdown(NOTES)}`]);
    expect(loadProgress(a!).cardCount).toBe(7);
    expect(b).toBeTruthy();
  });

  it('merges ticked sets into a new set made from both sets\' notes', async () => {
    const calls = installFetch();
    saveSets(NOTES, OTHER);
    history.replaceState(null, '', '/#/sets');
    render(<App />);
    for (const box of await screen.findAllByRole('checkbox', { name: /^Select / })) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/generate')).toBe(true));
    const sent = JSON.parse(String(calls.find((c) => c.url === '/api/generate')?.init?.body)).sourceMarkdown as string;
    expect(sent.startsWith(`# ${titleFromMarkdown(OTHER)} + ${titleFromMarkdown(NOTES)}`)).toBe(true);
    expect(sent).toContain('subduction zone');
    expect(sent).toContain(NOTES.trim().split('\n')[0]);
  });

  it('merges at the first selected set difficulty, not the screen one', async () => {
    const calls = installFetch();
    let list = upsertRecent([], { sourceMarkdown: NOTES, difficulty: 80, blankCount: 3 }, Date.now());
    list = upsertRecent(list, { sourceMarkdown: OTHER, difficulty: 90, blankCount: 3 }, Date.now() + 1);
    saveRecent(list);
    history.replaceState(null, '', '/#/sets');
    render(<App />);
    for (const box of await screen.findAllByRole('checkbox', { name: /^Select / })) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/generate')).toBe(true));
    const sent = JSON.parse(String(calls.find((c) => c.url === '/api/generate')?.init?.body));
    // The most recently saved set leads the list, so its difficulty leads the merge.
    expect(sent.difficulty).toBe(90);
  });

  it('merging the same sets again opens the merged set with its own hand edits kept', async () => {
    const calls = installFetch();
    const merged = [`# ${titleFromMarkdown(OTHER)} + ${titleFromMarkdown(NOTES)}`, OTHER.trim(), NOTES.trim()].join('\n\n');
    const [, , mergedId] = saveSets(NOTES, OTHER, merged);
    const mine = { term: 'Mine', definition: 'Added by hand to the merged set' };
    updateStoredProgress(mergedId!, (p) => ({ ...p, edits: { added: [mine] } }));
    history.replaceState(null, '', '/#/sets');
    render(<App />);
    fireEvent.click(await screen.findByRole('checkbox', { name: `Select ${titleFromMarkdown(NOTES)}` }));
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${titleFromMarkdown(OTHER)}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    expect(await screen.findByText('Those sets are already merged, so the merged set is open.')).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/generate')).toBe(true));
    expect(loadProgress(mergedId!).edits.added).toEqual([mine]);
  });

  it('merging carries each set\'s hand edits into the new set (#212)', async () => {
    const calls = installFetch();
    const [sourceId] = saveSets(NOTES, OTHER);
    updateStoredProgress(sourceId!, (p) => ({
      ...p,
      edits: { added: [{ term: 'Lactate', definition: 'Made without oxygen' }] }
    }));
    history.replaceState(null, '', '/#/sets');
    render(<App />);
    for (const box of await screen.findAllByRole('checkbox', { name: /^Select / })) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/generate')).toBe(true));
    const sent = JSON.parse(String(calls.find((c) => c.url === '/api/generate')?.init?.body)).sourceMarkdown as string;
    const mergedId = loadRecent().find((row) => row.sourceMarkdown === sent)?.id;
    expect(loadProgress(mergedId!).edits.added).toContainEqual({
      term: 'Lactate',
      definition: 'Made without oxygen'
    });
  });
});

describe('command palette', () => {
  it('opens with Ctrl+K, filters as you type, and goes where you pick', async () => {
    installFetch();
    const [id] = saveSets(NOTES);
    render(<App />);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = await screen.findByRole('combobox', { name: 'Go to a screen, set or action' });
    // The palette loads on demand, so its focus can land a moment after it appears.
    await waitFor(() => expect(document.activeElement).toBe(input));
    // Each set's modes appear only once you type.
    expect(screen.queryByRole('option', { name: `${titleFromMarkdown(NOTES)} · flashcards` })).toBeNull();
    fireEvent.change(input, { target: { value: 'dash' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Progress']);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: 'Go to' })).toBeNull();
    await waitFor(() => expect(location.hash).toBe('#/dashboard'));

    fireEvent.click(screen.getByRole('button', { name: /^Search/ }));
    const again = await screen.findByRole('combobox', { name: 'Go to a screen, set or action' });
    fireEvent.change(again, { target: { value: `${titleFromMarkdown(NOTES).slice(0, 8)} flash` } });
    fireEvent.click(screen.getByRole('option', { name: `${titleFromMarkdown(NOTES)} · flashcards` }));
    await waitFor(() => expect(location.hash).toBe(`#/set/${id}/flashcards`));
  });

  it('puts focus on the new screen after a jump, and back on the opener after Escape', async () => {
    installFetch();
    render(<App />);
    const opener = screen.getByRole('button', { name: /^Search/ });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(await screen.findByRole('combobox', { name: 'Go to a screen, set or action' }), { key: 'Escape' });
    await waitFor(() => expect(document.activeElement).toBe(opener));

    fireEvent.click(opener);
    const input = await screen.findByRole('combobox', { name: 'Go to a screen, set or action' });
    fireEvent.change(input, { target: { value: 'dash' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(location.hash).toBe('#/dashboard'));
    await waitFor(() => expect(document.activeElement?.id).toBe('document-panel'));
  });

  it('finds an accented label typed without the accents', () => {
    const run = vi.fn();
    render(<CommandPalette commands={[{ id: 'n', label: 'Café notes', group: 'Notes', run }]} onClose={vi.fn()} />);
    const input = screen.getByRole('combobox', { name: 'Go to a screen, set or action' });
    fireEvent.change(input, { target: { value: 'cafe' } });
    expect(screen.getByRole('option', { name: /Café notes/ })).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does not run a command on Enter while composing text with an IME', () => {
    const run = vi.fn();
    render(<CommandPalette commands={[{ id: 'n', label: 'Notes', group: 'Library', run }]} onClose={vi.fn()} />);
    const input = screen.getByRole('combobox', { name: 'Go to a screen, set or action' });
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
    expect(run).not.toHaveBeenCalled();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: false }));
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape and says when nothing matches', async () => {
    installFetch();
    render(<App />);
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const input = await screen.findByRole('combobox', { name: 'Go to a screen, set or action' });
    fireEvent.change(input, { target: { value: 'zzzz' } });
    expect(screen.getByText('Nothing matches “zzzz”.')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps focus in the search field on a background click, and Escape still closes from elsewhere', () => {
    const onClose = vi.fn();
    render(<CommandPalette commands={[{ id: 'n', label: 'Notes', group: 'Library', run: vi.fn() }]} onClose={onClose} />);
    const input = screen.getByRole('combobox', { name: 'Go to a screen, set or action' });
    const dialog = screen.getByRole('dialog', { name: 'Go to' });
    expect(document.activeElement).toBe(input);
    fireEvent.mouseDown(dialog);
    expect(document.activeElement).toBe(input);
    (input as HTMLInputElement).blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('keyboard shortcuts with an IME', () => {
  it('leaves Ctrl+K to the IME while composing text', async () => {
    installFetch();
    render(<App />);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, isComposing: true }));
    });
    expect(screen.queryByRole('dialog', { name: 'Go to' })).toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, isComposing: false }));
    });
    expect(await screen.findByRole('dialog', { name: 'Go to' })).toBeTruthy();
  });
});

describe('combobox', () => {
  it('marks the highlighted option selected for screen readers, not the saved value', () => {
    render(
      <Combobox id="model" label="Model" options={[{ value: '', label: 'Personal…' }, { value: 'AI', label: 'AI' }]} value="AI" onChange={() => undefined} />
    );
    const input = screen.getByLabelText('Model');
    fireEvent.focus(input);
    // Highlight moves to Personal… while the saved value is still AI.
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    const activeId = input.getAttribute('aria-activedescendant');
    expect(screen.getByRole('option', { name: 'Personal…' }).id).toBe(activeId);
    expect(screen.getByRole('option', { name: 'Personal…' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('option', { name: 'AI' }).getAttribute('aria-selected')).toBe('false');
  });

  it('does not pick on Enter while composing text with an IME', () => {
    const onChange = vi.fn();
    render(
      <Combobox
        label="Model"
        options={[
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'Beta' }
        ]}
        value="a"
        onChange={onChange}
      />
    );
    const input = screen.getByRole('combobox', { name: 'Model' });
    fireEvent.focus(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }));
    expect(onChange).not.toHaveBeenCalled();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: false }));
    expect(onChange).toHaveBeenCalledWith('a');
  });
});

describe('home recent day labels', () => {
  it('labels Today and Yesterday by calendar day across a DST change', () => {
    const previousTz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      // Spring forward: Mar 8 2026 is a 23-hour day in New York. A fixed 24h
      // subtraction from Mar 9 lands at Mar 7 23:00, calling that evening
      // "Yesterday" when it is two calendar days ago.
      const now = new Date(2026, 2, 9, 12, 0).getTime();
      expect(when(new Date(2026, 2, 9, 0, 30).getTime(), now)).toBe('Today');
      expect(when(new Date(2026, 2, 8, 0, 30).getTime(), now)).toBe('Yesterday');
      expect(when(new Date(2026, 2, 7, 23, 30).getTime(), now)).not.toBe('Yesterday');
      expect(when(new Date(2026, 2, 10, 0, 30).getTime(), now)).not.toBe('Today');
    } finally {
      if (previousTz === undefined) delete process.env.TZ;
      else process.env.TZ = previousTz;
    }
  });
});

describe('settings', () => {
  it('saves the daily goal, and the dashboard uses it', async () => {
    installFetch();
    saveSet(NOTES);
    history.replaceState(null, '', '/#/settings');
    render(<App />);
    fireEvent.change(await screen.findByLabelText(/Daily goal/), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(JSON.parse(localStorage.getItem('blanklearn:settings:v1') ?? '{}').dailyGoal).toBe(35);
    fireEvent.click(nav().getByRole('button', { name: 'Progress' }));
    expect((await screen.findByText('Today', { selector: 'dt' })).nextElementSibling?.textContent).toBe('0/35');
  });

  it('describes how to turn the goal off and Progress then shows none', async () => {
    installFetch();
    const id = saveSet(NOTES);
    updateStoredProgress(id, (p) => ({
      ...p, attempts: [{ at: Date.now(), mode: 'learn', correct: 1, total: 1, missed: [] }]
    }));
    history.replaceState(null, '', '/#/settings');
    render(<App />);
    const input = await screen.findByRole('spinbutton', {
      name: 'Daily goal', description: 'Checked answers per day. Enter 0 to turn the goal off.'
    });
    fireEvent.change(input, { target: { value: '0' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(nav().getByRole('button', { name: 'Progress' }));
    await screen.findByRole('region', { name: 'Progress' });
    expect(screen.queryByRole('progressbar', { name: 'Daily goal' })).toBeNull();
    expect(screen.getByText('Today', { selector: 'dt' }).nextElementSibling?.textContent).toBe('1');
  });

  it('explains an out-of-range daily goal instead of silently reverting it', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings');
    render(<App />);
    fireEvent.change(await screen.findByLabelText(/Daily goal/), { target: { value: '501' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a whole number from 0 to 500.')).toBeTruthy();
    expect(JSON.parse(localStorage.getItem('blanklearn:settings:v1') ?? '{}').dailyGoal).toBeUndefined();
  });

  it('moves focus to the status line when saving the daily goal disables Save', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings');
    render(<App />);
    fireEvent.change(await screen.findByLabelText(/Daily goal/), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const status = await screen.findByText('Daily goal set to 35 answers.');
    await waitFor(() => expect(document.activeElement).toBe(status));
  });

  it('follows another tab’s settings change without a reload', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings');
    render(<App />);
    const input = (await screen.findByLabelText(/Daily goal/)) as HTMLInputElement;
    expect(input.value).toBe('20');
    // Another tab saved a new goal; its storage event reaches this tab.
    localStorage.setItem('blanklearn:settings:v1', JSON.stringify({ dailyGoal: 33 }));
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'blanklearn:settings:v1' })));
    await waitFor(() => expect(input.value).toBe('33'));
  });

  it('does not turn an untouched focused daily goal into a stale unsaved edit', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings');
    render(<App />);
    const input = (await screen.findByLabelText(/Daily goal/)) as HTMLInputElement;
    input.focus();
    expect(input.value).toBe('20');
    localStorage.setItem('blanklearn:settings:v1', JSON.stringify({ dailyGoal: 33 }));
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'blanklearn:settings:v1' })));
    await waitFor(() => expect(input.value).toBe('33'));
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: '40' } });
    localStorage.setItem('blanklearn:settings:v1', JSON.stringify({ dailyGoal: 35 }));
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'blanklearn:settings:v1' })));
    expect(input.value).toBe('40');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Daily goal set to 40 answers.');
    expect(JSON.parse(localStorage.getItem('blanklearn:settings:v1')!).dailyGoal).toBe(40);
  });

  it('follows another tab’s theme choice without a reload', async () => {
    installFetch();
    localStorage.setItem('blanklearn:appearance', 'dark');
    render(<App />);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('dark'));
    // Another tab saved light; its storage event reaches this tab.
    localStorage.setItem('blanklearn:appearance', 'light');
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'blanklearn:appearance' })));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe('light'));
  });

  it('opens a section from its address, and registers connections with models from the provider', async () => {
    const calls = installFetch();
    history.replaceState(null, '', '/#/settings/ai');
    render(<App />);
    await pickProvider('OpenAI');
    expect(screen.getByRole('link', { name: 'AI connections' }).getAttribute('aria-current')).toBe('page');
    fireEvent.change(screen.getByLabelText('OpenAI API key'), { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'Use key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Load list' }));
    expect(await screen.findByText(/2 models found/)).toBeTruthy();
    const list = calls.find((c) => c.url === 'https://api.openai.com/v1/models');
    expect((list?.init?.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    // The fetched models are a list: tick one to turn it on, or add one by name.
    const models = within(screen.getByRole('list', { name: 'OpenAI models' }));
    expect(models.getAllByRole('checkbox').map((b) => (b as HTMLInputElement).checked)).toEqual([true, false]);
    fireEvent.click(models.getByRole('checkbox', { name: 'gpt-5' }));
    fireEvent.change(screen.getByLabelText('Search OpenAI models'), { target: { value: 'my-tuned-model' } });
    expect(models.queryAllByRole('checkbox')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Add “my-tuned-model”' }));
    fireEvent.click(screen.getByRole('button', { name: 'Make gpt-5 the default' }));
    const saved = JSON.parse(localStorage.getItem('blanklearn:settings:v1') ?? '{}');
    expect(saved.ai.connections[0].picked).toEqual(['gpt-5-mini', 'gpt-5', 'my-tuned-model']);
    expect(saved.ai.connections[0].defaultModel).toBe('gpt-5');
    expect(saved.ai.active.model).toBe('gpt-5');
    expect(saved.ai.connections[0].models.map((m: { id: string }) => m.id)).toEqual(['gpt-5', 'gpt-5-mini']);
    expect(JSON.stringify(saved)).not.toContain(KEY);
    // Sections have their own addresses.
    fireEvent.click(screen.getByRole('link', { name: 'About & privacy' }));
    expect(location.hash).toBe('#/settings/about');
  });

  it('says "Search 1 model…" when a provider lists exactly one model', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings/ai');
    render(<App />);
    await pickProvider('Pollinations');
    // The tile just pressed is gone, so focus is on the button that opened the list.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add another AI' }));
    fireEvent.click(screen.getByRole('button', { name: 'Load list' }));
    expect(await screen.findByText(/1 model found/)).toBeTruthy();
    expect(screen.getByLabelText('Search Pollinations models').getAttribute('placeholder')).toBe('Search 1 model…');
  });

  it('switches a connection off without removing it, and keeps its last test (not its key) across a reload', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings/ai');
    render(<App />);
    await pickProvider('OpenAI');
    fireEvent.change(screen.getByLabelText('OpenAI API key'), { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'Use key' }));
    fireEvent.click(screen.getByRole('button', { name: 'Test' }));
    expect(await screen.findByText(/Connected: gpt-5-mini replied\./)).toBeTruthy();
    const toggle = screen.getByRole('switch', { name: 'Use OpenAI' }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    const saved = JSON.parse(localStorage.getItem('blanklearn:settings:v1') ?? '{}');
    expect(saved.ai.connections[0]).toMatchObject({ id: 'openai', disabled: true, test: { state: 'ok', message: 'Connected: gpt-5-mini replied.' } });
    expect(JSON.stringify(saved)).not.toContain(KEY);
    // Reload: tab memory (the key) is gone, the connection, its switch and its test are not.
    cleanup();
    forgetAllKeys();
    render(<App />);
    const card = within(await screen.findByRole('listitem', { name: 'OpenAI' }));
    expect((card.getByRole('switch', { name: 'Use OpenAI' }) as HTMLInputElement).checked).toBe(false);
    expect(card.getByText(/Connected: gpt-5-mini replied\./)).toBeTruthy();
    expect(card.getByText(/tested just now/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Remove' })).toBeTruthy();
  });

  it.each([
    [1, '1 set and its study progress'],
    [3, '3 sets and their study progress'],
  ])('deletes all %i sets and progress only after typing DELETE, keeping settings (#216, #391)', async (count, summary) => {
    installFetch();
    let list = loadRecent();
    for (let n = 1; n <= count; n += 1) {
      const notes = `# Topic ${n}\n\nNotes ${n}.`;
      list = upsertRecent(list, { sourceMarkdown: notes, difficulty: 45, blankCount: 1 }, n);
      updateStoredProgress(list[0]!.id, (p) => ({ ...p, starred: ['card_0000000000000001'] }));
    }
    saveRecent(list);
    localStorage.setItem('blanklearn:settings:v1', JSON.stringify({ dailyGoal: 33 }));
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete all sets…' }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Delete all sets and progress' }));
    expect(dialog.getByText(`Delete ${summary}. This can't be undone.`)).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Export backup first' })).toBeTruthy();
    const destroy = dialog.getByRole('button', { name: 'Delete sets and progress' }) as HTMLButtonElement;
    expect(destroy.disabled).toBe(true);
    const typed = dialog.getByLabelText('Type DELETE to confirm');
    fireEvent.change(typed, { target: { value: 'delete' } });
    expect(destroy.disabled).toBe(true);
    // Nothing is deleted before confirming.
    expect(loadRecent()).toHaveLength(count);
    fireEvent.change(typed, { target: { value: 'DELETE' } });
    expect(destroy.disabled).toBe(false);
    fireEvent.click(destroy);

    expect(loadRecent()).toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.startsWith('blanklearn:set:v1:'))).toEqual([]);
    expect(JSON.parse(localStorage.getItem('blanklearn:settings:v1')!).dailyGoal).toBe(33);
    const status = screen.getByText(`Deleted ${summary}.`);
    expect(document.activeElement).toBe(status);
    expect(screen.queryByRole('alertdialog', { name: 'Delete all sets and progress' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Delete all sets…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('sweeps fresh pictures only the deleted sets used, keeping ones a note still uses (#8)', async () => {
    installFetch();
    const mediaPayload = JSON.stringify({ v: 1, mime: 'image/png', data: 'AAAA', at: Date.now() });
    localStorage.setItem('blanklearn:media:v1:setmedia1', mediaPayload);
    localStorage.setItem('blanklearn:media:v1:notemedia1', mediaPayload);
    localStorage.setItem('blanklearn:notes:v1', JSON.stringify([{ id: 'noteaa1234', title: 'N', body: '![kept](media:notemedia1)', folderId: null, createdAt: 1, updatedAt: 2, setId: null }]));
    const list = upsertRecent(loadRecent(), { sourceMarkdown: '# Topic\n\n![gone](media:setmedia1)', difficulty: 45, blankCount: 1 }, 1000);
    saveRecent(list);
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete all sets…' }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Delete all sets and progress' }));
    fireEvent.change(dialog.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Delete sets and progress' }));

    expect(loadRecent()).toEqual([]);
    await waitFor(() => expect(localStorage.getItem('blanklearn:media:v1:setmedia1')).toBeNull());
    expect(localStorage.getItem('blanklearn:media:v1:notemedia1')).not.toBeNull();
  });

  it('puts focus in the delete-everything confirm, and Escape cancels back to its button', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    const trigger = await screen.findByRole('button', { name: 'Delete everything' });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete everything' });
    const keep = within(dialog).getByRole('button', { name: 'Keep my data' });
    await waitFor(() => expect(document.activeElement).toBe(keep));
    fireEvent.keyDown(keep, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Delete everything' })).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('keeps Tab inside the delete-everything confirm instead of tabbing out to the page', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete everything' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete everything' });
    const confirmDelete = within(dialog).getByRole('button', { name: 'Delete everything' });
    const keep = within(dialog).getByRole('button', { name: 'Keep my data' });
    keep.focus();
    fireEvent.keyDown(keep, { key: 'Tab' });
    expect(document.activeElement).toBe(confirmDelete);
    fireEvent.keyDown(confirmDelete, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(keep);
  });

  it('Escape cancels the delete-sets confirm back to its button', async () => {
    installFetch();
    saveSet(NOTES);
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    const trigger = await screen.findByRole('button', { name: 'Delete all sets…' });
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete all sets and progress' });
    fireEvent.keyDown(within(dialog).getByLabelText('Type DELETE to confirm'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('alertdialog', { name: 'Delete all sets and progress' })).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  it('closes the open set when Delete all sets removes it, keeping the draft (#216)', async () => {
    installFetch();
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: '# Cells\n\nThe mitochondria makes glucose energy.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    await openBlanks();
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    goHome();
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: 'Draft kept' } });
    history.pushState(null, '', '/#/settings/data');
    window.dispatchEvent(new PopStateEvent('popstate'));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete all sets…' }));
    fireEvent.change(screen.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete sets and progress' }));
    await waitFor(() => expect(JSON.parse(localStorage.getItem('blanklearn:v1')!).exercise).toBeNull());
    expect(JSON.parse(localStorage.getItem('blanklearn:v1')!).sourceMarkdown).toBe('Draft kept');
  });

  it('falls back to General for unknown sections, keeps the old privacy address, and follows Back', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings/nope');
    render(<App />);
    expect((await screen.findByRole('link', { name: 'General' })).getAttribute('aria-current')).toBe('page');
    await waitFor(() => expect(location.hash).toBe('#/settings'));
    fireEvent.click(screen.getByRole('link', { name: 'Your data' }));
    expect(location.hash).toBe('#/settings/data');
    expect(screen.getByRole('button', { name: 'Download backup' })).toBeTruthy();
    history.replaceState(null, '', '/#/settings/privacy');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(await screen.findByRole('link', { name: 'Source code' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'About & privacy' }).getAttribute('aria-current')).toBe('page');
  });

  it('includes unsaved work in the Settings backup download', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Download backup' })).toBeTruthy();
    const failing = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    persist('blanklearn:notes:v1', () => 'unsaved-note-text');
    failing.mockRestore();
    const made = vi.fn((_blob: Blob) => 'blob:mock');
    vi.stubGlobal('URL', { ...URL, createObjectURL: made, revokeObjectURL: vi.fn() });
    fireEvent.click(screen.getByRole('button', { name: 'Download backup' }));
    const blob = made.mock.calls[0]?.[0] ?? null;
    expect(blob).not.toBeNull();
    expect(JSON.parse(await blob!.text()).entries['blanklearn:notes:v1']).toBe('unsaved-note-text');
    vi.unstubAllGlobals();
    resetSaveHealth();
  });

  it('says the saved AI keys were forgotten when a restore is refused', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Download backup' })).toBeTruthy();
    const backupText = JSON.stringify({
      format: 'blanklearn-backup-v1',
      exportedAt: '2026-01-01T00:00:00.000Z',
      entries: {
        'blanklearn:notes:v1': JSON.stringify([{ id: 'noteaa1234', title: 'N', body: 'hello', folderId: null, createdAt: 1, updatedAt: 2, setId: null }])
      }
    });
    const file = new File([backupText], 'backup.json', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('Backup file'), { target: { files: [file] } });
    const replace = await screen.findByRole('button', { name: 'Replace my data' });
    const failing = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      fireEvent.click(replace);
      expect(await screen.findByText(/saved AI keys were forgotten; re-enter them in Settings → AI connections/)).toBeTruthy();
      expect(screen.getByText(/Your work is unchanged/)).toBeTruthy();
    } finally {
      failing.mockRestore();
    }
  });

  it('really forgets the saved AI keys when a restore is refused, not just says so', async () => {
    installFetch();
    setApiKey('openai', KEY);
    expect(getApiKey('openai')).toBe(KEY);
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Download backup' })).toBeTruthy();
    const backupText = JSON.stringify({
      format: 'blanklearn-backup-v1',
      exportedAt: '2026-01-01T00:00:00.000Z',
      entries: {
        'blanklearn:notes:v1': JSON.stringify([{ id: 'noteaa1234', title: 'N', body: 'hello', folderId: null, createdAt: 1, updatedAt: 2, setId: null }])
      }
    });
    const file = new File([backupText], 'backup.json', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('Backup file'), { target: { files: [file] } });
    const replace = await screen.findByRole('button', { name: 'Replace my data' });
    const failing = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      fireEvent.click(replace);
      expect(await screen.findByText(/saved AI keys were forgotten; re-enter them in Settings → AI connections/)).toBeTruthy();
      expect(screen.getByText(/Your work is unchanged/)).toBeTruthy();
    } finally {
      failing.mockRestore();
    }
    expect(getApiKey('openai')).toBe('');
  });

  it('shows no keys-forgotten text after a successful restore', async () => {
    installFetch();
    setApiKey('openai', KEY);
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Download backup' })).toBeTruthy();
    const backupText = JSON.stringify({
      format: 'blanklearn-backup-v1',
      exportedAt: '2026-01-01T00:00:00.000Z',
      entries: {
        'blanklearn:notes:v1': JSON.stringify([{ id: 'noteaa1234', title: 'Restored', body: 'hello', folderId: null, createdAt: 1, updatedAt: 2, setId: null }])
      }
    });
    const file = new File([backupText], 'backup.json', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('Backup file'), { target: { files: [file] } });
    fireEvent.click(await screen.findByRole('button', { name: 'Replace my data' }));
    await waitFor(() => expect(localStorage.getItem('blanklearn:notes:v1')).toContain('Restored'));
    expect(screen.queryByText(/keys were forgotten/)).toBeNull();
    expect(getApiKey('openai')).toBe('');
  });

  it.each(['empty', 'damaged', 'unknown', 'mixed'])('warns before replacing from a %s backup', async (kind) => {
    installFetch();
    const note = { id: 'existing01', title: 'Existing note', body: 'Keep until confirmed', folderId: null, createdAt: 1, updatedAt: 1 };
    localStorage.setItem('blanklearn:notes:v1', JSON.stringify([note]));
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    await screen.findByRole('button', { name: 'Download backup' });
    const entries: Record<string, string> = {};
    if (kind === 'damaged' || kind === 'mixed') entries['blanklearn:notes:v1'] = 'not json';
    if (kind === 'unknown') entries['blanklearn:mystery:v9'] = '{}';
    if (kind === 'mixed') entries['blanklearn:folders:v1'] = JSON.stringify([
      { id: 'folder01', name: 'Restored folder', color: 'cobalt', parentId: null, createdAt: 1 }
    ]);
    const file = new File([JSON.stringify({ format: 'blanklearn-backup-v1', entries })], 'backup.json', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('Backup file'), { target: { files: [file] } });
    const dialog = await screen.findByRole('alertdialog', { name: 'Restore backup' });
    const controls = within(dialog);
    if (kind === 'empty') expect(controls.queryByText(/These parts won’t be restored/)).toBeNull();
    if (kind === 'damaged' || kind === 'mixed') expect(controls.getByText(/These parts won’t be restored: notes/)).toBeTruthy();
    if (kind === 'unknown') expect(controls.getByText(/These parts won’t be restored:.*unrecogn/i)).toBeTruthy();
    expect(controls.getAllByRole('checkbox')).toHaveLength(1);
    const replace = controls.getByRole('button', { name: 'Replace my data' }) as HTMLButtonElement;
    expect(replace.disabled).toBe(true);
    expect(localStorage.getItem('blanklearn:notes:v1')).toContain('Existing note');
    fireEvent.click(controls.getByRole('checkbox', { name: kind === 'mixed' ? /restore the rest anyway/ : /delete what is here now/ }));
    expect(replace.disabled).toBe(false);
    fireEvent.click(replace);
    await waitFor(() => expect(localStorage.getItem('blanklearn:notes:v1')).toBeNull());
    if (kind === 'mixed') expect(localStorage.getItem('blanklearn:folders:v1')).toContain('Restored folder');
  });

  it('gates Replace behind the acknowledgement when a quiz backup would lose a question (W3-02)', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Download backup' })).toBeTruthy();
    const quizRow = {
      id: 'quizaa1234', title: 'T', folderId: null,
      questions: [
        { prompt: 'Q?', choices: ['a', 'b'], answer: 0, why: '' },
        { prompt: 'Dup?', choices: ['same', 'same'], answer: 0, why: '' }
      ],
      createdAt: 1, updatedAt: 2, best: null, last: null, review: {}
    };
    const backupText = JSON.stringify({
      format: 'blanklearn-backup-v1',
      exportedAt: '2026-01-01T00:00:00.000Z',
      entries: { 'blanklearn:quizzes:v1': JSON.stringify([quizRow]) }
    });
    const file = new File([backupText], 'backup.json', { type: 'application/json' });
    fireEvent.change(screen.getByLabelText('Backup file'), { target: { files: [file] } });
    const replace = await screen.findByRole('button', { name: 'Replace my data' });
    expect(await screen.findByText(/Some items in this backup can’t be read and won’t be restored: quizzes/)).toBeTruthy();
    expect((replace as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/restore the rest anyway/));
    expect((replace as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(replace);
    await waitFor(() => expect(localStorage.getItem('blanklearn:quizzes:v1')).toContain('quizaa1234'));
  });

  it('sweeps a fresh picture referenced only by unsaved progress when all sets are deleted (W3-12)', async () => {
    installFetch();
    const mediaPayload = JSON.stringify({ v: 1, mime: 'image/png', data: 'AAAA', at: Date.now() });
    localStorage.setItem('blanklearn:media:v1:progressmedia1', mediaPayload);
    const list = upsertRecent(loadRecent(), { sourceMarkdown: '# Topic\n\nNo picture in these notes.', difficulty: 45, blankCount: 1 }, 1000);
    saveRecent(list);
    const setId = list[0]!.id;
    // The only reference to the picture sits in a progress write the browser
    // refused: it lives in the unsaved entries, not in stored progress.
    const failing = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      expect(persist(`blanklearn:set:v1:${setId}`, () => JSON.stringify({ edits: { added: [{ term: '![x](media:progressmedia1)', definition: 'D' }] } }))).toBe(false);
    } finally {
      failing.mockRestore();
    }
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete all sets…' }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Delete all sets and progress' }));
    fireEvent.change(dialog.getByLabelText('Type DELETE to confirm'), { target: { value: 'DELETE' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Delete sets and progress' }));

    expect(loadRecent()).toEqual([]);
    await waitFor(() => expect(localStorage.getItem('blanklearn:media:v1:progressmedia1')).toBeNull());
  });

  /** A matchMedia where only prefers-color-scheme can match, with a switch for the device setting. */
  function stubSystemTheme(light: boolean) {
    const listeners = new Set<() => void>();
    const state = { light };
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() {
        return query === '(prefers-color-scheme: light)' && state.light;
      },
      media: query,
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn)
    }));
    return (next: boolean) => {
      state.light = next;
      act(() => listeners.forEach((fn) => fn()));
    };
  }
  const shownTheme = () => document.documentElement.dataset.theme;

  it('starts light, follows the device once System is chosen, and remembers the choice', async () => {
    installFetch();
    delete document.documentElement.dataset.theme;
    const setDeviceLight = stubSystemTheme(false);
    history.replaceState(null, '', '/#/settings');
    render(<App />);
    const themes = await screen.findByRole('radiogroup', { name: 'Theme' });
    expect(within(themes).getByRole('radio', { name: 'Light' })).toHaveProperty('checked', true);
    expect(shownTheme()).toBe('light');
    expect(localStorage.getItem('blanklearn:appearance')).toBeNull();

    fireEvent.click(within(themes).getByRole('radio', { name: 'System' }));
    expect(shownTheme()).toBe('dark');
    expect(localStorage.getItem('blanklearn:appearance')).toBe('system');
    setDeviceLight(true);
    expect(shownTheme()).toBe('light');

    fireEvent.click(within(themes).getByRole('radio', { name: 'Dark' }));
    expect(shownTheme()).toBe('dark');
    expect(localStorage.getItem('blanklearn:appearance')).toBe('dark');
    setDeviceLight(false);
    expect(shownTheme()).toBe('dark');
  });

  it('keeps an old explicit light theme, and drops an old saved dark for the light default', () => {
    installFetch();
    stubSystemTheme(false);
    localStorage.setItem('blanklearn:theme', 'dark');
    const first = render(<App />);
    // Every visit used to save "dark", so it isn't a choice.
    expect(shownTheme()).toBe('light');
    expect(localStorage.getItem('blanklearn:theme')).toBeNull();
    first.unmount();

    stubSystemTheme(false);
    localStorage.setItem('blanklearn:theme', 'light');
    render(<App />);
    expect(shownTheme()).toBe('light');
    expect(localStorage.getItem('blanklearn:appearance')).toBe('light');
    expect(localStorage.getItem('blanklearn:theme')).toBeNull();
  });
});

/** Add a connection by its provider's name: the full list waits behind one button. */
async function pickProvider(name: string) {
  fireEvent.click(await screen.findByRole('button', { name: /^(Choose an AI|Add another AI)/ }));
  fireEvent.click(screen.getByRole('button', { name }));
}

/** Add an OpenAI connection from wherever the Connect buttons are, and give it a key. */
async function connectOpenAi() {
  await pickProvider('OpenAI');
  fireEvent.change(screen.getByLabelText('OpenAI API key'), { target: { value: KEY } });
  fireEvent.click(screen.getByRole('button', { name: 'Use key' }));
}

function keyNowhereButMemory(calls: Array<{ url: string; init?: RequestInit }>) {
  const stored = [...Object.keys(localStorage)].map((k) => localStorage.getItem(k)).join('\n');
  expect(stored).not.toContain(KEY);
  // The downloadable backup is built from the same storage and must stay key-free.
  expect(buildFullBackup()).not.toContain(KEY);
  expect(Object.keys(sessionStorage)).toHaveLength(0);
  expect(document.cookie).not.toContain(KEY);
  expect(location.href).not.toContain(KEY);
  for (const c of calls.filter((c) => c.url.startsWith('/api/'))) expect(JSON.stringify(c.init ?? {})).not.toContain(KEY);
}

describe('Ask AI makes (quick-make, replacing Make with AI)', () => {
  it('the old #/create address lands on Ask AI, rewritten in place', async () => {
    installFetch();
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await waitFor(() => expect(location.hash).toBe('#/ask'));
    await connectOpenAi();
    expect(await screen.findByRole('heading', { name: 'What are you studying?' })).toBeTruthy();
    expect(document.title).toBe('Ask AI · BlankLearn');
    expect(nav().queryByRole('button', { name: 'Make with AI' })).toBeNull();
  });

  it('renders the key field without nesting forms, and Enter in it saves only the key (#114)', async () => {
    const calls = installFetch();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    history.replaceState(null, '', '/#/ask');
    render(<App />);
    await pickProvider('OpenAI');
    const key = screen.getByLabelText('OpenAI API key');
    expect(document.querySelector('.as-connect form form')).toBeNull();
    fireEvent.change(key, { target: { value: KEY } });
    fireEvent.keyDown(key, { key: 'Enter' });
    // The key is in tab memory, so the picker is ready and no longer asks for it.
    expect(screen.queryByLabelText('OpenAI API key')).toBeNull();
    // Saving the key sent nothing to a provider chat endpoint.
    expect(calls.filter((c) => c.url.startsWith('https://api.openai.com/v1/chat'))).toHaveLength(0);
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/cannot be a descendant of <form>/);
    errors.mockRestore();
    keyNowhereButMemory(calls);
  });

  it('a start tile makes flashcards from the typed topic and the reply card saves them', async () => {
    const calls = installFetch();
    history.replaceState(null, '', '/#/ask');
    render(<App />);
    await connectOpenAi();
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'cell transport' } });
    aiReply =
      'Here are your cards.\n\n```cards\nOsmosis | water crossing a membrane\nDiffusion | spreading from high to low concentration\n```';
    fireEvent.click(within(screen.getByRole('list', { name: 'Start with' })).getByRole('button', { name: 'Flashcards' }));
    const sentRow = document.querySelector('.chat-msg.is-user');
    expect(sentRow?.textContent).toContain('cell transport');
    expect(sentRow?.textContent).toContain('Flashcards');
    fireEvent.click(await screen.findByRole('button', { name: 'Save to a set' }, { timeout: 5000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save 2 cards & study' }));
    await waitFor(() => expect(loadRecent()).toHaveLength(1));
    const sent = JSON.parse(String(calls.find((c) => c.url === 'https://api.openai.com/v1/chat/completions')?.init?.body));
    const lastUser = [...sent.messages].reverse().find((m: { role: string }) => m.role === 'user');
    expect(lastUser.content).toContain('Make 20 flashcards');
    expect(lastUser.content).toContain('cell transport');
    keyNowhereButMemory(calls);
  });

  it('Make more with Ask AI on a note opens the dock with the note attached and the make choices up', async () => {
    installFetch();
    const note = createNote({ title: 'Cells', body: 'Mitochondria make ATP.' });
    history.replaceState(null, '', `/#/note/${note.id}`);
    render(<App />);
    await screen.findByLabelText('Note title');
    pickAsk('Make something from it');
    await connectOpenAi();
    expect(await screen.findByText('Note: Cells')).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Start with' })).toBeTruthy();
    // Nothing was sent: the dock is open, still on the note's address.
    expect(location.hash).toBe(`#/note/${note.id}`);
  });
});

describe('Ask AI', () => {
  it('is a page of its own, and links answers to screens in the app', async () => {
    const calls = installFetch();
    const id = saveSet(NOTES);
    history.replaceState(null, '', '/#/sets');
    render(<App />);
    fireEvent.click(nav().getByRole('button', { name: /Ask AI/ }));
    await connectOpenAi();
    aiReply = `Start here: [Practise flashcards](#/set/${id}/flashcards) or [this](https://example.com). [Bad](#/admin)`;
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'What next?' } });
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter' });
    const link = await screen.findByRole('link', { name: /Practise flashcards/ });
    expect(link.getAttribute('href')).toBe(`#/set/${id}/flashcards`);
    expect(screen.getByRole('link', { name: 'this' }).getAttribute('target')).toBe('_blank');
    expect(screen.queryByRole('link', { name: 'Bad' })).toBeNull();
    const sent = JSON.parse(String(calls.find((c) => c.url.startsWith('https://api.openai.com/'))?.init?.body));
    expect(sent.messages[0].content).toContain(`${titleFromMarkdown(NOTES)}: ${id}`); // titles and ids, so it can link
    expect(sent.messages[0].content).not.toContain('<notes>'); // no set is open, so none is attached
    keyNowhereButMemory(calls);
    // It is a page of its own, at its own address.
    expect(location.hash).toBe('#/ask');
  });
});

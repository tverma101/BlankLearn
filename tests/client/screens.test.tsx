// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import { buildFullBackup } from '../../src/client/backup';
import { forgetAllKeys } from '../../src/client/ai/keyStore';
import { newCreation, saveCreations } from '../../src/client/ai/create';
import { dayOf } from '../../src/client/activity';
import { loadRecent, recentIdFor, saveRecent, titleFromMarkdown, upsertRecent } from '../../src/client/recent';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import { loadProgress, updateStoredProgress } from '../../src/client/studyStore';
import { applyCardEdits, extractCards } from '../../src/core/facts';
import { makeGenerateResponse } from './fixtures';

const NOTES = `${SAMPLE_MARKDOWN}\n`;
const KEY = 'sk-test-abcdef1234567890';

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
  saveRecent(upsertRecent([], { sourceMarkdown: notes, difficulty: 45, blankCount: 3 }, Date.now()));
  return recentIdFor(notes);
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
    fireEvent.click(nav().getByRole('button', { name: 'Dashboard' }));
    expect(location.hash).toBe('#/dashboard');
    const dash = within(await screen.findByRole('region', { name: 'Dashboard' }));
    const stat = (name: string) => dash.getByText(name, { selector: 'dt' }).nextElementSibling?.textContent;
    expect(stat('Today')).toBe('6 / 20');
    expect(stat('Streak')).toBe('2 days');
    expect(stat('Due now')).toBe('1');
    expect(stat('7-day accuracy')).toBe('80%');
    expect(dash.getByRole('progressbar', { name: 'Daily goal' }).getAttribute('aria-valuenow')).toBe('6');
    expect(dash.getByRole('button', { name: /Review 1 due card/ })).toBeTruthy();
    // The set's row opens the set's home.
    fireEvent.click(dash.getByRole('button', { name: titleFromMarkdown(NOTES) }));
    await screen.findByRole('navigation', { name: 'Study modes' });
    // The address follows once the set's notes are known, which can be a render after the home appears.
    await waitFor(() => expect(location.hash).toBe(`#/set/${id}`));
  });

  it('opens straight from the address', async () => {
    installFetch();
    history.replaceState(null, '', '/#/dashboard');
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Dashboard' })).toBeTruthy();
    // With nothing saved, an empty state says what will show up and how to start.
    expect(screen.getByRole('heading', { name: 'Nothing to track yet' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Make a set' }));
    await waitFor(() => expect(location.hash).toBe('#/'));
  });
});

describe('home and library', () => {
  it('keeps the first-visit note until dismissed, and shows returning learners a one-line summary', () => {
    installFetch();
    render(<App />);
    expect(screen.getByRole('note').textContent).toMatch(/saves in this browser, not on a server/);
    fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('note')).toBeNull();
    cleanup();
    saveSet(NOTES);
    render(<App />);
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getByText(/0 due · 0-day streak · 0\/20 today/)).toBeTruthy();
  });

  it('filters the library by title or notes', () => {
    installFetch();
    let list = upsertRecent([], { sourceMarkdown: NOTES, difficulty: 45, blankCount: 3 }, 1);
    for (const t of ['Atoms', 'Rivers', 'Poems']) list = upsertRecent(list, { sourceMarkdown: `# ${t}\n\nAbout ${t.toLowerCase()} and more.`, difficulty: 45, blankCount: 1 }, 2);
    saveRecent(list);
    history.replaceState(null, '', '/#/library');
    render(<App />);
    fireEvent.change(screen.getByLabelText('Search sets'), { target: { value: 'river' } });
    const rows = document.querySelectorAll('.library-row');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('Rivers');
    fireEvent.change(screen.getByLabelText('Search sets'), { target: { value: 'zzz' } });
    expect(screen.getByText('No set matches “zzz”.')).toBeTruthy();
  });

  it('keeps an active search clearable after deleting its only result (#229)', () => {
    installFetch();
    let list = upsertRecent([], { sourceMarkdown: NOTES, difficulty: 45, blankCount: 3 }, 1);
    for (const t of ['Atoms', 'Rivers', 'Poems']) list = upsertRecent(list, { sourceMarkdown: `# ${t}\n\nAbout ${t.toLowerCase()} and more.`, difficulty: 45, blankCount: 1 }, 2);
    saveRecent(list);
    history.replaceState(null, '', '/#/library');
    render(<App />);
    fireEvent.change(screen.getByLabelText('Search sets'), { target: { value: 'river' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Rivers' }));
    // Three sets left (below the search threshold), but the filter is still visible and clearable.
    expect((screen.getByLabelText('Search sets') as HTMLInputElement).value).toBe('river');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(document.querySelectorAll('.library-row')).toHaveLength(3);
    expect(screen.queryByLabelText('Search sets')).toBeNull();
  });
});

const OTHER = '# Plate tectonics\n\nA **subduction zone** is where one plate sinks beneath another.\n';

function saveSets(...notes: string[]) {
  saveRecent(notes.reduce((list, n, i) => upsertRecent(list, { sourceMarkdown: n, difficulty: 45, blankCount: 3 }, Date.now() + i), [] as ReturnType<typeof upsertRecent>));
  return notes.map(recentIdFor);
}

describe('library bulk actions', () => {
  it('ticks sets, deletes them together, and Undo restores both', () => {
    installFetch();
    const [a, b] = saveSets(NOTES, OTHER);
    updateStoredProgress(a!, (p) => ({ ...p, cardCount: 7 }));
    history.replaceState(null, '', '/#/library');
    render(<App />);
    expect(screen.queryByRole('toolbar', { name: 'Selected sets' })).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: `Select ${titleFromMarkdown(NOTES)}` }));
    const bar = within(screen.getByRole('toolbar', { name: 'Selected sets' }));
    expect(bar.getByText('1 selected')).toBeTruthy();
    expect(bar.queryByRole('button', { name: 'Merge' })).toBeNull();
    fireEvent.click(bar.getByRole('button', { name: 'Select all' }));
    expect(bar.getByText('2 selected')).toBeTruthy();
    fireEvent.click(bar.getByRole('button', { name: 'Delete' }));
    expect(screen.getByRole('heading', { name: 'Nothing saved yet' })).toBeTruthy();
    expect(screen.getByText('Deleted 2 sets.')).toBeTruthy();
    expect(loadProgress(a!).cardCount).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    const rows = screen.getAllByRole('checkbox', { name: /^Select / }).map((box) => box.getAttribute('aria-label'));
    // Back in the same order, with progress.
    expect(rows).toEqual([`Select ${titleFromMarkdown(OTHER)}`, `Select ${titleFromMarkdown(NOTES)}`]);
    expect(loadProgress(a!).cardCount).toBe(7);
    expect(b).toBeTruthy();
  });

  it('keeps every quick delete undoable: one Undo restores them all (#231)', () => {
    installFetch();
    const [a, b] = saveSets(NOTES, OTHER);
    updateStoredProgress(a!, (p) => ({ ...p, cardCount: 7 }));
    history.replaceState(null, '', '/#/library');
    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: `Delete ${titleFromMarkdown(NOTES)}` }));
    expect(screen.getByText(`Deleted ${titleFromMarkdown(NOTES)}.`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: `Delete ${titleFromMarkdown(OTHER)}` }));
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
    history.replaceState(null, '', '/#/library');
    render(<App />);
    for (const box of screen.getAllByRole('checkbox', { name: /^Select / })) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/generate')).toBe(true));
    const sent = JSON.parse(String(calls.find((c) => c.url === '/api/generate')?.init?.body)).sourceMarkdown as string;
    expect(sent.startsWith(`# ${titleFromMarkdown(OTHER)} + ${titleFromMarkdown(NOTES)}`)).toBe(true);
    expect(sent).toContain('subduction zone');
    expect(sent).toContain(NOTES.trim().split('\n')[0]);
  });

  it('merging carries each set\'s hand edits into the new set (#212)', async () => {
    const calls = installFetch();
    saveSets(NOTES, OTHER);
    updateStoredProgress(recentIdFor(NOTES), (p) => ({
      ...p,
      edits: { added: [{ term: 'Lactate', definition: 'Made without oxygen' }] }
    }));
    history.replaceState(null, '', '/#/library');
    render(<App />);
    for (const box of screen.getAllByRole('checkbox', { name: /^Select / })) fireEvent.click(box);
    fireEvent.click(screen.getByRole('button', { name: 'Merge' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/generate')).toBe(true));
    const sent = JSON.parse(String(calls.find((c) => c.url === '/api/generate')?.init?.body)).sourceMarkdown as string;
    expect(loadProgress(recentIdFor(sent)).edits.added).toContainEqual({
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
    const input = screen.getByRole('combobox', { name: 'Go to a screen, set or action' });
    expect(document.activeElement).toBe(input);
    // Each set's modes appear only once you type.
    expect(screen.queryByRole('option', { name: `${titleFromMarkdown(NOTES)} · flashcards` })).toBeNull();
    fireEvent.change(input, { target: { value: 'dash' } });
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Dashboard']);
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.queryByRole('dialog', { name: 'Go to' })).toBeNull();
    await waitFor(() => expect(location.hash).toBe('#/dashboard'));

    fireEvent.click(screen.getByRole('button', { name: /Go to…/ }));
    const again = screen.getByRole('combobox', { name: 'Go to a screen, set or action' });
    fireEvent.change(again, { target: { value: `${titleFromMarkdown(NOTES).slice(0, 8)} flash` } });
    fireEvent.click(screen.getByRole('option', { name: `${titleFromMarkdown(NOTES)} · flashcards` }));
    await waitFor(() => expect(location.hash).toBe(`#/set/${id}/flashcards`));
  });

  it('closes on Escape and says when nothing matches', () => {
    installFetch();
    render(<App />);
    fireEvent.keyDown(window, { key: 'k', metaKey: true });
    const input = screen.getByRole('combobox', { name: 'Go to a screen, set or action' });
    fireEvent.change(input, { target: { value: 'zzzz' } });
    expect(screen.getByText('Nothing matches “zzzz”.')).toBeTruthy();
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('settings', () => {
  it('saves the daily goal, and the dashboard uses it', async () => {
    installFetch();
    saveSet(NOTES);
    history.replaceState(null, '', '/#/settings/study');
    render(<App />);
    fireEvent.change(await screen.findByLabelText(/Daily goal/), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(JSON.parse(localStorage.getItem('blanklearn:settings:v1') ?? '{}').dailyGoal).toBe(35);
    fireEvent.click(nav().getByRole('button', { name: 'Dashboard' }));
    expect((await screen.findByText('Today', { selector: 'dt' })).nextElementSibling?.textContent).toBe('0 / 35');
  });

  it('opens a section from its address, and registers connections with models from the provider', async () => {
    const calls = installFetch();
    history.replaceState(null, '', '/#/settings/ai');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'OpenAI' }));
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

  it('switches a connection off without removing it, and keeps its last test (not its key) across a reload', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings/ai');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'OpenAI' }));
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

  it('deletes all sets and progress only after typing DELETE, keeping settings (#216)', async () => {
    installFetch();
    let list = loadRecent();
    for (const n of [1, 2, 3]) {
      const notes = `# Topic ${n}\n\nNotes ${n}.`;
      list = upsertRecent(list, { sourceMarkdown: notes, difficulty: 45, blankCount: 1 }, n);
      updateStoredProgress(recentIdFor(notes), (p) => ({ ...p, starred: ['card_0000000000000001'] }));
    }
    saveRecent(list);
    localStorage.setItem('blanklearn:settings:v1', JSON.stringify({ dailyGoal: 33 }));
    history.replaceState(null, '', '/#/settings/data');
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete all sets…' }));
    const dialog = within(screen.getByRole('alertdialog', { name: 'Delete all sets and progress' }));
    expect(dialog.getByText("Delete 3 sets and their study progress. This can't be undone.")).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Export backup first' })).toBeTruthy();
    const destroy = dialog.getByRole('button', { name: 'Delete sets and progress' }) as HTMLButtonElement;
    expect(destroy.disabled).toBe(true);
    const typed = dialog.getByLabelText('Type DELETE to confirm');
    fireEvent.change(typed, { target: { value: 'delete' } });
    expect(destroy.disabled).toBe(true);
    // Nothing is deleted before confirming.
    expect(loadRecent()).toHaveLength(3);
    fireEvent.change(typed, { target: { value: 'DELETE' } });
    expect(destroy.disabled).toBe(false);
    fireEvent.click(destroy);

    expect(loadRecent()).toEqual([]);
    expect(Object.keys(localStorage).filter((k) => k.startsWith('blanklearn:set:v1:'))).toEqual([]);
    expect(JSON.parse(localStorage.getItem('blanklearn:settings:v1')!).dailyGoal).toBe(33);
    const status = screen.getByText('Deleted 3 sets and their study progress.');
    expect(document.activeElement).toBe(status);
    expect(screen.queryByRole('alertdialog', { name: 'Delete all sets and progress' })).toBeNull();
    expect((screen.getByRole('button', { name: 'Delete all sets…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('closes the open set when Delete all sets removes it, keeping the draft (#216)', async () => {
    installFetch();
    render(<App />);
    fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: '# Cells\n\nThe mitochondria makes glucose energy.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
    expect(await screen.findByLabelText('Blank 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'New set' }));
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

  it('chooses how the sidebar looks', async () => {
    installFetch();
    history.replaceState(null, '', '/#/settings');
    render(<App />);
    const stage = () => document.querySelector('.stage');
    // jsdom has no media queries, so Auto counts as a narrow screen: icons only.
    await screen.findByRole('radiogroup', { name: 'Sidebar' });
    expect(stage()?.classList.contains('is-icon-rail')).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'Labels' }));
    expect(stage()?.classList.contains('is-icon-rail')).toBe(false);
    expect(JSON.parse(localStorage.getItem('blanklearn:settings:v1') ?? '{}').nav).toBe('labels');
    expect(nav().getByRole('button', { name: /Library/ }).getAttribute('title')).toBeNull();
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

/** Add an OpenAI connection from wherever the Connect buttons are, and give it a key. */
async function connectOpenAi() {
  fireEvent.click(await screen.findByRole('button', { name: 'OpenAI' }));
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

describe('Create with AI (bring your own key)', () => {
  it('renders the key field without nesting forms, and Enter in it saves only the key (#114)', async () => {
    const calls = installFetch();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    history.replaceState(null, '', '/#/create');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'OpenAI' }));
    fireEvent.change(screen.getByLabelText('Topic or text'), { target: { value: 'the Krebs cycle' } });
    const key = screen.getByLabelText('OpenAI API key');
    expect(document.querySelector('form form')).toBeNull();
    fireEvent.change(key, { target: { value: KEY } });
    fireEvent.keyDown(key, { key: 'Enter' });
    // The key is in tab memory, so Create is ready and no longer asks for it.
    expect(screen.queryByLabelText('OpenAI API key')).toBeNull();
    // Saving the key sent nothing: the Create form did not submit.
    expect(calls.filter((c) => !c.url.startsWith('/api/'))).toHaveLength(0);
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/cannot be a descendant of <form>/);
    errors.mockRestore();
    keyNowhereButMemory(calls);
  });

  it('makes cards from a set, flags ones the set has, and adds the rest', async () => {
    const calls = installFetch();
    const id = saveSet(NOTES);
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await connectOpenAi();
    // "from" is a combobox: typing filters the sets, a click picks one.
    const from = screen.getByRole('combobox', { name: 'From' });
    fireEvent.focus(from);
    fireEvent.change(from, { target: { value: titleFromMarkdown(NOTES).slice(0, 6) } });
    expect(screen.queryByRole('option', { name: 'A topic or pasted text' })).toBeNull();
    fireEvent.click(screen.getByRole('option', { name: titleFromMarkdown(NOTES) }));
    expect((from as HTMLInputElement).value).toBe(titleFromMarkdown(NOTES));
    expect(JSON.parse(localStorage.getItem('blanklearn:create:v2') ?? '[]')[0].state.setId).toBe(id);
    aiReply = '```cards\nOsmosis | water crossing a membrane\nPhotosynthesis | light to sugar\n```';
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('already in set')).toBeTruthy();

    const ai = calls.find((c) => c.url.startsWith('https://api.openai.com/'));
    const sent = JSON.parse(String(ai?.init?.body));
    expect((ai?.init?.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(sent.model).toBe('gpt-5-mini');
    expect(sent.messages[0].content).toContain('<notes>');
    expect(sent.messages[1].content).toMatch(/^Make 20 flashcards from my notes/);
    keyNowhereButMemory(calls);

    // Edit a card before saving; the duplicate is left out.
    fireEvent.change(screen.getByLabelText('Definition 1'), { target: { value: 'water crossing a membrane, high to low' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save 1 card & study' }));
    await waitFor(() => expect(loadProgress(id).edits.added?.map((c) => [c.term, c.definition])).toEqual([['Osmosis', 'water crossing a membrane, high to low']]));
    await waitFor(() => expect(location.hash).toBe(`#/set/${id}/flashcards`));
  });

  it('makes a new set from a topic, and keeps the result if you leave', async () => {
    installFetch();
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await connectOpenAi();
    fireEvent.change(screen.getByLabelText('Topic or text'), { target: { value: 'cell transport' } });
    aiReply = '```cards\nOsmosis | water crossing a membrane\nDiffusion | spreading from high to low concentration\n```';
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(
      await screen.findByRole('button', { name: 'Save 2 cards & study' }, { timeout: 5000 }),
    ).toBeTruthy();
    // The save button renders before the Create state's passive effect writes.
    // Wait for the persisted turns, not just the DOM that depends on them (#123).
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem('blanklearn:create:v2') ?? '[]')[0].state.turns).toHaveLength(2),
    );
    expect((screen.getByLabelText('New set title') as HTMLInputElement).value).toBe('cell transport');
    fireEvent.click(screen.getByRole('button', { name: 'Save 2 cards & study' }));
    await waitFor(() => expect(location.hash).toMatch(/^#\/set\/[0-9a-f]{8}\/flashcards$/));
  });

  it('prepares a complete set for every selected mode before offering Save', async () => {
    const calls = installFetch();
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await connectOpenAi();
    fireEvent.click(screen.getByRole('radio', { name: 'Complete study set' }));
    fireEvent.change(screen.getByLabelText('Topic or text'), { target: { value: 'cell structure' } });
    aiReply = '# Cells\n\n- **Mitochondria**: makes ATP\n- **Ribosome**: makes proteins\n- **Nucleus**: holds DNA\n';
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    const readiness = await screen.findByRole('region', { name: 'Mode readiness' });
    for (const label of ['Fill-in blanks', 'Flashcards', 'Learn', 'Practice test', 'Match', 'Free recall', 'Spaced review']) {
      expect(within(readiness).getByText(new RegExp(label))).toBeTruthy();
    }
    expect(within(readiness).queryByText(/×/)).toBeNull();
    expect(calls.filter((c) => c.url === '/api/test' || c.url === '/api/learn/round')).toHaveLength(2);
    expect(calls.some((c) => c.url.includes('/grade') || c.url.includes('/answer'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Save as set & study' }));
    await waitFor(() => expect(location.hash).toMatch(/^#\/set\/[0-9a-f]{8}/));
    keyNowhereButMemory(calls);
  });

  it('makes one bounded repair when the first complete result cannot support the modes', async () => {
    const calls = installFetch();
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await connectOpenAi();
    fireEvent.click(screen.getByRole('radio', { name: 'Complete study set' }));
    fireEvent.change(screen.getByLabelText('Topic or text'), { target: { value: 'cell structure' } });
    aiQueue = [
      '# Empty\n\nThis page has no facts yet.\n',
      '# Cells\n\n- **Mitochondria**: makes ATP\n- **Ribosome**: makes proteins\n- **Nucleus**: holds DNA\n'
    ];
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    const save = await screen.findByRole('button', { name: 'Save as set & study' }, { timeout: 5000 });
    expect(save).toBeTruthy();
    const replies = calls.filter((c) => c.url.startsWith('https://api.openai.com/'));
    expect(replies).toHaveLength(2);
    const repair = JSON.parse(String(replies[1]?.init?.body));
    expect(repair.messages.at(-1).content).toMatch(/failed validation/);
    expect(calls.filter((c) => c.url.startsWith('https://api.openai.com/')).length).toBe(2);
  });

  it('stops after one repair and offers no Save when the material is still unusable', async () => {
    const calls = installFetch();
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await connectOpenAi();
    fireEvent.click(screen.getByRole('radio', { name: 'Complete study set' }));
    fireEvent.change(screen.getByLabelText('Topic or text'), { target: { value: 'cell structure' } });
    aiQueue = ['# Empty\n\nThis page has no facts yet.\n', '# Still empty\n\nNothing to extract here.\n'];
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));

    const readiness = await screen.findByRole('region', { name: 'Mode readiness' }, { timeout: 5000 });
    expect(within(readiness).getByRole('alert').textContent).toContain('Nothing has been saved');
    expect(screen.queryByRole('button', { name: 'Save as set & study' })).toBeNull();
    expect(calls.filter((c) => c.url.startsWith('https://api.openai.com/')).length).toBe(2);
  });

  it('turns written study notes into a fill-in-the-blank set', async () => {
    const calls = installFetch();
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await connectOpenAi();
    fireEvent.click(screen.getByRole('radio', { name: 'Study notes' }));
    fireEvent.change(screen.getByLabelText('Topic or text'), { target: { value: 'cells' } });
    aiReply = '```markdown\n# Cells\n\nThe **mitochondria** makes ATP.\n```';
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save as set & study' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/generate')).toBe(true));
    const generate = calls.find((c) => c.url === '/api/generate');
    expect(JSON.parse(String(generate?.init?.body)).sourceMarkdown).toBe('# Cells\n\nThe **mitochondria** makes ATP.');
  });

  it('keeps Create references out of the saved conversation while sending them once', async () => {
    const calls = installFetch();
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await connectOpenAi();
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    fireEvent.change(screen.getByLabelText('Reference title'), { target: { value: 'Lecture' } });
    fireEvent.change(screen.getByLabelText('Pasted reference text'), { target: { value: 'secret reference marker' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add text' }));
    fireEvent.change(screen.getByLabelText('Focus (optional)'), { target: { value: 'cells' } });
    aiReply = '```cards\nOsmosis | water crossing a membrane\nDiffusion | spreading down a gradient\n```';
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('button', { name: 'Save 2 cards & study' })).toBeTruthy();

    const sent = JSON.parse(String(calls.find((c) => c.url.startsWith('https://api.openai.com/'))?.init?.body));
    expect(sent.messages[0].content).toContain('secret reference marker');
    expect(sent.messages.at(-1).content).not.toContain('secret reference marker');
    expect(JSON.stringify(Object.values(localStorage))).not.toContain('secret reference marker');
    expect(buildFullBackup()).not.toContain('secret reference marker');
  });

  it('creates from an attached reference with no topic typed (#219)', async () => {
    const calls = installFetch();
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await connectOpenAi();
    const create = () => screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;
    expect(create().disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'References' }));
    fireEvent.change(screen.getByLabelText('Reference title'), { target: { value: 'Lecture 3' } });
    fireEvent.change(screen.getByLabelText('Pasted reference text'), { target: { value: 'Osmosis is water crossing a membrane.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add text' }));
    expect((screen.getByLabelText('Focus (optional)') as HTMLTextAreaElement).value).toBe('');
    expect(create().disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Remove reference Lecture 3' }));
    expect(create().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Pasted reference text'), { target: { value: 'Osmosis is water crossing a membrane.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add text' }));

    aiReply = '```cards\nOsmosis | water crossing a membrane\nDiffusion | spreading down a gradient\n```';
    fireEvent.click(create());
    expect(await screen.findByRole('button', { name: 'Save 2 cards & study' })).toBeTruthy();
    const sent = JSON.parse(String(calls.find((c) => c.url === 'https://api.openai.com/v1/chat/completions')?.init?.body));
    expect(sent.messages[0].content).toContain('Osmosis is water crossing a membrane.');
    expect(sent.messages.at(-1).content).toMatch(/^Make 20 flashcards from the attached references\. /);
  });

  it('does not reuse one complete creation\'s validation after opening another', async () => {
    installFetch();
    saveCreations([
      newCreation(
        {
          kind: 'complete',
          count: 20,
          topic: 'old topic',
          setId: null,
          turns: [
            { role: 'user', content: 'old' },
            { role: 'assistant', content: '# Old\n\nNothing usable here.' }
          ]
        },
        { id: 'old', now: 1 }
      )
    ]);
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await connectOpenAi();
    fireEvent.click(screen.getByRole('button', { name: 'New' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Complete study set' }));
    fireEvent.change(screen.getByLabelText('Topic or text'), { target: { value: 'cell structure' } });
    aiReply = '# Cells\n\n- **Mitochondria**: makes ATP\n- **Ribosome**: makes proteins\n- **Nucleus**: holds DNA\n';
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByRole('button', { name: 'Save as set & study' }, { timeout: 5000 })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'old topic' }));

    expect(screen.queryByRole('button', { name: 'Save as set & study' })).toBeNull();
  });

  it('shows the provider\'s error and offers a retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) =>
        String(input).startsWith('https://api.openai.com/')
          ? new Response(JSON.stringify({ error: { message: 'You exceeded your current quota' } }), { status: 429 })
          : fakeResponse({ status: 'ok' })
      )
    );
    history.replaceState(null, '', '/#/create');
    render(<App />);
    await connectOpenAi();
    fireEvent.change(screen.getByLabelText('Topic or text'), { target: { value: 'ATP' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/over your rate limit or credit \(429\)/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

describe('Ask AI', () => {
  it('opens on any screen, attaches the open set, and links answers to screens in the app', async () => {
    const calls = installFetch();
    const id = saveSet(NOTES);
    history.replaceState(null, '', '/#/library');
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
    fireEvent.click(screen.getByRole('button', { name: 'Close Ask AI' }));
    expect(screen.queryByRole('complementary', { name: 'Ask AI' })).toBeNull();
  });
});

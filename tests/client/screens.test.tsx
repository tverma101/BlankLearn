// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import { forgetAllKeys } from '../../src/client/ai/keyStore';
import { dayOf } from '../../src/client/activity';
import { recentIdFor, saveRecent, titleFromMarkdown, upsertRecent } from '../../src/client/recent';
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
function installFetch() {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      if (url.startsWith('https://api.openai.com/')) return sse(aiReply);
      switch (url) {
        case '/api/health':
          return fakeResponse({ status: 'ok' });
        case '/api/generate':
          return fakeResponse(makeGenerateResponse());
        case '/api/cards':
          return fakeResponse({ cards: applyCardEdits(extractCards(body.sourceMarkdown), body.edits) });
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
    const dash = within(screen.getByRole('region', { name: 'dashboard' }));
    const stat = (name: string) => dash.getByText(name, { selector: 'dt' }).nextElementSibling?.textContent;
    expect(stat('today')).toBe('6 / 20');
    expect(stat('streak')).toBe('2 days');
    expect(stat('due now')).toBe('1');
    expect(stat('7-day accuracy')).toBe('80%');
    expect(dash.getByRole('progressbar', { name: 'Daily goal' }).getAttribute('aria-valuenow')).toBe('6');
    expect(dash.getByRole('button', { name: /Review 1 due card/ })).toBeTruthy();
    // The set's row opens the set.
    fireEvent.click(dash.getByRole('button', { name: titleFromMarkdown(NOTES) }));
    await screen.findByLabelText('Blank 1');
    expect(location.hash).toBe(`#/set/${id}`);
  });

  it('opens straight from the address', () => {
    installFetch();
    history.replaceState(null, '', '/#/dashboard');
    render(<App />);
    expect(screen.getByRole('heading', { name: 'dashboard' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Make your first set' })).toBeTruthy();
  });
});

describe('home and library', () => {
  it('keeps the first-visit note until dismissed, and shows returning learners a one-line summary', () => {
    installFetch();
    render(<App />);
    expect(screen.getByRole('note').textContent).toMatch(/saves automatically in this browser/);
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
});

describe('settings', () => {
  it('saves the daily goal, and the dashboard uses it', () => {
    installFetch();
    history.replaceState(null, '', '/#/settings');
    render(<App />);
    fireEvent.change(screen.getByLabelText(/Daily goal/), { target: { value: '35' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(JSON.parse(localStorage.getItem('blanklearn:settings:v1') ?? '{}').dailyGoal).toBe(35);
    fireEvent.click(nav().getByRole('button', { name: 'Dashboard' }));
    expect(screen.getByText('today', { selector: 'dt' }).nextElementSibling?.textContent).toBe('0 / 35');
  });
});

describe('AI chat (bring your own key)', () => {
  it('chats with the learner\'s key, turns a cards reply into a set, and never stores or forwards the key', async () => {
    const calls = installFetch();
    const id = saveSet(NOTES);
    history.replaceState(null, '', '/#/chat');
    render(<App />);
    // No key yet: the composer is off and the setup is shown.
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('OpenAI API key'), { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'Use key' }));
    // With a key the setup folds away and the composer turns on.
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).disabled).toBe(false);
    expect(screen.queryByLabelText('OpenAI API key')).toBeNull();

    fireEvent.change(screen.getByLabelText('notes'), { target: { value: id } });
    aiReply = 'Here:\n```cards\nOsmosis | water crossing a membrane\nPhotosynthesis | light to sugar\n```';
    fireEvent.click(screen.getByRole('button', { name: 'Make flashcards' }));
    expect(await screen.findByText('2 cards')).toBeTruthy();

    const ai = calls.find((c) => c.url.startsWith('https://api.openai.com/'));
    const sent = JSON.parse(String(ai?.init?.body));
    expect((ai?.init?.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
    expect(sent.messages[0].content).toContain('<notes>');
    expect(sent.messages[1].content).toMatch(/^Make flashcards/);

    // The key is nowhere but memory: not in storage, cookies, the address or any request to BlankLearn's server.
    const stored = [...Object.keys(localStorage)].map((k) => localStorage.getItem(k)).join('\n');
    expect(stored).not.toContain(KEY);
    expect(stored).toContain('Make flashcards'); // the conversation itself is kept
    expect(Object.keys(sessionStorage)).toHaveLength(0);
    expect(document.cookie).not.toContain(KEY);
    expect(location.href).not.toContain(KEY);
    for (const c of calls.filter((c) => c.url.startsWith('/api/'))) {
      expect(JSON.stringify(c.init ?? {})).not.toContain(KEY);
    }

    // Adding to the attached set skips cards it already has (the sample defines photosynthesis).
    fireEvent.click(screen.getByRole('button', { name: /^Add to/ }));
    await waitFor(() => expect(loadProgress(id).edits.added?.map((c) => c.term)).toEqual(['Osmosis']));
    expect(screen.getByText(/^Added to/)).toBeTruthy();
  });

  it('turns a cards reply into a new set that opens in flashcards', async () => {
    installFetch();
    history.replaceState(null, '', '/#/chat');
    render(<App />);
    fireEvent.change(screen.getByLabelText('OpenAI API key'), { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'Use key' }));
    aiReply = '```cards\nOsmosis | water crossing a membrane\nDiffusion | spreading from high to low concentration\n```';
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'cards on transport please' } });
    fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('button', { name: 'Study as new set' }));
    await waitFor(() => expect(location.hash).toMatch(/^#\/set\/[0-9a-f]{8}\/flashcards$/));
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
    history.replaceState(null, '', '/#/chat');
    render(<App />);
    fireEvent.change(screen.getByLabelText('OpenAI API key'), { target: { value: KEY } });
    fireEvent.click(screen.getByRole('button', { name: 'Use key' }));
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'What is ATP?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/over your rate limit or credit \(429\)/);
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });
});

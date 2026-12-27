// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import Learn, { isLearnShortcutTarget } from '../../src/client/components/Learn';
import { useStudySet, type StudySetState } from '../../src/client/useStudySet';
import { recentIdFor, saveRecent } from '../../src/client/recent';
import { dueCount, today } from '../../src/client/progress';
import { loadProgress, updateStoredProgress } from '../../src/client/studyStore';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import { droppedEditCounts, extractCards, applyCardEdits } from '../../src/core/facts';
import { learnRound } from '../../src/core/study';
import { makeGenerateResponse } from './fixtures';
import { goToMode, goToSet } from './studyPage';

const NOTES = `${SAMPLE_MARKDOWN}\n`;
const SET_ID = recentIdFor(NOTES);
const CARDS = extractCards(NOTES);

function fakeResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

/** Study endpoints answered by core; `fail` lists endpoints that return this status for now. */
function installFetch(fail: Map<string, number>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { body?: string }) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push(url);
      const status = fail.get(url);
      if (status) return fakeResponse({ status, code: status === 422 ? 'NO_ELIGIBLE_CANDIDATES' : 'UNAVAILABLE', title: 'Unavailable' }, status);
      switch (url) {
        case '/api/health':
          return fakeResponse({ status: 'ok' });
        case '/api/generate':
          return fakeResponse(makeGenerateResponse());
        case '/api/cards':
          return fakeResponse({ cards: extractCards(body.sourceMarkdown) });
        case '/api/learn/round':
          return fakeResponse(learnRound(extractCards(body.sourceMarkdown), { mastery: body.mastery }, body.seed));
        default:
          return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
      }
    }),
  );
  return calls;
}

const count = (calls: string[], url: string) => calls.filter((c) => c === url).length;

async function openSetIn(mode: string) {
  render(<App />);
  fireEvent.change(screen.getByLabelText('Your notes'), { target: { value: NOTES } });
  fireEvent.click(screen.getByRole('button', { name: 'Create set' }));
  await goToMode(mode);
}

beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, '', '/');
  vi.unstubAllGlobals();
});
afterEach(() => cleanup());

describe('retry after a failed first request (#199)', () => {
  it('ignores the first Learn round response after Strict Mode restarts the effect', async () => {
    const pending: Array<(response: Response) => void> = [];
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => pending.push(resolve))));
    render(
      <StrictMode>
        <Learn source={{ sourceMarkdown: NOTES }} cards={CARDS} mastery={{}} onMastery={() => {}} />
      </StrictMode>
    );
    expect(pending).toHaveLength(2);

    const response = (prompt: string) => fakeResponse({
      questions: [{ cardId: CARDS[0]!.id, type: 'written', prompt }], counts: [CARDS.length, 0, 0, 0], done: false
    });
    await act(async () => pending[0]!(response('Superseded question')));
    expect(screen.queryByText('Superseded question')).toBeNull();
    await act(async () => pending[1]!(response('Current question')));
    expect(screen.getByText('Current question')).toBeTruthy();
  });

  it('Learn offers Retry when the first round fails, and Retry asks again', async () => {
    const fail = new Map([['/api/learn/round', 503]]);
    const calls = installFetch(fail);
    render(<Learn source={{ sourceMarkdown: NOTES }} cards={CARDS} mastery={{}} onMastery={() => {}} />);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    expect(screen.getByRole('alert').textContent).toMatch(/problem/);
    expect(count(calls, '/api/learn/round')).toBe(1);

    // A retry that fails again keeps the error and the button.
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(count(calls, '/api/learn/round')).toBe(2);
    expect(screen.getByRole('button', { name: 'Retry' })).toBe(retry);

    fail.clear();
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(count(calls, '/api/learn/round')).toBe(3);
    expect(await screen.findByText(/Pick the term/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    // Focus stays in Learn, where the 1–4 shortcuts work.
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Learn' }));
  });

  it('a failed cards load offers Retry in the open mode and loads the cards in place', async () => {
    const fail = new Map([['/api/cards', 503]]);
    const calls = installFetch(fail);
    await openSetIn('Learn');
    expect(await screen.findByText("Couldn't load cards.")).toBeTruthy();
    const before = count(calls, '/api/cards');

    fail.clear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(count(calls, '/api/cards')).toBe(before + 1);
    // Same set, same mode: Learn starts its first round.
    expect(await screen.findByText(/Pick the term/)).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Learn' })).toBeTruthy();
    expect(screen.queryByText("Couldn't load cards.")).toBeNull();
    // Focus lands on the panel instead of falling to the page body.
    await waitFor(() => expect(document.activeElement?.id).toBe('document-panel'));
  });

  it('a failed cards load says so on the Cards tab, and Retry loads them there', async () => {
    const fail = new Map([['/api/cards', 503]]);
    installFetch(fail);
    await openSetIn('Learn');
    await goToSet();
    expect(await screen.findByText("Couldn't load cards.")).toBeTruthy();
    expect(screen.queryByText('No cards yet.')).toBeNull();
    // What can be done with the set itself is still there.
    expect(screen.getByRole('button', { name: /^More for / })).toBeTruthy();

    fail.clear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(await screen.findByText(CARDS[0]!.definition)).toBeTruthy();
    expect(screen.queryByText("Couldn't load cards.")).toBeNull();
    await waitFor(() => expect(document.activeElement?.id).toBe('document-panel'));
  });

  it.each([422, 413, 400])('notes the server rejects (%i) are not offered a retry', async (status) => {
    installFetch(new Map([['/api/cards', status]]));
    await openSetIn('Flashcards');
    expect(await screen.findByText('No cards yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('Learn shortcuts still work while focus rests on the document panel', () => {
    const panel = document.createElement('main');
    panel.id = 'document-panel';
    panel.tabIndex = -1;
    const region = document.createElement('section');
    document.body.append(panel, region);
    // After a cards retry the panel holds focus into the choice question;
    // keys 1-4 must work from there, as they did from the page body.
    expect(isLearnShortcutTarget(panel, region)).toBe(true);
    panel.remove();
    region.remove();
  });

  it('says nothing about dropped edits from a load the learner has moved on from', async () => {
    const release: Array<(value: Response) => void> = [];
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { release.push(resolve); })));
    const notices: Array<string | null> = [];
    function Probe({ notes }: { notes: string }) {
      useStudySet(SET_ID, notes, (message) => notices.push(message));
      return null;
    }
    const { rerender } = render(<Probe notes={NOTES} />);
    await waitFor(() => expect(release).toHaveLength(1));
    rerender(<Probe notes={`${NOTES}\nMore.\n`} />);
    await waitFor(() => expect(release).toHaveLength(2));
    await act(async () => release[1]!(fakeResponse({ cards: CARDS })));
    await act(async () => release[0]!(fakeResponse({ cards: CARDS, droppedEdits: { changed: 1, added: 0 } })));
    expect(notices).toEqual([null]);
  });

  it('reports dropped edits once and clears the report when a clean load follows', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: { body?: string }) => {
        const url = String(input);
        const body = init?.body ? JSON.parse(init.body) : undefined;
        if (url === '/api/cards') {
          const droppedEdits = droppedEditCounts(extractCards(body.sourceMarkdown), body.edits);
          const cards = applyCardEdits(extractCards(body.sourceMarkdown), body.edits);
          return fakeResponse(droppedEdits.changed || droppedEdits.added ? { cards, droppedEdits } : { cards });
        }
        return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
      })
    );
    // A saved added card duplicating an extracted card can never be applied.
    updateStoredProgress(SET_ID, (p) => ({
      ...p,
      edits: { added: [{ term: CARDS[0]!.term, definition: CARDS[0]!.definition }] }
    }));
    const notices: Array<string | null> = [];
    let study: StudySetState | null = null;
    function Probe() {
      study = useStudySet(SET_ID, NOTES, (message) => notices.push(message));
      return null;
    }
    render(<Probe />);
    await waitFor(() => expect(notices[0]).toMatch(/saved card edits couldn't be applied/));
    // Fixing the edit reloads the cards clean: the report must clear, so the
    // learner is not left with a stale warning that never goes away.
    await act(async () => {
      study!.updateProgress((p) => ({ ...p, edits: {} }));
    });
    await waitFor(() => expect(notices[notices.length - 1]).toBeNull());
  });

  it('waitForCards waits for a retry in flight instead of returning no cards', async () => {
    const fail = new Map([['/api/cards', 503]]);
    installFetch(fail);
    let study: StudySetState | null = null;
    function Probe() {
      study = useStudySet(SET_ID, NOTES);
      return null;
    }
    render(<Probe />);
    await waitFor(() => expect(study!.retryCards).toBeTruthy());
    fail.clear();
    // Hold the retried request open so waitForCards is asked mid-retry.
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const answer = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementationOnce(async (...args) => {
      await gate;
      return answer(...args);
    });
    act(() => study!.retryCards!());
    await waitFor(() => expect(study!.cardsRetrying).toBe(true));
    const waited = study!.waitForCards();
    await act(async () => release());
    expect(await waited).toHaveLength(CARDS.length);
  });

  it('preserves progress when a different 422 error is returned', async () => {
    const cardId = CARDS[0]!.id;
    updateStoredProgress(SET_ID, (p) => ({ ...p, cardCount: CARDS.length, starred: [cardId] }));
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse({ status: 422, code: 'UNAVAILABLE', title: 'Unavailable' }, 422)));
    let study: StudySetState | null = null;
    function Probe() { study = useStudySet(SET_ID, NOTES); return null; }
    render(<Probe />);
    await waitFor(() => expect(study!.cardsError).not.toBeNull());
    expect(loadProgress(SET_ID).starred).toEqual([cardId]);
  });

  it.each([
    { later: 'the same cards', notes: NOTES, kept: true },
    { later: 'different cards', notes: '# New notes\n\n- **Mitochondrion**: Produces ATP.\n', kept: false }
  ])('clears the due count when the saved notes make no cards, then settles the history once they make $later', async ({ notes, kept }) => {
    const prose = 'Just some prose with nothing to make cards from.\n';
    saveRecent([{ id: SET_ID, title: 'Notes', sourceMarkdown: prose, difficulty: 50, blankCount: 1, updatedAt: 1, score: null }]);
    const failures = new Map([['/api/cards', 422]]);
    installFetch(failures);
    const cardId = CARDS[0]!.id;
    const review = { [cardId]: { box: 1 as const, due: 1, seen: 1, misses: 1 } };
    updateStoredProgress(SET_ID, (p) => ({ ...p, cardCount: CARDS.length, starred: [cardId], review }));
    expect(dueCount(loadProgress(SET_ID), today())).toBe(1);
    let study: StudySetState | null = null;
    function Probe({ source }: { source: string }) { study = useStudySet(SET_ID, source); return null; }
    const { rerender } = render(<Probe source={prose} />);
    await waitFor(() => expect(study!.cardsError).toMatch(/No cards could be made/));
    expect(study!.progress).toMatchObject({ cardCount: 0, starred: [cardId], review });
    expect(dueCount(loadProgress(SET_ID), today())).toBe(0);
    failures.clear();
    rerender(<Probe source={notes} />);
    await waitFor(() => expect(study!.cards?.length).toBeGreaterThan(0));
    expect(loadProgress(SET_ID)).toMatchObject(kept ? { starred: [cardId], review } : { starred: [], review: {} });
    expect(dueCount(loadProgress(SET_ID), today())).toBe(kept ? 1 : 0);
  });

  it('does not clear newer edits and stars on a stale no-cards response', async () => {
    saveRecent([{ id: SET_ID, title: 'Notes', sourceMarkdown: NOTES, difficulty: 50, blankCount: 1, updatedAt: 1, score: null }]);
    let release: (value: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { release = resolve; })));
    let study: StudySetState | null = null;
    function Probe() { study = useStudySet(SET_ID, NOTES); return null; }
    render(<Probe />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const added = { term: 'Added term', definition: 'Added definition' };
    const addedId = applyCardEdits(CARDS, { added: [added] }).find((card) => card.term === added.term)!.id;
    updateStoredProgress(SET_ID, (p) => ({ ...p, edits: { added: [added] }, starred: [addedId] }));
    await act(async () => release(fakeResponse({ status: 422, code: 'NO_ELIGIBLE_CANDIDATES' }, 422)));
    await waitFor(() => expect(study!.cardsError).not.toBeNull());
    expect(loadProgress(SET_ID)).toMatchObject({ starred: [addedId], edits: { added: [added] } });
  });

  it('does not clear newer progress when notes changed during an older 422 request', async () => {
    const initial = { id: SET_ID, title: 'Notes', sourceMarkdown: NOTES, difficulty: 50, blankCount: 1, updatedAt: 1, score: null };
    saveRecent([initial]);
    let release: (value: Response) => void = () => {};
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { release = resolve; })));
    let study: StudySetState | null = null;
    function Probe() { study = useStudySet(SET_ID, NOTES); return null; }
    render(<Probe />);
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const newNotes = '# New notes\n\n- **Mitochondrion**: Produces ATP.\n';
    saveRecent([{ ...initial, sourceMarkdown: newNotes, updatedAt: 2 }]);
    const cardId = extractCards(newNotes)[0]!.id;
    const review = { [cardId]: { box: 1 as const, due: 1, seen: 1, misses: 1 } };
    updateStoredProgress(SET_ID, (p) => ({ ...p, starred: [cardId], review }));
    await act(async () => release(fakeResponse({ status: 422, code: 'NO_ELIGIBLE_CANDIDATES' }, 422)));
    await waitFor(() => expect(study!.cardsError).not.toBeNull());
    expect(loadProgress(SET_ID)).toMatchObject({ starred: [cardId], review });
  });

  it('keeps stored review rows until a successful card load can reconcile them', async () => {
    const failures = new Map([['/api/cards', 422]]);
    installFetch(failures);
    const cardId = CARDS[0]!.id;
    updateStoredProgress(SET_ID, (p) => ({
      ...p,
      cardCount: CARDS.length,
      starred: [cardId],
      review: { [cardId]: { box: 1, due: 1, seen: 1, misses: 1 } }
    }));
    let study: StudySetState | null = null;
    function Probe({ notes }: { notes: string }) {
      study = useStudySet(SET_ID, notes);
      return null;
    }
    const { rerender } = render(<Probe notes={NOTES} />);
    await waitFor(() => expect(study!.cardsError).toMatch(/No cards could be made/));
    expect(loadProgress(SET_ID)).toMatchObject({ cardCount: CARDS.length, starred: [cardId], review: { [cardId]: { box: 1, due: 1, seen: 1, misses: 1 } } });
    failures.clear();
    const updated = '# New notes\n\n- **Mitochondrion**: Produces ATP.\n';
    rerender(<Probe notes={updated} />);
    await waitFor(() => expect(study!.cards?.map((c) => c.id)).toEqual(extractCards(updated).map((c) => c.id)));
    expect(loadProgress(SET_ID)).toMatchObject({ cardCount: 1, starred: [], review: {} });
  });
});

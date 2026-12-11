// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Review, { type ReviewSet } from '../../src/client/components/Review';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';
import { loadProgress, updateStoredProgress } from '../../src/client/studyStore';
import { today } from '../../src/client/progress';
import { extractCards } from '../../src/core/facts';

const NOTES = `${SAMPLE_MARKDOWN}\n`;
const CARDS = extractCards(NOTES);
const SET_A: ReviewSet = { id: 'set-a', title: 'Set A', sourceMarkdown: NOTES };
// Same cards, different notes, so the fake server can fail one set only.
const SET_B: ReviewSet = { id: 'set-b', title: 'Set B', sourceMarkdown: `${NOTES}\nSet B.\n` };

function fakeResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

/** /api/cards fails with 503 for the sets named in `down`. */
function installCardsFetch(down: Set<string>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: { body?: string }) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(init.body) : undefined;
      calls.push(url);
      if (url !== '/api/cards') return fakeResponse({ status: 404, code: 'NOT_FOUND' }, 404);
      const set = body.sourceMarkdown === SET_B.sourceMarkdown ? SET_B.id : SET_A.id;
      if (down.has(set)) return fakeResponse({ status: 503, code: 'UNAVAILABLE', title: 'Unavailable' }, 503);
      return fakeResponse({ cards: extractCards(body.sourceMarkdown) });
    }),
  );
  return calls;
}

/** One card due today in each set. */
function makeDue(set: ReviewSet, cardIndex: number) {
  updateStoredProgress(set.id, (p) => ({ ...p, review: { [CARDS[cardIndex]!.id]: { box: 2, due: 0, seen: 2, misses: 0 } } }));
}

const renderReview = (sets: ReviewSet[]) => render(<Review sets={sets} onExit={() => {}} onOpenSet={() => {}} />);

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});
afterEach(() => cleanup());

describe('review loading (#198)', () => {
  it('shows an error with Retry, not "Nothing due", when the cards request fails', async () => {
    makeDue(SET_A, 0);
    const down = new Set([SET_A.id]);
    const calls = installCardsFetch(down);
    renderReview([SET_A]);
    expect(await screen.findByText("Couldn't load your review cards.")).toBeTruthy();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByText(/Nothing due/)).toBeNull();
    expect(screen.queryByText(/Next review/)).toBeNull();
    // The failed set's card stays due.
    expect(loadProgress(SET_A.id).review[CARDS[0]!.id]?.due).toBe(0);

    down.clear();
    const before = calls.length;
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(await screen.findByText(/1 \/ 1 · Type the term/)).toBeTruthy();
    expect(calls.length).toBeGreaterThan(before);
  });

  it('keeps the cards that loaded, flags the sets that did not, and adds them after Retry', async () => {
    makeDue(SET_A, 0);
    makeDue(SET_B, 1);
    const down = new Set([SET_B.id]);
    installCardsFetch(down);
    renderReview([SET_A, SET_B]);
    expect(await screen.findByText(/1 \/ 1 · Type the term/)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain("Some sets couldn't load.");

    // A retry that fails again keeps the notice.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(screen.getByText("Some sets couldn't load.")).toBeTruthy();
    expect(screen.getByText(/1 \/ 1 · Type the term/)).toBeTruthy();

    down.clear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(await screen.findByText(/1 \/ 2 · Type the term/)).toBeTruthy();
    expect(screen.queryByText("Some sets couldn't load.")).toBeNull();
    // Focus goes back to the answer, not the page body.
    expect(document.activeElement?.classList.contains('learn-input')).toBe(true);
  });

  it('adds a recovered set after the sitting ends without saving the first cards twice', async () => {
    makeDue(SET_A, 0);
    makeDue(SET_B, 1);
    const down = new Set([SET_B.id]);
    installCardsFetch(down);
    renderReview([SET_A, SET_B]);
    expect(await screen.findByText(/1 \/ 1 · Type the term/)).toBeTruthy();
    // Skipping a card is checked on the server; stub that one answer.
    vi.mocked(fetch).mockImplementationOnce(async () =>
      fakeResponse({ correct: false, close: false, expected: 'x', context: '', state: { mastery: {} } }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: "Don't know" }));
    });
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }));
    expect(await screen.findByText('Review done: 0 of 1 right.')).toBeTruthy();
    expect(screen.queryByText(/Nothing due/)).toBeNull();
    expect(loadProgress(SET_A.id).attempts).toHaveLength(1);

    down.clear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(await screen.findByText(/2 \/ 2 · Type the term/)).toBeTruthy();
    expect(loadProgress(SET_A.id).attempts).toHaveLength(1);
    expect(document.activeElement?.classList.contains('learn-input')).toBe(true);
  });

  it('keeps focus on the done screen when a retry adds no cards', async () => {
    makeDue(SET_A, 0);
    makeDue(SET_B, 1);
    const down = new Set([SET_B.id]);
    installCardsFetch(down);
    renderReview([SET_A, SET_B]);
    expect(await screen.findByText(/1 \/ 1 · Type the term/)).toBeTruthy();
    vi.mocked(fetch).mockImplementationOnce(async () =>
      fakeResponse({ correct: false, close: false, expected: 'x', context: '', state: { mastery: {} } }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: "Don't know" }));
    });
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }));
    expect(await screen.findByText('Review done: 0 of 1 right.')).toBeTruthy();
    // Set B's card was reviewed elsewhere meanwhile, so the retry adds nothing.
    updateStoredProgress(SET_B.id, (p) => ({ ...p, review: { [CARDS[1]!.id]: { box: 3, due: 1e9, seen: 3, misses: 0 } } }));
    down.clear();
    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(screen.queryByText("Some sets couldn't load.")).toBeNull();
    expect(document.activeElement?.tagName).toBe('BUTTON');
    expect(document.activeElement).not.toBe(document.body);
  });

  it('schedules answers against today when the sitting crosses midnight', async () => {
    const entry = { box: 2 as const, due: 0, seen: 2, misses: 0 };
    updateStoredProgress(SET_A.id, (p) => ({ ...p, review: { [CARDS[0]!.id]: entry, [CARDS[1]!.id]: entry } }));
    installCardsFetch(new Set());
    const beforeMidnight = new Date(2026, 0, 10, 23, 59).getTime();
    const afterMidnight = new Date(2026, 0, 11, 0, 1).getTime();
    const now = vi.spyOn(Date, 'now').mockReturnValue(beforeMidnight);
    const skip = () =>
      vi.mocked(fetch).mockImplementationOnce(async () =>
        fakeResponse({ correct: false, close: false, expected: 'x', context: '', state: { mastery: {} } })
      );
    try {
      renderReview([SET_A]);
      expect(await screen.findByText(/1 \/ 2 · Type the term/)).toBeTruthy();
      skip();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: "Don't know" }));
      });
      fireEvent.click(await screen.findByRole('button', { name: /Continue/ }));
      expect(await screen.findByText(/2 \/ 2 · Type the term/)).toBeTruthy();
      now.mockReturnValue(afterMidnight);
      skip();
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: "Don't know" }));
      });
    } finally {
      now.mockRestore();
    }
    const review = loadProgress(SET_A.id).review;
    expect(review[CARDS[0]!.id]?.due).toBe(today(beforeMidnight) + 1);
    expect(review[CARDS[1]!.id]?.due).toBe(today(afterMidnight) + 1);
  });

  it('still says nothing is due when every request succeeds', async () => {
    installCardsFetch(new Set());
    renderReview([SET_A]);
    expect(await screen.findByText('Nothing due today.')).toBeTruthy();
    expect(screen.queryByText("Couldn't load your review cards.")).toBeNull();
  });
});

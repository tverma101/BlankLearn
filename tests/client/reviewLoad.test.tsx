// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Review, { type ReviewSet } from '../../src/client/components/Review';
import { FEEDBACK_MARKDOWN as SAMPLE_MARKDOWN } from '../fixtures/feedbackNotes';
import { clearProgress, loadProgress, updateStoredProgress } from '../../src/client/studyStore';
import { dueCount, today } from '../../src/client/progress';
import { createQuiz, dueQuizQuestions, quizStore, recordQuizOutcomes, type Quiz } from '../../src/client/quizzes';
import { saveRecent } from '../../src/client/recent';
import { extractCards } from '../../src/core/facts';
import { scheduleReview } from '../../src/core/review';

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

const renderReview = (sets: ReviewSet[], extra: { quizzes?: readonly Quiz[]; onAsk?: (q: string, c?: unknown) => void } = {}) =>
  render(<Review sets={sets} quizzes={extra.quizzes ?? []} onExit={() => {}} onOpenSet={() => {}} onAsk={extra.onAsk as never} />);

/** A quiz whose first question was missed yesterday, so it is due today. */
function makeDueQuiz(day: number) {
  const quiz = createQuiz({
    title: 'Cells quiz',
    questions: [
      { prompt: 'Which organelle makes ATP?', choices: ['Nucleus', 'Mitochondria', 'Ribosome'], answer: 1, why: 'Mitochondria make ATP.' },
      { prompt: 'Where is DNA held?', choices: ['Nucleus', 'Golgi'], answer: 0, why: '' }
    ]
  })!;
  recordQuizOutcomes(quiz.id, [{ question: 0, correct: false }], day, 100);
  return quiz;
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('pending review answers', () => {
  it('does not recreate progress after leaving Review and deleting the set', async () => {
    makeDue(SET_A, 0);
    installCardsFetch(new Set());
    const view = renderReview([SET_A]);
    await screen.findByText(/1 \/ 1 · Type the term/);
    let respond!: (value: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((resolve) => { respond = resolve; }));
    fireEvent.click(screen.getByRole('button', { name: "Don't know" }));
    expect(respond).toBeTypeOf('function');
    view.unmount();
    clearProgress(SET_A.id);
    await act(async () => respond(fakeResponse({ correct: false, close: false, expected: 'x', context: '', state: { mastery: {} } })));
    expect(loadProgress(SET_A.id).review).toEqual({});
  });

  it('cannot advance while a correction of the current card is still being checked', async () => {
    makeDue(SET_A, 0);
    makeDue(SET_B, 1);
    installCardsFetch(new Set());
    renderReview([SET_A, SET_B]);
    await screen.findByText(/1 \/ 2 · Type the term/);
    vi.mocked(fetch).mockImplementationOnce(async () => fakeResponse({ correct: false, close: false, expected: 'x', context: '', state: { mastery: {} } }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'my answer' } });
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    const correct = await screen.findByRole('button', { name: 'I was right' });
    let respond!: (value: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise<Response>((resolve) => { respond = resolve; }));
    fireEvent.click(correct);
    const next = screen.getByRole<HTMLButtonElement>('button', { name: /Continue/ });
    expect(next.disabled).toBe(true);
    fireEvent.click(next);
    expect(screen.getByText(/1 \/ 2 · Type the term/)).toBeTruthy();
    await act(async () => respond(fakeResponse({ correct: true, close: false, expected: 'x', context: '', state: { mastery: {} } })));
    expect(next.disabled).toBe(false);
    fireEvent.click(next);
    expect(await screen.findByText(/2 \/ 2 · Type the term/)).toBeTruthy();
    expect(screen.queryByText('Marked right.')).toBeNull();
  });
});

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
    expect(document.activeElement?.classList.contains('play-input')).toBe(true);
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
    expect(await screen.findByText('Review done.')).toBeTruthy();
    expect(screen.getByText('0/1')).toBeTruthy();
    expect(screen.queryByText(/Nothing due/)).toBeNull();
    expect(loadProgress(SET_A.id).attempts).toHaveLength(1);

    down.clear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });
    expect(await screen.findByText(/2 \/ 2 · Type the term/)).toBeTruthy();
    expect(loadProgress(SET_A.id).attempts).toHaveLength(1);
    expect(document.activeElement?.classList.contains('play-input')).toBe(true);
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
    expect(await screen.findByText('Review done.')).toBeTruthy();
    expect(screen.getByText('0/1')).toBeTruthy();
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
    expect(await screen.findByText(/^(Nothing to review yet|All caught up)\.$/)).toBeTruthy();
    expect(screen.queryByText("Couldn't load your review cards.")).toBeNull();
  });
});

describe('review quiz questions (#281)', () => {
  it('mixes a due quiz question into review, and a right answer moves it out', async () => {
    const day = today();
    const quiz = makeDueQuiz(day - 1);
    installCardsFetch(new Set());
    renderReview([SET_A], { quizzes: quizStore.all() });
    expect(await screen.findByText('Which organelle makes ATP?')).toBeTruthy();
    expect(screen.getByText(/Choose the right answer/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Mitochondria/ }));
    expect(screen.getByText(/Right\./)).toBeTruthy();
    expect(quizStore.get(quiz.id)?.review?.['0']).toEqual({
      box: 2,
      due: day + 2,
      seen: 2,
      misses: 1,
      fsrs: expect.objectContaining({ due: day + 2, reviews: 2 })
    });
    expect(dueQuizQuestions(quizStore.all(), day)).toEqual([]);
    // The never-missed second question was never enrolled.
    expect(quizStore.get(quiz.id)?.review?.['1']).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }));
    expect(await screen.findByText('Review done.')).toBeTruthy();
    expect(screen.getByText('1/1')).toBeTruthy();
  });

  it('sends a quiz question missed in review to tomorrow again', async () => {
    const day = today();
    const quiz = makeDueQuiz(day - 1);
    const onAsk = vi.fn();
    installCardsFetch(new Set());
    renderReview([SET_A], { quizzes: quizStore.all(), onAsk });
    expect(await screen.findByText('Which organelle makes ATP?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Nucleus/ }));
    expect(screen.getByText(/was the right answer/)).toBeTruthy();
    expect(quizStore.get(quiz.id)?.review?.['0']).toEqual({
      box: 1,
      due: day + 1,
      seen: 2,
      misses: 2,
      fsrs: expect.objectContaining({ due: day + 1, reviews: 2, lapses: 1 })
    });
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }));
    expect(await screen.findByText('Review done.')).toBeTruthy();
    expect(screen.getByText('0/1')).toBeTruthy();
    expect(document.querySelector('.play-missed')?.textContent).toContain('Mitochondria');
    fireEvent.click(screen.getByRole('button', { name: 'Ask AI about these' }));
    expect(onAsk).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ text: expect.stringContaining('Which organelle makes ATP?') }));
  });

  it('renders quiz Markdown in review, as the quiz page does', async () => {
    const day = today();
    const quiz = createQuiz({
      title: 'Rich quiz',
      questions: [
        {
          prompt: 'Which organelle makes `ATP`?',
          choices: ['**Nucleus**', '**Mitochondria**'],
          answer: 1,
          why: '**Mitochondria** make ATP.'
        }
      ]
    })!;
    recordQuizOutcomes(quiz.id, [{ question: 0, correct: false }], day - 1, 100);
    installCardsFetch(new Set());
    renderReview([SET_A], { quizzes: quizStore.all() });
    const prompt = await screen.findByText(/Which organelle makes/);
    expect(prompt.textContent).toBe('Which organelle makes ATP?');
    fireEvent.click(screen.getByRole('button', { name: /Nucleus/ }));
    expect(screen.getByText(/was the right answer/)).toBeTruthy();
    expect(document.querySelector('.learn-pick.is-right .learn-pick-text')?.textContent).toBe('Mitochondria');
    expect(document.querySelector('.play-verdict')?.textContent).not.toContain('**');
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }));
    expect(await screen.findByText('Review done.')).toBeTruthy();
    expect(screen.getByText('0/1')).toBeTruthy();
    expect(document.querySelector('.play-missed')?.textContent).not.toContain('**');
  });

  it('interleaves due quiz questions with due cards in one sitting', async () => {
    const day = today();
    const quiz = makeDueQuiz(day - 1);
    makeDue(SET_A, 0);
    installCardsFetch(new Set());
    renderReview([SET_A], { quizzes: quizStore.all() });
    // The card, due long ago, comes first; skipping it is checked on the server.
    expect(await screen.findByText(/1 \/ 2 · Type the term/)).toBeTruthy();
    vi.mocked(fetch).mockImplementationOnce(async () =>
      fakeResponse({ correct: false, close: false, expected: 'x', context: '', state: { mastery: {} } }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: "Don't know" }));
    });
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }));
    expect(await screen.findByText('Which organelle makes ATP?')).toBeTruthy();
    expect(screen.getByText(/2 \/ 2 · Choose the right answer/)).toBeTruthy();
  });

  it('names tomorrow when only a quiz question comes due then', async () => {
    const quiz = makeDueQuiz(today());
    installCardsFetch(new Set());
    renderReview([SET_A], { quizzes: quizStore.all() });
    expect(await screen.findByText(/Your next review is tomorrow\./)).toBeTruthy();
    expect(screen.queryByText('Which organelle makes ATP?')).toBeNull();
  });

  it('leaves a deleted quiz out of review', async () => {
    const quiz = makeDueQuiz(today() - 1);
    quizStore.remove(quiz.id);
    installCardsFetch(new Set());
    renderReview([SET_A], { quizzes: quizStore.all() });
    expect(await screen.findByText(/^(Nothing to review yet|All caught up)\.$/)).toBeTruthy();
    expect(screen.queryByText('Which organelle makes ATP?')).toBeNull();
  });
});

describe('review quiz shuffle, keys and override', () => {
  // createQuiz makes its id with crypto.getRandomValues (collection.ts newId),
  // never Math.random, so mocking random here only pins the sitting's shuffle
  // seed to 0 (the mock must be installed before rendering, when the seed is
  // dealt; afterEach's restoreAllMocks cleans it up). With seed 0, permFor
  // deals question 0's three choices as [1, 2, 0]: display order
  // Mitochondria, Ribosome, Nucleus.
  function renderSeededQuiz() {
    const day = today();
    const quiz = makeDueQuiz(day - 1);
    installCardsFetch(new Set());
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const listen = vi.spyOn(window, 'addEventListener');
    renderReview([SET_A], { quizzes: quizStore.all() });
    return { day, quiz, listen };
  }

  /**
   * `findByText` resolves when the prompt is committed, before React flushes the
   * passive effect that installs the window key handler, so a key fired in that
   * gap is silently ignored. Wait for the listener itself: this fails if it is
   * never attached instead of racing it with a fixed delay.
   */
  async function waitForKeyHandler(listen: { mock: { calls: unknown[][] }; mockRestore: () => void }) {
    await waitFor(() => expect(listen.mock.calls.some(([type]) => type === 'keydown')).toBe(true));
    listen.mockRestore();
  }

  it('deals quiz choices shuffled for the sitting, not in stored order', async () => {
    renderSeededQuiz();
    expect(await screen.findByText('Which organelle makes ATP?')).toBeTruthy();
    const displayed = [...document.querySelectorAll('.learn-pick-text')].map((el) => el.textContent);
    expect(displayed).not.toEqual(['Nucleus', 'Mitochondria', 'Ribosome']);
    expect(displayed).toEqual(['Mitochondria', 'Ribosome', 'Nucleus']);
    // The letter hints follow the display positions.
    const letters = [...document.querySelectorAll('.learn-pick kbd')].map((el) => el.textContent);
    expect(letters).toEqual(['A', 'B', 'C']);
  });

  it('records a right answer clicked wherever it was shuffled to', async () => {
    const { day, quiz } = renderSeededQuiz();
    expect(await screen.findByText('Which organelle makes ATP?')).toBeTruthy();
    // Mitochondria is displayed first with seed 0, not second as stored.
    fireEvent.click(screen.getByRole('button', { name: /Mitochondria/ }));
    expect(screen.getByText(/Right\./)).toBeTruthy();
    expect(quizStore.get(quiz.id)?.review?.['0']).toEqual({
      box: 2,
      due: day + 2,
      seen: 2,
      misses: 1,
      fsrs: expect.objectContaining({ due: day + 2, reviews: 2 })
    });
    expect(dueQuizQuestions(quizStore.all(), day)).toEqual([]);
  });

  it('answers the displayed first choice with the 1 key', async () => {
    const { day, quiz, listen } = renderSeededQuiz();
    expect(await screen.findByText('Which organelle makes ATP?')).toBeTruthy();
    await waitForKeyHandler(listen);
    fireEvent.keyDown(window, { key: '1' });
    // Display position 0 holds original choice 1 (Mitochondria), the right answer.
    expect(screen.getByText(/Right\./)).toBeTruthy();
    expect(quizStore.get(quiz.id)?.review?.['0']).toEqual({
      box: 2,
      due: day + 2,
      seen: 2,
      misses: 1,
      fsrs: expect.objectContaining({ due: day + 2, reviews: 2 })
    });
  });

  it('answers with letter keys by display position', async () => {
    const { day, quiz, listen } = renderSeededQuiz();
    expect(await screen.findByText('Which organelle makes ATP?')).toBeTruthy();
    await waitForKeyHandler(listen);
    fireEvent.keyDown(window, { key: 'c' });
    // Display position 2 holds original choice 0 (Nucleus), a wrong answer.
    expect(screen.getByText(/was the right answer/)).toBeTruthy();
    expect(document.querySelector('.learn-pick.is-wrong .learn-pick-text')?.textContent).toBe('Nucleus');
    expect(quizStore.get(quiz.id)?.review?.['0']).toEqual({
      box: 1,
      due: day + 1,
      seen: 2,
      misses: 2,
      fsrs: expect.objectContaining({ due: day + 1, reviews: 2, lapses: 1 })
    });
  });

  it('advances with Enter only once the feedback is showing', async () => {
    const day = today();
    makeDueQuiz(day - 1);
    installCardsFetch(new Set());
    const listen = vi.spyOn(window, 'addEventListener');
    renderReview([SET_A], { quizzes: quizStore.all() });
    expect(await screen.findByText('Which organelle makes ATP?')).toBeTruthy();
    await waitForKeyHandler(listen);
    // Nothing to continue from yet: Enter does not end the question.
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull();
    expect(screen.getByText('Which organelle makes ATP?')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Mitochondria/ }));
    expect(screen.getByRole('button', { name: /Continue/ })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText('Review done.')).toBeTruthy();
    expect(screen.getByText('1/1')).toBeTruthy();
  });

  it('ignores keys in inputs and with a modifier held, even in a mixed sitting', async () => {
    const day = today();
    makeDueQuiz(day - 1);
    makeDue(SET_A, 0);
    installCardsFetch(new Set());
    const listen = vi.spyOn(window, 'addEventListener');
    renderReview([SET_A], { quizzes: quizStore.all() });
    // The card, due long ago, comes first; keys pressed in its input are the learner's typing.
    expect(await screen.findByText(/1 \/ 2 · Type the term/)).toBeTruthy();
    fireEvent.keyDown(screen.getByRole('textbox'), { key: '1' });
    vi.mocked(fetch).mockImplementationOnce(async () =>
      fakeResponse({ correct: false, close: false, expected: 'x', context: '', state: { mastery: {} } }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: "Don't know" }));
    });
    fireEvent.click(await screen.findByRole('button', { name: /Continue/ }));

    expect(await screen.findByText('Which organelle makes ATP?')).toBeTruthy();
    await waitForKeyHandler(listen);
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull();
    // A held modifier (browser shortcuts) must not answer.
    fireEvent.keyDown(window, { key: '1', ctrlKey: true });
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull();
    // Nor keys typed into another input on the page, like the Ask AI chat box.
    const chatBox = document.createElement('input');
    document.body.appendChild(chatBox);
    fireEvent.keyDown(chatBox, { key: '1' });
    chatBox.remove();
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull();
    // The plain key still answers.
    fireEvent.keyDown(window, { key: '1' });
    expect(screen.getByRole('button', { name: /Continue/ })).toBeTruthy();
  });

  it('does not offer "I was right" on a card answered from choices', async () => {
    const card = { ...CARDS[0]!, term: 'Which of these makes ATP?', definition: 'Mitochondria', quiz: { choices: ['Nucleus', 'Mitochondria'], answer: 1, why: '' } };
    makeDue(SET_A, 0);
    vi.stubGlobal('fetch', vi.fn(async (input: unknown) => String(input) === '/api/cards'
      ? fakeResponse({ cards: [card] })
      : fakeResponse({ correct: false, close: false, expected: 'Mitochondria', context: '', state: { mastery: {} } })));
    renderReview([SET_A]);
    fireEvent.click(await screen.findByRole('button', { name: /Nucleus/ }));
    expect(await screen.findByText(/was the right answer/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'I was right' })).toBeNull();
  });

  it('marks a wrong quiz answer right with "I was right", as if the answer had been right', async () => {
    const day = today();
    const quiz = makeDueQuiz(day - 1);
    const before = quizStore.get(quiz.id)?.review?.['0']!;
    installCardsFetch(new Set());
    renderReview([SET_A], { quizzes: quizStore.all() });
    expect(await screen.findByText('Which organelle makes ATP?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Nucleus/ }));
    expect(screen.getByText(/was the right answer/)).toBeTruthy();
    expect(quizStore.get(quiz.id)?.review?.['0']).toEqual({
      box: 1,
      due: day + 1,
      seen: 2,
      misses: 2,
      fsrs: expect.objectContaining({ due: day + 1, reviews: 2, lapses: 1 })
    });

    fireEvent.click(screen.getByRole('button', { name: 'I was right' }));
    expect(screen.getByText('Marked right.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'I was right' })).toBeNull();
    // The miss is replaced, not stacked: exactly one scheduling from the pre-answer snapshot.
    expect(quizStore.get(quiz.id)?.review?.['0']).toEqual(scheduleReview(before, 'correct', day));
    expect(quizStore.get(quiz.id)?.review?.['0']).toEqual({
      box: 2,
      due: day + 2,
      seen: 2,
      misses: 1,
      fsrs: expect.objectContaining({ due: day + 2, reviews: 2 })
    });
    expect(dueQuizQuestions(quizStore.all(), day)).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: /Continue/ }));
    expect(await screen.findByText('Review done.')).toBeTruthy();
    expect(screen.getByText('1/1')).toBeTruthy();
  });

  it('preserves due rows when a different 422 rejects a valid card load', async () => {
    makeDue(SET_A, 0);
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse({ status: 422, code: 'UNAVAILABLE', title: 'Unavailable' }, 422)));
    renderReview([SET_A]);
    expect(await screen.findByText("Couldn't load your review cards.")).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(loadProgress(SET_A.id).review[CARDS[0]!.id]?.due).toBe(0);
  });

  it('preserves newer due rows after a deferred no-cards response', async () => {
    const old: ReviewSet = { id: 'set-prose', title: 'Prose', sourceMarkdown: 'Old prose without facts.\n' };
    makeDue(old, 0);
    let release!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>((resolve) => { release = resolve; })));
    const view = renderReview([old]);
    await waitFor(() => expect(release).toBeTypeOf('function'));
    const updated: ReviewSet = { ...old, sourceMarkdown: '# New notes\n\n- **Mitochondrion**: Produces ATP.\n' };
    saveRecent([{ ...updated, difficulty: 50, blankCount: 1, updatedAt: 2, score: null }]);
    const added = extractCards(updated.sourceMarkdown)[0]!;
    const row = { box: 2 as const, due: today() - 1, seen: 2, misses: 0 };
    updateStoredProgress(old.id, (p) => ({ ...p, review: { ...p.review, [added.id]: row }, starred: [added.id] }));
    await act(async () => release(fakeResponse({ status: 422, code: 'NO_ELIGIBLE_CANDIDATES' }, 422)));
    expect(await screen.findByText("Couldn't load your review cards.")).toBeTruthy();
    expect(loadProgress(old.id)).toMatchObject({ review: { [added.id]: row }, starred: [added.id] });
    vi.mocked(fetch).mockImplementation(async () => fakeResponse({ cards: [added] }));
    view.rerender(<Review sets={[updated]} quizzes={[]} onExit={() => {}} onOpenSet={() => {}} />);
    if (screen.queryByRole('button', { name: 'Retry' })) fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText(/1 \/ 1 · Type the term/);
    expect(loadProgress(old.id).review[CARDS[0]!.id]).toBeUndefined();
    expect(loadProgress(old.id)).toMatchObject({ review: { [added.id]: row }, starred: [added.id] });
  });

  it('has nothing due when the saved notes make no cards, and keeps the history', async () => {
    const prose: ReviewSet = { id: 'set-prose', title: 'Prose', sourceMarkdown: 'Just some prose with nothing to make cards from.\n' };
    saveRecent([{ ...prose, difficulty: 50, blankCount: 1, updatedAt: 1, score: null }]);
    makeDue(prose, 0);
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse({ status: 422, code: 'NO_ELIGIBLE_CANDIDATES' }, 422)));
    renderReview([prose]);
    expect(await screen.findByText(/^(Nothing to review yet|All caught up)\.$/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(dueCount(loadProgress(prose.id), today())).toBe(0);
    expect(loadProgress(prose.id).review[CARDS[0]!.id]?.due).toBe(0);
  });

  it('keeps due rows and offers recovery when no saved notes confirm a no-cards response', async () => {
    const prose: ReviewSet = { id: 'set-prose', title: 'Prose', sourceMarkdown: 'Just some prose with nothing to make cards from.\n' };
    makeDue(prose, 0);
    vi.stubGlobal('fetch', vi.fn(async () => fakeResponse({ status: 422, code: 'NO_ELIGIBLE_CANDIDATES' }, 422)));
    renderReview([prose]);
    expect(await screen.findByText("Couldn't load your review cards.")).toBeTruthy();
    expect(screen.getByText(/Check your notes and connection/)).toBeTruthy();
    expect(screen.queryByText(/^(Nothing to review yet|All caught up)\.$/)).toBeNull();
    expect(loadProgress(prose.id).review[CARDS[0]!.id]?.due).toBe(0);
  });
});

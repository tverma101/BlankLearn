// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import QuizPage from '../../src/client/components/QuizPage';
import { today } from '../../src/client/progress';
import { createBlankQuiz, createQuiz, dueQuizQuestions, quizStore, recordQuiz, recordQuizOutcomes, type QuizQuestion } from '../../src/client/quizzes';
import { WHY_WRONG, type AskContext } from '../../src/client/ai/ask';
import { pickMore } from './moreMenu';

vi.mock('../../src/client/components/FolderPicker', async () => {
  const React = await import('react');
  type P = { value: string | null; onChange: (id: string | null) => void; label?: string; id?: string };
  return {
    default: ({ value, onChange, label, id }: P) =>
      React.createElement(
        'label',
        null,
        label ?? 'Folder',
        React.createElement(
          'select',
          { 'aria-label': label ?? 'Folder', id, value: value ?? '', onChange: (e: { target: { value: string } }) => onChange(e.target.value || null) },
          React.createElement('option', { value: '' }, 'No folder'),
          React.createElement('option', { value: 'folder1' }, 'Biology')
        )
      )
  };
});

const QUESTIONS: QuizQuestion[] = [
  { prompt: 'Which organelle makes ATP?', choices: ['Nucleus', 'Mitochondria', 'Ribosome'], answer: 1, why: 'Mitochondria make ATP.' },
  { prompt: 'Where is DNA held?', choices: ['Nucleus', 'Golgi'], answer: 0, why: 'The nucleus holds DNA.' },
  { prompt: 'Which builds proteins?', choices: ['Lysosome', 'Ribosome'], answer: 1, why: 'Ribosomes build proteins.' }
];

function seedQuiz() {
  const quiz = createQuiz({ title: 'Cells', questions: QUESTIONS });
  if (!quiz) throw new Error('fixture quiz must be valid');
  quizStore.put(quiz);
  return quiz;
}

function renderPage(quizId: string, extra: { onAsk?: (question: string, context?: AskContext) => void } = {}) {
  const onBack = vi.fn();
  const onDeleted = vi.fn();
  const showToast = vi.fn();
  render(<QuizPage quizId={quizId} onBack={onBack} onDeleted={onDeleted} onAsk={extra.onAsk} showToast={showToast} />);
  return { onBack, onDeleted, showToast };
}

function startQuiz(shuffleOff = true) {
  if (shuffleOff) fireEvent.click(screen.getByRole('checkbox', { name: 'Shuffle questions' }));
  fireEvent.click(screen.getByRole('button', { name: 'Start quiz' }));
}

function clickChoice(text: string) {
  fireEvent.click(screen.getByRole('button', { name: new RegExp(text) }));
}

const is = (id: string) => quizStore.get(id);

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('QuizPage start view', () => {
  it('shows an empty state for a missing quiz', () => {
    const { onBack } = renderPage('missing1');
    expect(screen.getByText('This quiz is gone')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalled();
  });

  it('shows the count and best score, and saves title and folder edits', () => {
    const quiz = seedQuiz();
    recordQuiz(quiz.id, { correct: 2, total: 3 });
    renderPage(quiz.id);
    expect(screen.getByText('3 questions')).toBeTruthy();
    expect(screen.getByText(/Best: 2\/3 \(67%\)/)).toBeTruthy();
    const title = screen.getByLabelText('Quiz title') as HTMLInputElement;
    expect(title.value).toBe('Cells');
    fireEvent.change(title, { target: { value: 'Cell biology' } });
    fireEvent.blur(title);
    expect(is(quiz.id)?.title).toBe('Cell biology');
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: 'folder1' } });
    expect(is(quiz.id)?.folderId).toBe('folder1');
  });
});

describe('QuizPage playing with instant feedback', () => {
  it('marks right and wrong with words, tracks the score and records a full sitting', async () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    startQuiz();
    expect(screen.getByText(/Question 1 of 3/)).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuemax')).toBe('3');

    clickChoice('Nucleus');
    expect(screen.getByText(/Not quite\./)).toBeTruthy();
    expect(screen.getByText(/right answer is Mitochondria/)).toBeTruthy();
    expect(screen.getByText(/Mitochondria make ATP\./)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(document.activeElement?.textContent).toContain('Where is DNA held?'));
    clickChoice('Nucleus');
    expect(screen.getByText(/Right\./)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Lysosome');
    fireEvent.click(screen.getByRole('button', { name: 'See results' }));

    expect(screen.getByRole('status').textContent).toContain('You got 1 of 3 (33%)');
    expect(screen.getByText('What you missed')).toBeTruthy();
    expect(screen.getByText(/Which organelle makes ATP\?/)).toBeTruthy();
    expect(is(quiz.id)?.best).toMatchObject({ correct: 1, total: 3 });
    expect(is(quiz.id)?.last).toMatchObject({ correct: 1, total: 3 });
  });

  it('does not show a false perfect-result message after saved questions change', () => {
    const quiz = seedQuiz();
    const { showToast } = renderPage(quiz.id);
    startQuiz();
    clickChoice('Nucleus');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Nucleus');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Ribosome');
    fireEvent.click(screen.getByRole('button', { name: 'See results' }));
    expect(screen.getByText(/You got 2 of 3/)).toBeTruthy();
    expect(screen.getByText('What you missed')).toBeTruthy();

    // A restore or another tab can replace the saved questions while results are open.
    act(() => quizStore.change(quiz.id, (old) => ({ ...old, questions: old.questions.slice(1) })));
    expect(screen.queryByText(/Everything right/)).toBeNull();
    expect(screen.queryByText(/You got 0 of 3/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Start quiz' })).toBeTruthy();
    expect(showToast).toHaveBeenCalledWith({ text: 'The saved quiz changed. Start again with its current questions.' });
    expect(is(quiz.id)?.last).toMatchObject({ correct: 2, total: 3 });
  });

  it('explicitly discards a sitting without recording a score or resurrecting it', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    startQuiz();
    clickChoice('Nucleus');
    fireEvent.click(screen.getByRole('button', { name: 'Discard attempt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep playing' }));
    expect(screen.getByText(/Not quite/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Discard attempt' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard answers' }));
    cleanup();
    renderPage(quiz.id);
    expect(screen.getByRole('button', { name: 'Start quiz' })).toBeTruthy();
    expect(is(quiz.id)?.last).toBeNull();
  });

  it('does not restore selections against questions changed by another tab', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    startQuiz();
    clickChoice('Nucleus');
    cleanup();
    quizStore.change(quiz.id, (old) => ({ ...old, questions: old.questions.slice(1) }));
    renderPage(quiz.id);
    expect(screen.getByRole('button', { name: 'Start quiz' })).toBeTruthy();
    expect(screen.queryByText(/Not quite/)).toBeNull();
  });

  it('answers with number and letter keys and advances with Enter', async () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    startQuiz();
    fireEvent.keyDown(window, { key: '2' });
    expect(screen.getByRole('status').textContent).toMatch(/Right\.|Not quite\./);
    fireEvent.keyDown(document.body, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText(/Question 2 of 3/)).toBeTruthy());
    fireEvent.keyDown(window, { key: 'a' });
    expect(screen.getByRole('status').textContent).toMatch(/Right\.|Not quite\./);
    expect(quizStore.get(quiz.id)).toBeTruthy();
  });

  it('does not let a missed-only retry overwrite the recorded score', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    startQuiz();
    clickChoice('Nucleus'); // wrong (Q1)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Golgi'); // wrong (Q2)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Ribosome'); // right (Q3)
    fireEvent.click(screen.getByRole('button', { name: 'See results' }));
    expect(is(quiz.id)?.best).toMatchObject({ correct: 1, total: 3 });

    fireEvent.click(screen.getByRole('button', { name: 'Retry missed' }));
    expect(screen.getByText(/Question 1 of 2/)).toBeTruthy();
    clickChoice('Mitochondria');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Nucleus');
    fireEvent.click(screen.getByRole('button', { name: 'See results' }));
    expect(screen.getByRole('status').textContent).toContain('You got 2 of 2 (100%)');
    expect(screen.getByText(/was not saved; answers still update spaced review/)).toBeTruthy();
    expect(is(quiz.id)?.best).toMatchObject({ correct: 1, total: 3 });
    expect(is(quiz.id)?.last).toMatchObject({ correct: 1, total: 3 });
  });

  it('asks AI with the wrong-answer context after a miss', () => {
    const quiz = seedQuiz();
    const onAsk = vi.fn();
    renderPage(quiz.id, { onAsk });
    startQuiz();
    clickChoice('Nucleus');
    fireEvent.click(screen.getByRole('button', { name: 'Ask AI' }));
    expect(onAsk).toHaveBeenCalledWith(WHY_WRONG, expect.objectContaining({ text: expect.stringContaining('Which organelle makes ATP?') }));
  });
});

describe('QuizPage exam style', () => {
  it('gives no feedback until the end and lets answers change', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Shuffle questions' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check at the end' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start quiz' }));
    clickChoice('Nucleus');
    expect(screen.queryByText(/Not quite\.|Right\./)).toBeNull();
    expect(screen.getByText(/You will see how you did at the end/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Selected/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText(/Question 2 of 3/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Previous' }));
    clickChoice('Mitochondria');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Nucleus');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Ribosome');
    fireEvent.click(screen.getByRole('button', { name: 'See results' }));
    expect(screen.getByRole('status').textContent).toContain('You got 3 of 3 (100%)');
    expect(is(quiz.id)?.best).toMatchObject({ correct: 3, total: 3 });
  });
});

describe('QuizPage spaced review (#281)', () => {
  it('sends questions missed in a full sitting into review due tomorrow', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    startQuiz();
    clickChoice('Nucleus'); // wrong (Q1)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Nucleus'); // right (Q2)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Lysosome'); // wrong (Q3)
    fireEvent.click(screen.getByRole('button', { name: 'See results' }));
    const after = is(quiz.id)!;
    const day = today();
    expect(after.review?.['0']).toEqual({
      box: 1,
      due: day + 1,
      seen: 1,
      misses: 1,
      fsrs: expect.objectContaining({ due: day + 1, reviews: 1, lapses: 0 })
    });
    expect(after.review?.['1']).toBeUndefined();
    expect(after.review?.['2']).toEqual({
      box: 1,
      due: day + 1,
      seen: 1,
      misses: 1,
      fsrs: expect.objectContaining({ due: day + 1, reviews: 1, lapses: 0 })
    });
    expect(dueQuizQuestions([after], day)).toEqual([]);
    expect(dueQuizQuestions([after], day + 1).map((d) => d.questionIndex)).toEqual([0, 2]);
  });

  it('moves a due question out when a full sitting gets it right', () => {
    const quiz = seedQuiz();
    const day = today();
    recordQuizOutcomes(quiz.id, [{ question: 0, correct: false }], day - 1, 100);
    renderPage(quiz.id);
    startQuiz();
    clickChoice('Mitochondria');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Nucleus');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Ribosome');
    fireEvent.click(screen.getByRole('button', { name: 'See results' }));
    expect(is(quiz.id)?.review?.['0']).toEqual({
      box: 2,
      due: day + 2,
      seen: 2,
      misses: 1,
      fsrs: expect.objectContaining({ due: day + 2, reviews: 2 })
    });
    expect(dueQuizQuestions(quizStore.all(), day)).toEqual([]);
  });

  it('moves a review box when a missed-only retry gets the question right', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    startQuiz();
    clickChoice('Nucleus'); // wrong (Q1)
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Nucleus');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    clickChoice('Ribosome');
    fireEvent.click(screen.getByRole('button', { name: 'See results' }));
    const day = today();
    fireEvent.click(screen.getByRole('button', { name: 'Retry missed' }));
    clickChoice('Mitochondria');
    fireEvent.click(screen.getByRole('button', { name: 'See results' }));
    expect(is(quiz.id)?.review?.['0']).toEqual({
      box: 2,
      due: day + 2,
      seen: 2,
      misses: 1,
      fsrs: expect.objectContaining({ due: day + 2, reviews: 2 })
    });
  });

  it('keeps a question history when the question is edited', () => {
    const quiz = seedQuiz();
    recordQuizOutcomes(quiz.id, [{ question: 0, correct: false }], today() - 1, 100);
    renderPage(quiz.id);
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    fireEvent.change(screen.getByLabelText('Prompt for question 1'), { target: { value: 'What makes ATP?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save questions' }));
    const after = is(quiz.id)!;
    expect(after.questions[0]?.prompt).toBe('What makes ATP?');
    expect(after.review?.['0']).toEqual({
      box: 1,
      due: today(),
      seen: 1,
      misses: 1,
      fsrs: expect.objectContaining({ due: today(), reviews: 1, lapses: 0 })
    });
    expect(dueQuizQuestions([after], today()).map((d) => d.question.prompt)).toEqual(['What makes ATP?']);
  });

  it('takes a deleted quiz out of review, and undo brings its history back', () => {
    const quiz = seedQuiz();
    recordQuizOutcomes(quiz.id, [{ question: 1, correct: false }], today() - 1, 100);
    const { showToast } = renderPage(quiz.id);
    expect(screen.getByText('1 due in review')).toBeTruthy();
    pickMore(is(quiz.id)!.title, 'Delete quiz');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(dueQuizQuestions(quizStore.all(), today())).toEqual([]);
    const toast = (showToast.mock.calls[0]?.[0] ?? {}) as { undo?: () => void };
    toast.undo?.();
    expect(is(quiz.id)?.review?.['1']).toEqual({
      box: 1,
      due: today(),
      seen: 1,
      misses: 1,
      fsrs: expect.objectContaining({ due: today(), reviews: 1, lapses: 0 })
    });
    expect(dueQuizQuestions(quizStore.all(), today()).map((d) => d.questionIndex)).toEqual([1]);
  });
});

describe('QuizPage editing and deleting', () => {
  it('saves edited questions and blocks invalid ones', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    fireEvent.change(screen.getByLabelText('Prompt for question 1'), { target: { value: 'What makes ATP?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save questions' }));
    expect(is(quiz.id)?.questions[0]?.prompt).toBe('What makes ATP?');
    expect(screen.getByLabelText('Quiz title')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    fireEvent.change(screen.getByLabelText('Prompt for question 1'), { target: { value: '  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save questions' }));
    expect(screen.getByRole('alert').textContent).toMatch(/One question needs/);
    expect(is(quiz.id)?.questions[0]?.prompt).toBe('What makes ATP?');
  });

  it('requires a new right answer when the correct choice is removed, even after reload', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove choice 2 from question 1' }));
    expect(screen.getByLabelText('Right answer: choice 1 of question 1')).toHaveProperty('checked', false);
    expect(screen.getByLabelText('Right answer: choice 2 of question 1')).toHaveProperty('checked', false);
    fireEvent.click(screen.getByRole('button', { name: 'Save questions' }));
    expect(screen.getByRole('alert').textContent).toContain('a right answer');
    expect(is(quiz.id)?.questions).toEqual(QUESTIONS);
    cleanup();
    renderPage(quiz.id);
    expect(screen.getByLabelText('Choice 2 for question 1')).toHaveProperty('value', 'Ribosome');
    expect(screen.getByLabelText('Right answer: choice 1 of question 1')).toHaveProperty('checked', false);
    fireEvent.click(screen.getByLabelText('Right answer: choice 2 of question 1'));
    fireEvent.click(screen.getByRole('button', { name: 'Save questions' }));
    expect(is(quiz.id)?.questions[0]).toMatchObject({ choices: ['Nucleus', 'Ribosome'], answer: 1 });
  });

  it('recovers unfinished questions after leaving and clears the draft on Save', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    fireEvent.change(screen.getByLabelText('Prompt for question 1'), { target: { value: 'An unfinished prompt' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add question' }));
    fireEvent.change(screen.getByLabelText('Prompt for question 4'), { target: { value: 'New question' } });
    fireEvent.change(screen.getByLabelText('Choice 1 for question 4'), { target: { value: 'First choice' } });
    cleanup(); // App unmounts QuizPage on sidebar and browser navigation.
    expect(is(quiz.id)?.questions).toEqual(QUESTIONS);

    renderPage(quiz.id);
    expect(screen.getByLabelText('Prompt for question 1')).toHaveProperty('value', 'An unfinished prompt');
    expect(screen.getByLabelText('Choice 1 for question 4')).toHaveProperty('value', 'First choice');
    expect(screen.getByLabelText('Choice 2 for question 4')).toHaveProperty('value', '');
    fireEvent.change(screen.getByLabelText('Choice 2 for question 4'), { target: { value: 'Second choice' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save questions' }));
    cleanup();

    renderPage(quiz.id);
    expect(screen.getByRole('button', { name: 'Start quiz' })).toBeTruthy();
    expect(is(quiz.id)?.questions).toHaveLength(4);
    expect(is(quiz.id)?.questions[3]?.prompt).toBe('New question');
  });

  it('keeps quiz drafts separate and clears only the cancelled draft', () => {
    const first = seedQuiz();
    const second = seedQuiz();
    renderPage(first.id);
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    fireEvent.change(screen.getByLabelText('Prompt for question 1'), { target: { value: 'Only in the first quiz' } });
    cleanup();

    renderPage(second.id);
    expect(screen.getByRole('button', { name: 'Start quiz' })).toBeTruthy();
    cleanup();
    renderPage(first.id);
    expect(screen.getByLabelText('Prompt for question 1')).toHaveProperty('value', 'Only in the first quiz');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    cleanup();
    renderPage(first.id);
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    expect(screen.getByLabelText('Prompt for question 1')).toHaveProperty('value', QUESTIONS[0]!.prompt);
  });

  it('warns when browser storage is denied and keeps the draft through app navigation', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    const original = Storage.prototype.setItem;
    const mock = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, value) {
      if (this === sessionStorage) throw new DOMException('No space', 'QuotaExceededError');
      return original.call(this, key, value);
    });
    try {
      fireEvent.change(screen.getByLabelText('Prompt for question 1'), { target: { value: 'Preserved in memory' } });
      expect(screen.getByRole('alert').textContent).toContain('through a reload');
      expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
      cleanup();
      renderPage(quiz.id);
      expect(screen.getByLabelText('Prompt for question 1')).toHaveProperty('value', 'Preserved in memory');
      fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    } finally {
      mock.mockRestore();
    }
  });

  it('preserves a draft for copying without overwriting questions changed elsewhere', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    fireEvent.change(screen.getByLabelText('Prompt for question 1'), { target: { value: 'Old local draft' } });
    cleanup();
    quizStore.change(quiz.id, (q) => ({ ...q, questions: [{ ...QUESTIONS[0]!, prompt: 'Newer saved prompt' }, ...QUESTIONS.slice(1)] }));

    renderPage(quiz.id);
    expect(screen.getByLabelText('Prompt for question 1')).toHaveProperty('value', 'Old local draft');
    expect(screen.getByRole('alert').textContent).toContain('changed elsewhere');
    expect((screen.getByRole('button', { name: 'Save questions' }) as HTMLButtonElement).disabled).toBe(true);
    expect(is(quiz.id)?.questions[0]?.prompt).toBe('Newer saved prompt');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    expect(screen.getByLabelText('Prompt for question 1')).toHaveProperty('value', 'Newer saved prompt');
  });

  it('moving a quiz to a folder does not make it look freshly edited', () => {
    const quiz = seedQuiz();
    quizStore.put({ ...quiz, updatedAt: 1000 });
    renderPage(quiz.id);
    fireEvent.change(screen.getByLabelText('Folder'), { target: { value: 'folder1' } });
    expect(is(quiz.id)?.folderId).toBe('folder1');
    expect(is(quiz.id)?.updatedAt).toBe(1000);
  });

  it('shows a newly saved title while idle and preserves an actual title edit', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    const title = screen.getByLabelText('Quiz title');
    act(() => quizStore.change(quiz.id, (q) => ({ ...q, title: 'Renamed elsewhere' })));
    expect(title).toHaveProperty('value', 'Renamed elsewhere');
    fireEvent.focus(title);
    fireEvent.change(title, { target: { value: 'My draft title' } });
    act(() => quizStore.change(quiz.id, (q) => ({ ...q, title: 'Another rename' })));
    expect(title).toHaveProperty('value', 'My draft title');
    fireEvent.blur(title);
    expect(is(quiz.id)?.title).toBe('My draft title');
  });

  it('does not revert a rename made elsewhere when the title field blurs untouched', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    const title = screen.getByLabelText('Quiz title');
    fireEvent.focus(title);
    // Another tab renames the quiz while this field is only focused, not edited.
    act(() => quizStore.change(quiz.id, (q) => ({ ...q, title: 'Renamed elsewhere' })));
    fireEvent.blur(title);
    expect(is(quiz.id)?.title).toBe('Renamed elsewhere');
  });

  it('refuses to save after removing every question, keeping the quiz', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    fireEvent.click(screen.getByRole('button', { name: 'Edit questions' }));
    for (let i = 0; i < 3; i += 1) fireEvent.click(screen.getAllByRole('button', { name: 'Remove question' })[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'Save questions' }));
    expect(screen.getByRole('alert').textContent).toMatch(/at least one question/);
    expect(is(quiz.id)?.questions).toHaveLength(3);
  });

  it('deletes in two steps, reports it and can undo', () => {
    const quiz = seedQuiz();
    const { onDeleted, showToast } = renderPage(quiz.id);
    pickMore(is(quiz.id)!.title, 'Delete quiz');
    expect(screen.getByText('Delete this quiz?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(is(quiz.id)).toBeUndefined();
    expect(onDeleted).toHaveBeenCalledWith(expect.objectContaining({ id: quiz.id }));
    const toast = (showToast.mock.calls[0]?.[0] ?? {}) as { text?: string; undo?: () => void };
    expect(toast.text).toBe('Quiz deleted.');
    toast.undo?.();
    expect(is(quiz.id)?.title).toBe('Cells');
  });
});

describe('a quiz started by hand (no AI)', () => {
  it('createBlankQuiz saves a playable quiz in the given folder', () => {
    const quiz = createBlankQuiz('folder1');
    expect(quiz).not.toBeNull();
    expect(quizStore.get(quiz!.id)).toMatchObject({ title: 'Untitled quiz', folderId: 'folder1' });
    expect(quiz!.questions).toHaveLength(1);
    expect(quiz!.questions[0]!.choices).toHaveLength(2);
  });

  it('opens in the question editor on one empty question, and saving replaces the starter', () => {
    const quiz = createBlankQuiz()!;
    const showToast = vi.fn();
    render(<QuizPage quizId={quiz.id} onBack={vi.fn()} onDeleted={vi.fn()} showToast={showToast} startEditing />);
    expect(screen.getByRole('heading', { name: 'Edit questions' })).toBeTruthy();
    expect((screen.getByLabelText('Quiz title') as HTMLInputElement).value).toBe('Untitled quiz');
    expect((screen.getByLabelText('Prompt for question 1') as HTMLTextAreaElement).value).toBe('');

    // Saving the empty question is refused with the usual rule.
    fireEvent.click(screen.getByRole('button', { name: 'Save questions' }));
    expect(screen.getByRole('alert').textContent).toMatch(/needs a prompt/);

    fireEvent.change(screen.getByLabelText('Prompt for question 1'), { target: { value: 'Which gas do plants take in?' } });
    fireEvent.change(screen.getByLabelText('Choice 1 for question 1'), { target: { value: 'Carbon dioxide' } });
    fireEvent.change(screen.getByLabelText('Choice 2 for question 1'), { target: { value: 'Helium' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save questions' }));
    expect(showToast).toHaveBeenCalledWith({ text: 'Quiz saved.' });
    expect(is(quiz.id)!.questions).toEqual([{ prompt: 'Which gas do plants take in?', choices: ['Carbon dioxide', 'Helium'], answer: 0, why: '' }]);
    expect(screen.getByRole('button', { name: 'Start quiz' })).toBeTruthy();
  });

  it('an existing quiz still opens on its start screen', () => {
    const quiz = seedQuiz();
    renderPage(quiz.id);
    expect(screen.getByRole('button', { name: 'Start quiz' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Edit questions' })).toBeNull();
  });
});

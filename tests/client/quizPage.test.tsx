// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import QuizPage from '../../src/client/components/QuizPage';
import { createQuiz, quizStore, recordQuiz, type QuizQuestion } from '../../src/client/quizzes';
import { WHY_WRONG, type AskContext } from '../../src/client/ai/ask';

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
    expect(screen.getByText(/was not saved/)).toBeTruthy();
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

  it('deletes in two steps, reports it and can undo', () => {
    const quiz = seedQuiz();
    const { onDeleted, showToast } = renderPage(quiz.id);
    fireEvent.click(screen.getByRole('button', { name: 'Delete quiz' }));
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

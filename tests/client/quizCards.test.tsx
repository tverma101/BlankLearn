// @vitest-environment jsdom
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Learn from '../../src/client/components/Learn';
import MdBody from '../../src/client/components/MdBody';
import Review from '../../src/client/components/Review';
import { buildAssembleRound, usableAssembleCards } from '../../src/client/assemble';
import { notesFromCards } from '../../src/client/cardIO';
import { today } from '../../src/client/progress';
import { createQuiz, quizStore, type Quiz } from '../../src/client/quizzes';
import { quizSourcesFor } from '../../src/client/quizSources';
import { quizToCards } from '../../src/client/studyNav';
import { loadProgress, progressFrom, updateStoredProgress } from '../../src/client/studyStore';
import { useStudySet } from '../../src/client/useStudySet';
import { API_ROUTES } from '../../src/server/routes';

const SYMBOL = 'What symbol starts a single-line comment in Java?';
const DECLARE = 'Which of the following declares a variable in Java?';
const QUESTIONS = [
  { prompt: SYMBOL, choices: ['/*', '//', '#'], answer: 1, why: 'Double forward slashes // start a single-line comment.' },
  { prompt: DECLARE, choices: ['int number = 10;', 'number := 10', 'let number'], answer: 0, why: 'The type comes first.' },
  { prompt: 'What does the compiler write?', choices: ['Bytecode', 'Machine code'], answer: 0, why: 'The JVM runs it.' }
];
let quiz: Quiz;
let markdown: string;
const requests: Array<{ url: string; body: { quiz?: unknown } }> = [];

beforeEach(() => {
  localStorage.clear();
  requests.length = 0;
  quiz = createQuiz({ title: 'Java', questions: QUESTIONS }) as Quiz;
  markdown = notesFromCards(quiz.title, quizToCards(quiz));
  // The app's own routes answer, so the request and the server are tested together.
  vi.stubGlobal('fetch', async (input: unknown, init: { body: string }) => {
    const url = String(input);
    const body = JSON.parse(init.body);
    requests.push({ url, body });
    const reply = API_ROUTES.find((route) => route.path === url)?.handle(body);
    return { ok: true, status: 200, text: async () => JSON.stringify(reply) } as Response;
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const openSet = async () => {
  const hook = renderHook(() => useStudySet('set-java', markdown));
  await waitFor(() => expect(hook.result.current.cards).toHaveLength(QUESTIONS.length));
  return hook;
};

describe('a set made from a quiz', () => {
  it('is loaded with its quiz, and not again when the quiz only gets a score', async () => {
    const { result } = await openSet();
    expect(result.current.cards?.map((card) => card.quiz?.choices)).toEqual(QUESTIONS.map((question) => question.choices));
    const loads = requests.length;
    quizStore.change(quiz.id, (row) => ({ ...row, last: { correct: 1, total: 3, at: 5 }, updatedAt: 5 }));
    await waitFor(() => expect(quizStore.get(quiz.id)?.last?.correct).toBe(1));
    expect(requests).toHaveLength(loads);
  });

  it('sends one copy of a question saved in two quizzes, from the newer quiz', () => {
    const notes = '# Java\n\n- **What starts a comment?**: // It starts one.';
    const asked = { prompt: 'What starts a comment?', answer: 0, why: 'It starts one.' };
    const older = { id: 'older', createdAt: 1, updatedAt: 9, questions: [{ ...asked, choices: ['//', '/*'] }] } as Quiz;
    const newer = { id: 'newer', createdAt: 2, updatedAt: 2, questions: [{ ...asked, choices: ['//', '#'] }, { ...asked, choices: ['//', '#'] }] } as Quiz;
    expect(quizSourcesFor([older, newer], notes)).toEqual([{ ...asked, choices: ['//', '#'] }]);
  });

  it('does not silently replace the answer boundary of older quiz cards', async () => {
    const older = createQuiz({ title: 'City', questions: [{ prompt: 'Name the city', choices: ['New York', 'Paris'], answer: 0, why: 'City in the US' }] }) as Quiz;
    const newer = createQuiz({ title: 'City again', questions: [{ prompt: 'Name the city', choices: ['New York City', 'Boston'], answer: 0, why: 'in the US' }] }) as Quiz;
    quizStore.change(older.id, row => ({ ...row, createdAt: 1 }));
    quizStore.change(newer.id, row => ({ ...row, createdAt: 2 }));
    const notes = notesFromCards(older.title, quizToCards(older));
    const { result } = renderHook(() => useStudySet('set-city', notes));
    await waitFor(() => expect(result.current.cards).toHaveLength(1));
    expect(result.current.cards?.[0]?.quiz).toBeUndefined();
    expect(quizSourcesFor(quizStore.all(), notes)).toHaveLength(2);
  });

  it('does not reuse conflicting original choices for choice-dependent cards', async () => {
    const older = createQuiz({ title: 'Cities', questions: [{ prompt: 'Which of these are cities?', choices: ['London', 'Paris', 'All of the above'], answer: 2, why: 'Both are cities.' }] }) as Quiz;
    const newer = createQuiz({ title: 'Cities again', questions: [{ prompt: 'Which of these are cities?', choices: ['Berlin', 'Rome', 'All of the above'], answer: 2, why: 'Both are cities.' }] }) as Quiz;
    quizStore.change(older.id, row => ({ ...row, createdAt: 1 }));
    quizStore.change(newer.id, row => ({ ...row, createdAt: 2 }));
    const notes = notesFromCards(older.title, quizToCards(older));
    const { result } = renderHook(() => useStudySet('set-cities', notes));
    await waitFor(() => expect(result.current.cards).toHaveLength(1));
    expect(result.current.cards?.[0]?.quiz).toBeUndefined();
    expect(quizSourcesFor(quizStore.all(), notes)).toHaveLength(2);
  });

  it('sends nothing extra for a set no quiz made', () => {
    expect(quizSourcesFor(quizStore.all(), '# Cells\n\n- **Osmosis**: water moving across a membrane')).toBeUndefined();
  });

  it('shows the question in Learn, the quiz’s choices, then the why', async () => {
    const { result } = await openSet();
    const { source, cards } = result.current;
    render(<Learn source={source!} cards={cards!} mastery={{}} onMastery={() => {}} />);
    await screen.findByText('Pick the answer');
    const prompt = document.querySelector('#learn-prompt')?.textContent;
    const asked = QUESTIONS.find((question) => question.prompt === prompt)!;
    expect(screen.getAllByRole('radio').map((option) => option.textContent?.slice(1)).sort()).toEqual([...asked.choices].sort());
    expect(screen.queryByText(asked.why)).toBeNull();
    fireEvent.click(screen.getAllByRole('radio').find((option) => option.textContent?.slice(1) === asked.choices[asked.answer])!);
    expect(await screen.findByText('Right.')).toBeTruthy();
    expect(screen.getByText(asked.why)).toBeTruthy();
  });

  it('offers the choices in Review only when the question needs them', async () => {
    const { result } = await openSet();
    const idOf = (prompt: string) => result.current.cards!.find((card) => card.term === prompt)!.id;
    const due = { box: 2 as const, due: 0, seen: 2, misses: 0 };
    updateStoredProgress('set-java', (p) => ({ ...p, review: { [idOf(DECLARE)]: due, [idOf(SYMBOL)]: { ...due, due: 1 } } }));
    render(<Review sets={[{ id: 'set-java', title: 'Java', sourceMarkdown: markdown }]} quizzes={quizStore.all()} onExit={() => {}} onOpenSet={() => {}} />);

    await screen.findByText(/1 \/ 2 · Choose the right answer/);
    expect(screen.getByText(DECLARE)).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /int number = 10;/ }));
    await screen.findByText('Right.');
    expect(loadProgress('set-java').review[idOf(DECLARE)]!.due).toBeGreaterThan(today());
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }));

    await screen.findByText(/2 \/ 2 · Type the answer/);
    expect(screen.getByText(SYMBOL)).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '/*' } });
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    await screen.findByText('was the answer.');
  });

  it('keeps the quiz with an unfinished test, so the same paper can still be graded', () => {
    const request = { sourceMarkdown: markdown, quiz: quizSourcesFor(quizStore.all(), markdown), seed: 's', config: { count: 3, types: ['choice'], answerWith: 'term' } };
    const handle = (path: string, body: unknown) => API_ROUTES.find((route) => route.path === path)!.handle(body);
    const paper = handle('/api/test', request) as { testId: string };
    const kept = progressFrom(JSON.parse(JSON.stringify({ testDraft: { request, paper, answers: {} } }))).testDraft!;
    expect(handle('/api/test/grade', { ...kept.request, testId: paper.testId, answers: {} })).toMatchObject({ total: 3 });
  });

  it('keeps all quiz sources across reload when combining two quizzes', () => {
    const many = Array.from({length: 120}, (_, i) => ({prompt: `What is unique item number ${i}?`, choices: [`Answer number ${i}`, `Wrong item ${i}`], answer: 0, why: ''}));
    const sourceMarkdown = notesFromCards('Combined', quizToCards({title: 'Combined', questions: many} as Quiz));
    const request = { sourceMarkdown, quiz: many, seed: 's', config: { count: 10, types: ['choice'], answerWith: 'term' } };
    const handle = (path: string, body: unknown) => API_ROUTES.find((route) => route.path === path)!.handle(body);
    const paper = handle('/api/test', request) as { testId: string };
    const kept = progressFrom(JSON.parse(JSON.stringify({ testDraft: { request, paper, answers: {} } }))).testDraft!;
    expect(kept.request.quiz).toHaveLength(120);
    expect(handle('/api/test/grade', { ...kept.request, testId: paper.testId, answers: {} })).toMatchObject({ total: 10 });
  });

  it('does not advertise Assemble when all cards need their original choices', async () => {
    const { result } = await openSet();
    const dependent = result.current.cards!.find((card) => card.term === DECLARE)!;
    expect(usableAssembleCards([dependent])).toHaveLength(0);
    expect(buildAssembleRound([dependent], () => 0.5)).toHaveLength(0);
  });

  it('builds the answer in Assemble, under the question', async () => {
    const { result } = await openSet();
    const round = buildAssembleRound(result.current.cards!, () => 0.5);
    expect(round.some(({ card }) => card.definition === DECLARE)).toBe(false);
    for (const { card, answer } of round) {
      const asked = QUESTIONS.find((question) => question.prompt === card.definition)!;
      expect(answer.map((piece) => piece.text).join('').replace(/\s/g, '')).toBe(asked.choices[asked.answer]!.replace(/\s/g, ''));
    }
  });
});

describe('card text that is a symbol', () => {
  it.each(['#', '##', '# a comment', '*', '-', '+', '>', '//', '/*', '***', '---', '~~~', '```', '#include <stdio.h>'])('shows %s as typed', (text) => {
    const { container } = render(<MdBody>{text}</MdBody>);
    expect(container.textContent).toBe(text);
    expect(container.querySelector('h1, h2, ul, hr, blockquote, pre, code')).toBeNull();
  });

  it('still reads Markdown', () => {
    const { container } = render(<MdBody>{'**bold** and `#`'}</MdBody>);
    expect(container.querySelector('strong')?.textContent).toBe('bold');
    expect(container.querySelector('code')?.textContent).toBe('#');
  });
});

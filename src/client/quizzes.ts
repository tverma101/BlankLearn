/** Quizzes: saved multiple-choice questions, usually written by the learner's AI. */

import { createCollection, newId } from './collection';
import { folderIdOf } from './folders';

export const QUIZZES_KEY = 'blanklearn:quizzes:v1';
export const MAX_QUESTIONS = 100;

/** Longest prompt, choice and explanation: room for a code block or a worked problem. */
export const MAX_PROMPT = 6_000;
export const MAX_CHOICE = 1_000;
export const MAX_WHY = 2_000;

export type QuizQuestion = {
  /** Markdown: may hold code blocks, math, tables and visuals. */
  prompt: string;
  /** Two to six options, in Markdown. */
  choices: string[];
  /** Index of the right option. */
  answer: number;
  /** Why it's right, in Markdown; empty when unknown. */
  why: string;
};

export type Quiz = {
  id: string;
  title: string;
  folderId: string | null;
  questions: QuizQuestion[];
  createdAt: number;
  updatedAt: number;
  /** Finished sittings. */
  best: { correct: number; total: number; at: number } | null;
  last: { correct: number; total: number; at: number } | null;
};

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const line = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Whether two choices read the same. Capitals count where they carry meaning: AA, Aa and aa; mA and MA; `Int` and `int`. */
function sameChoice(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.toLowerCase() !== b.toLowerCase()) return false;
  return !((a.length >= 2 && a.length <= 3) || /[`$]/.test(a) || a.slice(1) !== b.slice(1));
}

export const allDifferent = (choices: readonly string[]): boolean => choices.every((c, i) => !choices.slice(0, i).some((d) => sameChoice(c.trim(), d.trim())));

/** One question from stored or AI-written data, or null when it can't be answered. */
export function parseQuestion(value: unknown): QuizQuestion | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const prompt = line(v.prompt, MAX_PROMPT);
  const choices = Array.isArray(v.choices) ? v.choices.map((c) => line(c, MAX_CHOICE)) : [];
  if (!prompt || choices.length < 2 || choices.length > 6 || choices.some((c) => !c)) return null;
  if (!allDifferent(choices)) return null;
  const answer = v.answer;
  if (!Number.isInteger(answer) || (answer as number) < 0 || (answer as number) >= choices.length) return null;
  return { prompt, choices, answer: answer as number, why: line(v.why, MAX_WHY) };
}

export function parseQuestions(value: unknown): QuizQuestion[] {
  return (Array.isArray(value) ? value : []).map(parseQuestion).filter((q): q is QuizQuestion => q !== null).slice(0, MAX_QUESTIONS);
}

function parseScore(value: unknown): Quiz['best'] {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const total = num(v.total);
  return total > 0 ? { correct: Math.min(total, Math.max(0, num(v.correct))), total, at: num(v.at) } : null;
}

export function parseQuiz(value: unknown): Quiz | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const id = folderIdOf(v.id);
  const questions = parseQuestions(v.questions);
  if (!id || !questions.length) return null;
  return {
    id,
    title: line(v.title, 120) || 'Quiz',
    folderId: folderIdOf(v.folderId),
    questions,
    createdAt: num(v.createdAt),
    updatedAt: num(v.updatedAt),
    best: parseScore(v.best),
    last: parseScore(v.last)
  };
}

export const quizStore = createCollection<Quiz>(QUIZZES_KEY, parseQuiz);

/** Save a quiz; null when none of its questions are usable. */
export function createQuiz(input: { title: string; questions: readonly unknown[]; folderId?: string | null }): Quiz | null {
  const questions = parseQuestions(input.questions);
  if (!questions.length) return null;
  const now = Date.now();
  const quiz: Quiz = {
    id: newId(now),
    title: line(input.title, 120) || 'Quiz',
    folderId: input.folderId ?? null,
    questions,
    createdAt: now,
    updatedAt: now,
    best: null,
    last: null
  };
  quizStore.put(quiz);
  return quiz;
}

/** Record a finished sitting. */
export function recordQuiz(id: string, score: { correct: number; total: number }, now = Date.now()): void {
  quizStore.change(id, (quiz) => {
    const last = { ...score, at: now };
    const better = !quiz.best || last.correct / last.total >= quiz.best.correct / quiz.best.total;
    return { ...quiz, last, best: better ? last : quiz.best, updatedAt: now };
  });
}

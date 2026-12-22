/** Quizzes: saved multiple-choice questions, usually written by the learner's AI. */

import { createCollection, newId } from './collection';
import { folderIdOf } from './folders';
import { hydrateReviewItem, isDue, scheduleReview, type ReviewItem } from '../core/review';

export const QUIZZES_KEY = 'blanklearn:quizzes:v1';
export const MAX_QUESTIONS = 100;
const MAX_SITTINGS = 60;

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
  /** Recent finished full sittings, independent of the best/last for the current questions. */
  sittings?: Array<{ correct: number; total: number; at: number }>;
  /**
   * Spaced-review state per question (#281), keyed by question index as a
   * string, using the same FSRS scheduler as cards (`../core/review`).
   * A missing index means the question was never missed, so it is not due.
   * Absent on quizzes saved before this field existed; parsing fills `{}`.
   */
  review?: Record<string, ReviewItem>;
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

export function parseQuestions(value: unknown, limit = MAX_QUESTIONS): QuizQuestion[] {
  return (Array.isArray(value) ? value : []).map(parseQuestion).filter((q): q is QuizQuestion => q !== null).slice(0, limit);
}

const REVIEW_KEY = /^(0|[1-9]\d*)$/;

/** Per-question review items from stored data; anything malformed, or past the last question, is dropped. */
function parseReview(value: unknown, questionCount: number): Record<string, ReviewItem> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const ok = (v: unknown): v is ReviewItem =>
    Boolean(v) &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    [1, 2, 3, 4, 5].includes((v as ReviewItem).box) &&
    Number.isInteger((v as ReviewItem).due) &&
    Number.isInteger((v as ReviewItem).seen) &&
    Number.isInteger((v as ReviewItem).misses);
  const out: Record<string, ReviewItem> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!REVIEW_KEY.test(key) || Number(key) >= questionCount || !ok(item)) continue;
    const normalized: ReviewItem = { box: item.box, due: item.due, seen: item.seen, misses: item.misses, fsrs: item.fsrs };
    out[key] = hydrateReviewItem(normalized);
    if (Object.keys(out).length >= MAX_QUESTIONS) break;
  }
  return out;
}

function parseScore(value: unknown): Quiz['best'] {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const total = num(v.total);
  return total > 0 ? { correct: Math.min(total, Math.max(0, num(v.correct))), total, at: num(v.at) } : null;
}

function parseSitting(value: unknown): NonNullable<Quiz['last']> | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (typeof v.correct !== 'number' || typeof v.total !== 'number' || typeof v.at !== 'number'
    || !Number.isInteger(v.correct) || !Number.isInteger(v.total) || v.total < 1 || v.total > MAX_QUESTIONS
    || v.correct < 0 || v.correct > v.total || !Number.isFinite(v.at) || Math.abs(v.at) > 8.64e15) return null;
  return { correct: v.correct, total: v.total, at: v.at };
}

/** Legacy quizzes kept only best and last, which may describe the same sitting. */
export function quizSittings(quiz: Pick<Quiz, 'sittings' | 'best' | 'last'>): NonNullable<Quiz['sittings']> {
  if (quiz.sittings) return quiz.sittings;
  const best = parseSitting(quiz.best);
  const last = parseSitting(quiz.last);
  const rows = best ? [best] : [];
  if (last && (!best || last.at !== best.at || last.correct !== best.correct || last.total !== best.total)) rows.push(last);
  return rows.sort((a, b) => a.at - b.at);
}

export function parseQuiz(value: unknown): Quiz | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const id = folderIdOf(v.id);
  const questions = parseQuestions(v.questions);
  if (!id || !questions.length) return null;
  const best = parseScore(v.best);
  const last = parseScore(v.last);
  const sittings = Array.isArray(v.sittings)
    ? v.sittings.slice(-MAX_SITTINGS).map(parseSitting).filter((score): score is NonNullable<Quiz['last']> => score !== null)
    : quizSittings({ best, last });
  return {
    id,
    title: line(v.title, 120) || 'Quiz',
    folderId: folderIdOf(v.folderId),
    questions,
    createdAt: num(v.createdAt),
    updatedAt: num(v.updatedAt),
    best,
    last,
    sittings,
    review: parseReview(v.review, questions.length)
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
    last: null,
    sittings: [],
    review: {}
  };
  quizStore.put(quiz);
  return quiz;
}

/**
 * Start a quiz by hand, without AI: one starter question to overwrite, since
 * a saved quiz always holds at least one usable question. The page opens it
 * in the question editor.
 */
export function createBlankQuiz(folderId: string | null = null): Quiz | null {
  return createQuiz({
    title: 'Untitled quiz',
    folderId,
    questions: [{ prompt: 'Write your question here', choices: ['The right answer', 'A wrong answer'], answer: 0, why: '' }]
  });
}

/**
 * The untouched starter `createBlankQuiz` saves. Leaving its editor before
 * adding anything should leave nothing in the library (#360).
 */
export function isPristineQuiz(quiz: Quiz): boolean {
  const starter = quiz.questions[0];
  return (
    quiz.title === 'Untitled quiz' &&
    quiz.questions.length === 1 &&
    starter !== undefined &&
    starter.prompt === 'Write your question here' &&
    starter.choices.length === 2 &&
    starter.choices[0] === 'The right answer' &&
    starter.choices[1] === 'A wrong answer' &&
    starter.answer === 0 &&
    starter.why === '' &&
    quiz.best === null &&
    quiz.last === null &&
    Object.keys(quiz.review ?? {}).length === 0
  );
}

// A cell starting with = + - or @ runs as a formula when the CSV is opened
// in a spreadsheet (CSV injection); the standard mitigation is a leading
// apostrophe, which spreadsheets read as plain text. Kept in sync with the
// copy in cardIO.ts.
const csvField = (s: string) => {
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * The quiz as a spreadsheet: one row per question with up to six choices,
 * the right letter and its text, and why it is right. Opens in Excel,
 * Sheets or LibreOffice, and reads back with the card CSV parser.
 */
export function quizToCsv(quiz: Pick<Quiz, 'questions'>): string {
  const header = ['prompt', 'choice_a', 'choice_b', 'choice_c', 'choice_d', 'choice_e', 'choice_f', 'answer', 'answer_text', 'why'];
  const rows = quiz.questions.map((q) => {
    const cells = [q.prompt, ...q.choices, ...Array.from({ length: 6 - q.choices.length }, () => '')];
    return [
      ...cells,
      String.fromCharCode(65 + q.answer),
      q.choices[q.answer] ?? '',
      q.why
    ]
      .map(csvField)
      .join(',');
  });
  return [[header.join(','), ...rows].join('\n'), ''].join('\n');
}

/** Record a finished sitting. */
export function recordQuiz(id: string, score: { correct: number; total: number }, now = Date.now()): void {
  quizStore.change(id, (quiz) => {
    const last = parseSitting({ ...score, at: now });
    if (!last) return quiz;
    const better = !quiz.best || last.correct / last.total >= quiz.best.correct / quiz.best.total;
    return { ...quiz, last, best: better ? last : quiz.best, sittings: [...quizSittings(quiz), last].slice(-MAX_SITTINGS), updatedAt: now };
  });
}

/**
 * Apply one sitting's (or one review answer's) per-question outcomes to the
 * spaced-review boxes (#281), with the card scheduler: a miss creates or
 * resets the question to box 1, due tomorrow; a correct answer advances a
 * question that already has a box, and never enrols a never-missed one.
 * `day` is a whole local day number from the caller, never read here.
 */
export function recordQuizOutcomes(
  id: string,
  outcomes: ReadonlyArray<{ question: number; correct: boolean }>,
  day: number,
  now = Date.now()
): void {
  if (!outcomes.length || !quizStore.get(id)) return;
  quizStore.change(id, (quiz) => {
    const review: Record<string, ReviewItem> = { ...(quiz.review ?? {}) };
    let changed = false;
    for (const outcome of outcomes) {
      const qi = outcome.question;
      if (!Number.isInteger(qi) || qi < 0 || qi >= quiz.questions.length) continue;
      const key = String(qi);
      const existing = review[key];
      if (!outcome.correct) {
        review[key] = scheduleReview(existing, 'missed', day);
        changed = true;
      } else if (existing) {
        review[key] = scheduleReview(existing, 'correct', day);
        changed = true;
      }
    }
    return changed ? { ...quiz, review, updatedAt: now } : quiz;
  });
}

export type DueQuizQuestion = { quiz: Quiz; questionIndex: number; question: QuizQuestion; review: ReviewItem };

/** Questions due for spaced review on `day`, in quiz order then question order. Deleted quizzes are not passed in, so they contribute nothing. */
export function dueQuizQuestions(quizzes: readonly Quiz[], day: number): DueQuizQuestion[] {
  const due: DueQuizQuestion[] = [];
  for (const quiz of quizzes) {
    const keys = Object.keys(quiz.review ?? {}).sort((a, b) => Number(a) - Number(b));
    for (const key of keys) {
      const questionIndex = Number(key);
      const question = quiz.questions[questionIndex];
      const item = (quiz.review ?? {})[key] as ReviewItem;
      if (!question || !isDue(item, day)) continue;
      due.push({ quiz, questionIndex, question, review: item });
    }
  }
  return due;
}

/** Earliest day any quiz question is due, or null when none has been missed. */
export function nextQuizDueDay(quizzes: readonly Quiz[]): number | null {
  let next: number | null = null;
  for (const quiz of quizzes) {
    for (const [key, item] of Object.entries(quiz.review ?? {})) {
      if (!quiz.questions[Number(key)]) continue;
      if (next === null || item.due < next) next = item.due;
    }
  }
  return next;
}

/**
 * Review items for an edited question list. `origins[i]` is the index the
 * new question `i` had before editing, or null for a newly added one, so
 * editing a question keeps its history, a removed question's history goes
 * with it, and the rest follow their questions when the list shifts.
 */
export function remappedReview(
  oldReview: Record<string, ReviewItem> | undefined,
  origins: readonly (number | null)[]
): Record<string, ReviewItem> {
  const review: Record<string, ReviewItem> = {};
  origins.forEach((origin, index) => {
    if (origin === null || !Number.isInteger(origin) || origin < 0) return;
    const item = oldReview?.[String(origin)];
    if (item && !review[String(index)]) review[String(index)] = item;
  });
  return review;
}

/** Replace a quiz's questions (already parsed), keeping each one's review history by its origin index. */
export function replaceQuizQuestions(
  id: string,
  questions: readonly QuizQuestion[],
  origins: readonly (number | null)[],
  now = Date.now()
): void {
  quizStore.change(id, (quiz) => {
    const same =
      quiz.questions.length === questions.length &&
      origins.every((origin, index) => origin === index) &&
      questions.every((q, i) => {
        const before = quiz.questions[i] as QuizQuestion;
        return (
          q.prompt === before.prompt &&
          q.answer === before.answer &&
          q.why === before.why &&
          q.choices.length === before.choices.length &&
          q.choices.every((choice, j) => choice === before.choices[j])
        );
      });
    return {
      ...quiz,
      questions: [...questions],
      review: remappedReview(quiz.review, origins),
      // A best or last from a different question list would show impossible
      // scores (2/2 on a one-question quiz), so it is cleared with the edit (#361).
      ...(same ? {} : { best: null, last: null, sittings: quizSittings(quiz) }),
      updatedAt: now
    };
  });
}

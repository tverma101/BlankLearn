/** Unfinished question edits are private to this tab and are not saved quizzes or backup data. */
import { MAX_QUESTIONS, type Quiz, type QuizQuestion } from './quizzes';

/** The original index lets a question keep its review history through an edit. */
export type DraftQuestion = QuizQuestion & { origin: number | null };
export type QuizDraft = { base: string; epoch: number; questions: DraftQuestion[] };
const PREFIX = 'blanklearn:quiz-draft:v1:';
const key = (id: string) => PREFIX + id;
const memoryDrafts = new Map<string, QuizDraft>();

/** Only question edits invalidate origins; title, score and folder changes do not. */
export const quizDraftBase = (quiz: Quiz): string => JSON.stringify([quiz.createdAt, quiz.questions]);

function isDraftQuestion(value: unknown): value is DraftQuestion {
  if (!value || typeof value !== 'object') return false;
  const q = value as DraftQuestion;
  return typeof q.prompt === 'string' && typeof q.why === 'string' &&
    Array.isArray(q.choices) && q.choices.length >= 2 && q.choices.length <= 6 &&
    q.choices.every((choice) => typeof choice === 'string') &&
    Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.choices.length &&
    (q.origin === null || (Number.isInteger(q.origin) && q.origin >= 0 && q.origin < MAX_QUESTIONS));
}

export function loadQuizDraft(id: string, epoch: number): { draft: QuizDraft; retained: boolean } | null {
  const memory = memoryDrafts.get(id);
  if (memory?.epoch === epoch) return { draft: memory, retained: false };
  try {
    const draft = JSON.parse(sessionStorage.getItem(key(id)) ?? 'null') as QuizDraft | null;
    if (!draft) return null;
    if (draft.epoch !== epoch) {
      clearQuizDraft(id);
      return null;
    }
    if (typeof draft.base !== 'string' || !Array.isArray(draft.questions) ||
        draft.questions.length > MAX_QUESTIONS || !draft.questions.every(isDraftQuestion)) return null;
    return { draft, retained: true };
  } catch {
    return null;
  }
}

export function quizDraftHasContent(draft: QuizDraft): boolean {
  if (draft.questions.length !== 1) return true;
  const question = draft.questions[0];
  return Boolean(
    question &&
      (question.prompt.trim() !== '' ||
        question.why.trim() !== '' ||
        question.answer !== 0 ||
        question.choices.length !== 2 ||
        question.choices.some((choice) => choice.trim() !== ''))
  );
}

export function keepQuizDraft(id: string, draft: QuizDraft): boolean {
  try {
    sessionStorage.setItem(key(id), JSON.stringify(draft));
    memoryDrafts.delete(id);
    return true;
  } catch {
    // Still recover when returning through the app, but not on a reload.
    memoryDrafts.set(id, draft);
    return false;
  }
}

export function clearQuizDraft(id: string): void {
  memoryDrafts.delete(id);
  try {
    sessionStorage.removeItem(key(id));
  } catch {
    // Some environments prohibit browser storage.
  }
}


export function clearAllQuizDrafts(): void {
  memoryDrafts.clear();
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const storedKey = sessionStorage.key(index);
      if (storedKey?.startsWith(PREFIX)) sessionStorage.removeItem(storedKey);
    }
  } catch {
    // Some environments prohibit browser storage.
  }
}

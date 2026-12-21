/** Unfinished question edits are private to this tab and are not saved quizzes or backup data. */
import { MAX_QUESTIONS, type Quiz } from './quizzes';
import {
  QUIZ_DRAFT_PREFIX,
  clearMemoryQuizDrafts,
  deleteMemoryQuizDraft,
  memoryQuizDraft,
  quizDraftKey,
  setMemoryQuizDraft,
  type DraftQuestion,
  type QuizDraft,
} from './quizDraftContent';

export type { DraftQuestion, QuizDraft } from './quizDraftContent';

/** Only question edits invalidate origins; title, score and folder changes do not. */
export const quizDraftBase = (quiz: Quiz): string => JSON.stringify([quiz.createdAt, quiz.questions]);

function isDraftQuestion(value: unknown): value is DraftQuestion {
  if (!value || typeof value !== 'object') return false;
  const q = value as DraftQuestion;
  return typeof q.prompt === 'string' && typeof q.why === 'string' &&
    Array.isArray(q.choices) && q.choices.length >= 2 && q.choices.length <= 6 &&
    q.choices.every((choice) => typeof choice === 'string') &&
    Number.isInteger(q.answer) && q.answer >= -1 && q.answer < q.choices.length &&
    (q.origin === null || (Number.isInteger(q.origin) && q.origin >= 0 && q.origin < MAX_QUESTIONS));
}

export function loadQuizDraft(id: string, epoch: number): { draft: QuizDraft; retained: boolean } | null {
  const memory = memoryQuizDraft(id, epoch);
  if (memory) return { draft: memory, retained: false };
  try {
    const draft = JSON.parse(sessionStorage.getItem(quizDraftKey(id)) ?? 'null') as QuizDraft | null;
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

export function keepQuizDraft(id: string, draft: QuizDraft): boolean {
  try {
    sessionStorage.setItem(quizDraftKey(id), JSON.stringify(draft));
    deleteMemoryQuizDraft(id);
    return true;
  } catch {
    // Still recover when returning through the app, but not on a reload.
    setMemoryQuizDraft(id, draft);
    return false;
  }
}

export function clearQuizDraft(id: string): void {
  deleteMemoryQuizDraft(id);
  try {
    sessionStorage.removeItem(quizDraftKey(id));
  } catch {
    // Some environments prohibit browser storage.
  }
}


export function clearAllQuizDrafts(): void {
  clearMemoryQuizDrafts();
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const storedKey = sessionStorage.key(index);
      if (storedKey?.startsWith(QUIZ_DRAFT_PREFIX)) sessionStorage.removeItem(storedKey);
    }
  } catch {
    // Some environments prohibit browser storage.
  }
}

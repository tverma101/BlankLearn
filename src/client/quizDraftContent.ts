/** The small draft-content surface navigation needs; editor draft persistence stays lazy. */
import type { QuizQuestion } from './quizzes';

/** The original index lets a question keep its review history through an edit.
 * In drafts only, answer -1 means the right choice was removed and must be selected again. */
export type DraftQuestion = QuizQuestion & { origin: number | null };
export type QuizDraft = { base: string; epoch: number; questions: DraftQuestion[]; handStarted?: boolean };
export const QUIZ_DRAFT_PREFIX = 'blanklearn:quiz-draft:v1:';
const memoryDrafts = new Map<string, QuizDraft>();

export const quizDraftKey = (id: string): string => QUIZ_DRAFT_PREFIX + id;
export const memoryQuizDraft = (id: string, epoch: number): QuizDraft | undefined => {
  const draft = memoryDrafts.get(id);
  return draft?.epoch === epoch ? draft : undefined;
};
export const setMemoryQuizDraft = (id: string, draft: QuizDraft): void => {
  memoryDrafts.set(id, draft);
};
export const deleteMemoryQuizDraft = (id: string): void => {
  memoryDrafts.delete(id);
};
export const clearMemoryQuizDrafts = (): void => {
  memoryDrafts.clear();
};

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

/** Read-only content check for navigation; unlike loading the editor draft this never clears it. */
export function savedQuizDraftHasContent(id: string, epoch: number): boolean {
  const memory = memoryQuizDraft(id, epoch);
  if (memory) return quizDraftHasContent(memory);
  try {
    const draft = JSON.parse(sessionStorage.getItem(quizDraftKey(id)) ?? 'null') as QuizDraft | null;
    return draft?.epoch === epoch && quizDraftHasContent(draft);
  } catch {
    return false;
  }
}

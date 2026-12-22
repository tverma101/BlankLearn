/** In-progress attempts are private to this tab and never enter quiz results or backups. */
import { hashString } from '../core/hash';
import { clientStorage } from './collection';
import { type Quiz } from './quizzes';

export type QuizSitting = { seed: number; order: number[]; kind: 'full' | 'missed'; base: string; epoch: number };
export type QuizSittingDraft = { sitting: QuizSitting; pos: number; picks: Record<number, number>; shuffle: boolean; exam: boolean; /** Questions already marked before checking moved to the end, so they stay marked. */ locked?: number[] };

const PREFIX = 'blanklearn:quiz-sitting:v1:';
const key = (id: string) => PREFIX + id;
const integerIn = (n: unknown, end: number): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < end;

// The draft stores only a digest, positions and choices picked, not question text or answers.
export const quizSittingBase = (quiz: Quiz): string => hashString(JSON.stringify([quiz.createdAt, quiz.questions]));

export function loadQuizSitting(quiz: Quiz, epoch: number): QuizSittingDraft | null {
  try {
    const raw = sessionStorage.getItem(key(quiz.id));
    if (!raw) return null;
    const draft = JSON.parse(raw) as QuizSittingDraft | null;
    const sitting = draft?.sitting;
    if (!draft || !sitting || sitting.base !== quizSittingBase(quiz) || sitting.epoch !== epoch ||
        !integerIn(sitting.seed, 1_000_000_000) || (sitting.kind !== 'full' && sitting.kind !== 'missed') ||
        !Array.isArray(sitting.order) || sitting.order.length === 0 || sitting.order.length > quiz.questions.length ||
        (sitting.kind === 'full' && sitting.order.length !== quiz.questions.length) ||
        sitting.order.some((qi) => !integerIn(qi, quiz.questions.length)) ||
        !integerIn(draft.pos, sitting.order.length) || typeof draft.exam !== 'boolean' || typeof draft.shuffle !== 'boolean' ||
        !draft.picks || typeof draft.picks !== 'object' || Array.isArray(draft.picks)) {
      clearQuizSitting(quiz.id);
      return null;
    }
    const order = new Set(sitting.order);
    if (draft.locked !== undefined && (!Array.isArray(draft.locked) || draft.locked.some((qi) => !order.has(qi)))) {
      clearQuizSitting(quiz.id);
      return null;
    }
    if (order.size !== sitting.order.length || Object.entries(draft.picks).some(([index, pick]) => {
      const qi = Number(index);
      return String(qi) !== index || !order.has(qi) || !integerIn(pick, quiz.questions[qi]?.choices.length ?? 0);
    })) {
      clearQuizSitting(quiz.id);
      return null;
    }
    return draft;
  } catch {
    clearQuizSitting(quiz.id);
    return null;
  }
}

export function keepQuizSitting(id: string, draft: QuizSittingDraft): boolean {
  try {
    sessionStorage.setItem(key(id), JSON.stringify(draft));
    return true;
  } catch {
    clearQuizSitting(id);
    return false;
  }
}

export function clearQuizSitting(id: string): void {
  try {
    sessionStorage.removeItem(key(id));
  } catch {
    // Some environments prohibit browser storage.
  }
}

export function clearAllQuizSittings(): void {
  try {
    for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
      const storedKey = sessionStorage.key(index);
      if (storedKey?.startsWith(PREFIX)) sessionStorage.removeItem(storedKey);
    }
  } catch {
    // Some environments prohibit browser storage.
  }
}

const CHOICES_KEY = 'blanklearn:quiz-settings:v1';
export type QuizChoices = { exam: boolean; shuffle: boolean };

/** How the learner last chose to take quizzes, on this device: the next quiz starts the same way. */
export function loadQuizChoices(): QuizChoices {
  try {
    const saved = JSON.parse(clientStorage.getItem(CHOICES_KEY) ?? 'null') as Partial<QuizChoices> | null;
    return { exam: saved?.exam === true, shuffle: saved?.shuffle !== false };
  } catch {
    return { exam: false, shuffle: true };
  }
}

export function saveQuizChoices(choices: Partial<QuizChoices>): void {
  try {
    clientStorage.setItem(CHOICES_KEY, JSON.stringify({ ...loadQuizChoices(), ...choices }));
  } catch {
    // The choice still applies to the quiz on screen when persistence is unavailable.
  }
}

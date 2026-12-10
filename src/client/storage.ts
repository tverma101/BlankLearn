import { ALGORITHM_VERSION } from '../core/constants';
import type {
  GenerateResponse,
  GenerationInput,
  GradeResponse
} from '../core/types';
import { forgetWrite, persist } from './saveHealth';

export const STORAGE_KEY = 'blanklearn:v1';
export const SESSION_VERSION = 1;

export type PersistedSession = {
  version: typeof SESSION_VERSION;
  sourceMarkdown: string;
  difficulty: number;
  /** Exact input sent to /api/generate — required verbatim for /api/grade. */
  generationInput: GenerationInput | null;
  exercise: GenerateResponse | null;
  answers: Record<string, string>;
  grade: GradeResponse | null;
  retryBlankIds: string[];
};

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): StorageLike | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidExercise(value: unknown): value is GenerateResponse {
  if (!isRecord(value)) return false;
  return (
    typeof value.clozeMarkdown === 'string' &&
    typeof value.algorithmVersion === 'string' &&
    Array.isArray(value.blanks) &&
    value.blanks.every((b) => isRecord(b) && typeof b.blankId === 'string')
  );
}

function isValidGenerationInput(value: unknown): value is GenerationInput {
  return isRecord(value) && typeof value.sourceMarkdown === 'string' && typeof value.difficulty === 'number';
}

function isValidGrade(value: unknown): value is GradeResponse {
  return isRecord(value) && Array.isArray(value.results) && isRecord(value.score);
}

/** Parse + validate a previously persisted session. Returns null on any doubt. */
export function parsePersistedSession(raw: string | null): PersistedSession | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.version !== SESSION_VERSION) return null;

  const sourceMarkdown = typeof parsed.sourceMarkdown === 'string' ? parsed.sourceMarkdown : '';
  const rawDifficulty = typeof parsed.difficulty === 'number' ? parsed.difficulty : 45;
  const difficulty = Math.min(100, Math.max(0, Math.round(rawDifficulty)));

  const generationInput = isValidGenerationInput(parsed.generationInput) ? parsed.generationInput : null;
  // An exercise without its exact generation input cannot be graded — drop it,
  // but keep the pasted feedback so nothing the learner typed is lost.
  const storedExercise = generationInput && isValidExercise(parsed.exercise) ? parsed.exercise : null;
  const exercise = storedExercise?.algorithmVersion === ALGORITHM_VERSION ? storedExercise : null;
  const grade = exercise && isValidGrade(parsed.grade) ? parsed.grade : null;

  const answers: Record<string, string> = {};
  if (isRecord(parsed.answers)) {
    for (const [key, value] of Object.entries(parsed.answers)) {
      if (typeof value === 'string') answers[key] = value;
    }
  }
  const retryBlankIds = Array.isArray(parsed.retryBlankIds)
    ? parsed.retryBlankIds.filter((id): id is string => typeof id === 'string')
    : [];

  if (!sourceMarkdown && !exercise) return null;
  return {
    version: SESSION_VERSION,
    sourceMarkdown,
    difficulty,
    generationInput: exercise ? generationInput : generationInput,
    exercise,
    answers,
    grade,
    retryBlankIds: grade ? retryBlankIds : []
  };
}

export function serializeSession(session: Omit<PersistedSession, 'version'>): string {
  return JSON.stringify({ ...session, version: SESSION_VERSION });
}

export function loadSession(storage: StorageLike | null = defaultStorage()): PersistedSession | null {
  if (!storage) return null;
  try {
    return parsePersistedSession(storage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Store the open session; false when the browser refused. */
export function saveSession(
  session: Omit<PersistedSession, 'version'>,
  storage: StorageLike | null = defaultStorage()
): boolean {
  const text = serializeSession(session);
  return persist(STORAGE_KEY, () => text, undefined, storage);
}

export function clearSavedSession(storage: StorageLike | null = defaultStorage()): void {
  forgetWrite(STORAGE_KEY);
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

import { ALGORITHM_VERSION } from '../core/constants';
import type {
  BlankMetadata,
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
  /** The open set's stable random id; absent in sessions saved before #276. */
  setId?: string | null;
  /** Exact input sent to /api/generate — required verbatim for /api/grade. */
  generationInput: GenerationInput | null;
  exercise: GenerateResponse | null;
  answers: Record<string, string>;
  /** Unfinished answers per set id, kept when switching away from a set. */
  answersBySet: Record<string, StoredSetAnswers>;
  /** The New set draft, kept apart from the open set's notes. */
  draftMarkdown: string;
  grade: GradeResponse | null;
  retryBlankIds: string[];
};

/** A set's unfinished answers with the blanks they belong to, so they can be
 * matched back by source range even if the blanks are regenerated differently. */
export type StoredSetAnswers = {
  answers: Record<string, string>;
  blanks: BlankMetadata[];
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
  // Every field the set page renders or sends to grade must be present: a
  // blank without its range crashes the page that restores it, on reload
  // after reload, until storage is cleared by hand.
  const blankOk = (b: unknown): boolean =>
    isRecord(b) &&
    typeof b.blankId === 'string' &&
    b.blankId !== '' &&
    typeof b.candidateId === 'string' &&
    typeof b.blockId === 'string' &&
    isRecord(b.range) &&
    Number.isInteger(b.range.start) &&
    Number.isInteger(b.range.end) &&
    (b.range.start as number) >= 0 &&
    (b.range.end as number) > (b.range.start as number) &&
    typeof b.displayLength === 'number' &&
    Number.isFinite(b.displayLength) &&
    (b.displayLength as number) >= 0 &&
    isRecord(b.hint) &&
    typeof b.hint.length === 'number' &&
    Number.isFinite(b.hint.length);
  return (
    typeof value.clozeMarkdown === 'string' &&
    typeof value.algorithmVersion === 'string' &&
    Array.isArray(value.blanks) &&
    value.blanks.every(blankOk)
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

  const answersBySet: Record<string, StoredSetAnswers> = {};
  if (isRecord(parsed.answersBySet)) {
    for (const [setId, entry] of Object.entries(parsed.answersBySet).slice(0, 100)) {
      if (!isRecord(entry) || !isRecord(entry.answers)) continue;
      const clean: Record<string, string> = {};
      for (const [key, value] of Object.entries(entry.answers)) {
        if (typeof value === 'string') clean[key] = value;
      }
      const blanks: StoredSetAnswers['blanks'] = [];
      if (Array.isArray(entry.blanks)) {
        for (const b of entry.blanks) {
          if (
            isRecord(b) &&
            typeof b.blankId === 'string' &&
            isRecord(b.range) &&
            typeof b.range.start === 'number' &&
            typeof b.range.end === 'number'
          ) {
            // Only blankId and range are read back (to match answers by range).
            blanks.push({ blankId: b.blankId, range: { start: b.range.start, end: b.range.end } } as BlankMetadata);
          }
        }
      }
      answersBySet[setId] = { answers: clean, blanks };
    }
  }
  // Sessions saved before the draft had its own field held the draft in
  // sourceMarkdown when no exercise was open; keep that text as the draft.
  const draftMarkdown =
    typeof parsed.draftMarkdown === 'string' ? parsed.draftMarkdown : exercise ? '' : sourceMarkdown;

  if (!sourceMarkdown && !exercise && !draftMarkdown) return null;
  return {
    version: SESSION_VERSION,
    sourceMarkdown,
    difficulty,
    setId: typeof parsed.setId === 'string' ? parsed.setId : null,
    generationInput: exercise ? generationInput : generationInput,
    exercise,
    answers,
    answersBySet,
    draftMarkdown,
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

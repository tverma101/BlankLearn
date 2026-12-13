import { ALGORITHM_VERSION } from '../core/constants';
import type {
  BlankMetadata,
  GenerateResponse,
  GenerationInput,
  GradeResponse
} from '../core/types';
import { clientStorage } from './clientStorage';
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
  return clientStorage;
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

/**
 * The session text this tab last loaded or saved, per storage (#2). Two tabs
 * each hold a snapshot and save the whole session object; remembering our own
 * last write lets a save tell "the other tab saved since" (re-read below)
 * apart from "we deleted this on purpose".
 */
const lastSessionByStorage = new WeakMap<StorageLike, string | null>();

export function loadSession(storage: StorageLike | null = defaultStorage()): PersistedSession | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    lastSessionByStorage.set(storage, raw);
    return parsePersistedSession(raw);
  } catch {
    return null;
  }
}

const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * Three-way merge of our outgoing session with what is stored now, using the
 * session this tab last saved as the base: fields we did not change take the
 * stored value, per-set saved answers the other tab added survive, and
 * deletions we made since our last save still land.
 */
function mergeWithStored(
  base: PersistedSession,
  stored: PersistedSession,
  outgoing: Omit<PersistedSession, 'version'>
): Omit<PersistedSession, 'version'> {
  const pick = <K extends keyof Omit<PersistedSession, 'version'>>(field: K) =>
    sameValue(outgoing[field], base[field]) ? stored[field] : outgoing[field];
  const answersBySet: Record<string, StoredSetAnswers> = {};
  for (const setId of new Set([...Object.keys(base.answersBySet), ...Object.keys(stored.answersBySet), ...Object.keys(outgoing.answersBySet)])) {
    const chosen = sameValue(outgoing.answersBySet[setId], base.answersBySet[setId])
      ? stored.answersBySet[setId]
      : outgoing.answersBySet[setId];
    if (chosen) answersBySet[setId] = chosen;
  }
  return {
    sourceMarkdown: pick('sourceMarkdown'),
    difficulty: pick('difficulty'),
    setId: pick('setId'),
    generationInput: pick('generationInput'),
    exercise: pick('exercise'),
    answers: pick('answers'),
    answersBySet,
    draftMarkdown: pick('draftMarkdown'),
    grade: pick('grade'),
    retryBlankIds: pick('retryBlankIds')
  };
}

/** The session a tab that loaded nothing starts from: every field empty. */
const EMPTY_SESSION: PersistedSession = {
  version: SESSION_VERSION,
  sourceMarkdown: '',
  difficulty: 45,
  setId: null,
  generationInput: null,
  exercise: null,
  answers: {},
  answersBySet: {},
  draftMarkdown: '',
  grade: null,
  retryBlankIds: []
};

/** Store the open session; false when the browser refused. */
export function saveSession(
  session: Omit<PersistedSession, 'version'>,
  storage: StorageLike | null = defaultStorage()
): boolean {
  let outgoing = session;
  if (storage) {
    try {
      const storedRaw = storage.getItem(STORAGE_KEY);
      // No recorded load counts as loading nothing: the empty session is the
      // base, so a stored session that changed since (or that this tab never
      // loaded) merges instead of being overwritten by this first save.
      const lastRaw = lastSessionByStorage.get(storage) ?? null;
      if (storedRaw !== null && storedRaw !== lastRaw) {
        const stored = parsePersistedSession(storedRaw);
        if (stored) {
          const base = parsePersistedSession(lastRaw) ?? EMPTY_SESSION;
          outgoing = mergeWithStored(base, stored, session);
        }
      }
    } catch {
      // A refused re-read leaves the outgoing session to save as it was.
    }
  }
  const text = serializeSession(outgoing);
  const saved = persist(STORAGE_KEY, () => text, undefined, storage);
  if (storage) lastSessionByStorage.set(storage, text);
  return saved;
}

export function clearSavedSession(storage: StorageLike | null = defaultStorage()): void {
  forgetWrite(STORAGE_KEY);
  if (storage) lastSessionByStorage.set(storage, null);
  if (!storage) return;
  try {
    storage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}

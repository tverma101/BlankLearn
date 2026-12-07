import type { LearnState } from '../core/study';

/** Per-set study progress, kept in this browser only. Keyed by the notes' hash. */
export type SetProgress = {
  starred: string[];
  /** Flashcards sorted into "know" / "still learning" this pass. */
  known: string[];
  learning: string[];
  mastery: LearnState['mastery'];
  testBest: number | null;
  /** Fastest match game, in tenths of a second. */
  matchBest: number | null;
  /** Number of cards when last opened, for the library's progress line. */
  cardCount: number | null;
};

const PREFIX = 'blanklearn:set:v1:';
const EMPTY: SetProgress = { starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null, cardCount: null };

function masteryOf(value: unknown): LearnState['mastery'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, 0 | 1 | 2 | 3] => /^card_[0-9a-f]{16}$/.test(entry[0]) && [0, 1, 2, 3].includes(entry[1] as number)
    )
  );
}

/** Load progress for one set, dropping anything malformed. */
export function loadProgress(setId: string): SetProgress {
  try {
    const raw = localStorage.getItem(PREFIX + setId);
    if (!raw) return { ...EMPTY };
    const value = JSON.parse(raw) as Partial<SetProgress>;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    return {
      starred: ids(value.starred),
      known: ids(value.known),
      learning: ids(value.learning),
      mastery: masteryOf(value.mastery),
      testBest: num(value.testBest),
      matchBest: num(value.matchBest),
      cardCount: num(value.cardCount)
    };
  } catch {
    return { ...EMPTY };
  }
}

export function saveProgress(setId: string, progress: SetProgress): void {
  try {
    localStorage.setItem(PREFIX + setId, JSON.stringify(progress));
  } catch {
    // Storage full or blocked: progress just isn't kept.
  }
}

export function clearProgress(setId: string): void {
  try {
    localStorage.removeItem(PREFIX + setId);
  } catch {
    // Nothing to clear.
  }
}

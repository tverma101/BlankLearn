import type { LearnState } from '../core/study';

/** Per-set study progress, kept in this browser only. Keyed by the notes' hash. */
export type SetProgress = {
  starred: string[];
  /** Flashcards sorted into "know" / "still learning" this pass. */
  known: string[];
  learning: string[];
  mastery: LearnState['mastery'];
  testBest: number | null;
};

const PREFIX = 'blanklearn:set:v1:';
const EMPTY: SetProgress = { starred: [], known: [], learning: [], mastery: {}, testBest: null };

export function loadProgress(setId: string): SetProgress {
  try {
    const raw = localStorage.getItem(PREFIX + setId);
    if (!raw) return { ...EMPTY };
    const value = JSON.parse(raw) as Partial<SetProgress>;
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    return {
      starred: ids(value.starred),
      known: ids(value.known),
      learning: ids(value.learning),
      mastery: value.mastery && typeof value.mastery === 'object' ? value.mastery : {},
      testBest: typeof value.testBest === 'number' ? value.testBest : null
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

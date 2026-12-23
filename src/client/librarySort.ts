/**
 * The order of the Notes page and of the sets and quizzes in Study. The choice is remembered in this browser
 * (blanklearn:library-sort); progress comes from storage, like the rows show.
 */
import { clientStorage } from './clientStorage';
import { dueCount } from './progress';
import type { RecentQuiz } from './recent';
import { loadProgress, type SetProgress } from './studyStore';

export type LibrarySort = 'recent' | 'az' | 'due' | 'mastery';
export const LIBRARY_SORT_KEY = 'blanklearn:library-sort';
export const LIBRARY_SORTS: ReadonlyArray<[LibrarySort, string]> = [
  ['recent', 'Recently studied'],
  ['az', 'A–Z'],
  ['due', 'Most due'],
  ['mastery', 'Least mastered']
];

export function readLibrarySort(): LibrarySort {
  try {
    const saved = clientStorage.getItem(LIBRARY_SORT_KEY);
    return LIBRARY_SORTS.find(([id]) => id === saved)?.[0] ?? 'recent';
  } catch {
    return 'recent';
  }
}

/** Share of a set's cards mastered in Learn; sets without cards count as unknown (-1). */
function masteredShare(progress: SetProgress): number {
  if (!progress.cardCount) return -1;
  return Object.values(progress.mastery).filter((level) => level === 3).length / progress.cardCount;
}

/** Sets in the chosen order. Ties fall back to the most recently studied first. */
export function sortLibrary(
  items: readonly RecentQuiz[],
  sort: LibrarySort,
  day: number,
  progressOf: (id: string) => SetProgress = loadProgress
): RecentQuiz[] {
  const byRecent = (a: RecentQuiz, b: RecentQuiz) => b.updatedAt - a.updatedAt;
  if (sort === 'recent') return [...items].sort(byRecent);
  if (sort === 'az') {
    return [...items].sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }) || byRecent(a, b));
  }
  // Sort keys are read once per set, not once per comparison.
  const progress = new Map(items.map((item) => [item.id, progressOf(item.id)]));
  if (sort === 'due') {
    const due = new Map(items.map((item) => [item.id, dueCount(progress.get(item.id)!, day)]));
    return [...items].sort((a, b) => due.get(b.id)! - due.get(a.id)! || byRecent(a, b));
  }
  // Least mastered first; sets whose cards were never counted go last.
  const share = new Map(items.map((item) => [item.id, masteredShare(progress.get(item.id)!)]));
  return [...items].sort((a, b) => {
    const x = share.get(a.id)!;
    const y = share.get(b.id)!;
    if (x < 0 !== y < 0) return x < 0 ? 1 : -1;
    return x - y || byRecent(a, b);
  });
}

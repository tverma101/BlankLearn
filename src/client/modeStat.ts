import type { ModeCard } from './games';
import { matchBestLabel, type StudyModeId } from './modes';
import type { SetProgress } from './studyStore';
import { recallBest } from './components/StudySet';

/** Where the learner is in a set's blanks: the sitting in progress, or its last check. */
export type BlanksStanding = { answered: number; total: number; score: { correct: number; total: number } | null };

/** Where the learner stands in a mode: words, and how far along they are (0 to 1) when that is a share of something. */
export type ModeStat = { label: string; part?: number };

const shareOf = (done: number, total: number, label: string, started = done > 0): ModeStat | null =>
  started && total > 0 ? { label, part: done / total } : null;
const bestPercent = (best: number | null): ModeStat | null => (best === null ? null : { label: `best ${best}%`, part: best / 100 });
const words = (label: string | null): ModeStat | null => (label ? { label } : null);

/** What the Study page shows under each mode for one set; null until it has been started, so no tile starts out showing zeros. */
export function modeStat(id: StudyModeId, cards: readonly ModeCard[], progress: SetProgress, blanks: BlanksStanding | null): ModeStat | null {
  const n = cards.length;
  switch (id) {
    case 'blanks': {
      if (!blanks) return null;
      const { answered, total, score } = blanks;
      // A finished check counts even at none right, like a test's 0%.
      if (score) return { label: `last check ${score.correct} of ${score.total}`, part: score.total ? score.correct / score.total : 0 };
      return shareOf(answered, total, `${answered} of ${total} answered`);
    }
    case 'flashcards': {
      // Only current cards count: an edited or deleted card's mark stays behind in storage (#358).
      const known = progress.known.filter((id) => cards.some((card) => card.id === id)).length;
      const learning = progress.learning.filter((id) => cards.some((card) => card.id === id)).length;
      return shareOf(known, n, `${known} of ${n} known`, known > 0 || learning > 0);
    }
    case 'learn': {
      const mastered = cards.filter((card) => card.id && progress.mastery[card.id] === 3).length;
      const started = cards.some((card) => card.id && (progress.mastery[card.id] ?? 0) > 0);
      return shareOf(mastered, n, `${mastered} of ${n} mastered`, mastered > 0 || started);
    }
    case 'test':
      return bestPercent(progress.testBest);
    case 'recall':
      return bestPercent(recallBest(progress));
    case 'match':
      return words(matchBestLabel(progress.matchBest, progress.memoryBest));
    default: {
      const best = progress.gameBest?.[id];
      return words(best === undefined ? null : `best ${best}`);
    }
  }
}

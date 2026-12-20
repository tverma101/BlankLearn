import type { ModeCard } from './games';
import { matchBestLabel, type StudyModeId } from './modes';
import type { SetProgress } from './studyStore';
import { recallBest } from './components/StudySet';

/** Where the learner is in a set's blanks: the sitting in progress, or its last check. */
export type BlanksStanding = { answered: number; total: number; score: string | null };

/** What the Study page shows under each mode: where the learner stands in it for one set. */
export function modeStat(id: StudyModeId, cards: readonly ModeCard[], progress: SetProgress, blanks: BlanksStanding | null): string | null {
  const n = cards.length;
  switch (id) {
    case 'blanks':
      if (!blanks) return null;
      if (blanks.score) return blanks.score;
      return blanks.total ? `${blanks.answered} of ${blanks.total} answered` : 'no blanks yet';
    case 'flashcards':
      // Only current cards count: an edited or deleted card's mark stays behind in storage (#358).
      return n ? `${progress.known.filter((known) => cards.some((card) => card.id === known)).length} of ${n} known` : null;
    case 'learn':
      return n ? `${cards.filter((card) => card.id && progress.mastery[card.id] === 3).length} of ${n} mastered` : null;
    case 'test':
      return progress.testBest === null ? null : `best ${progress.testBest}%`;
    case 'match':
      return matchBestLabel(progress.matchBest, progress.memoryBest);
    case 'recall': {
      const best = recallBest(progress);
      return best === null ? null : `best ${best}%`;
    }
    default: {
      const best = progress.gameBest?.[id];
      return best === undefined ? null : `best ${best}`;
    }
  }
}

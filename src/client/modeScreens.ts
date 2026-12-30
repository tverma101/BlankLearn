import { warm } from './lazyScreen';
import type { StudyModeId } from './modes';

/** Each mode is a screen of its own, downloaded when it is wanted, so a first visit to Home does not fetch every mode. */
export const MODE_SCREENS = {
  flashcards: () => import('./components/Flashcards'),
  learn: () => import('./components/Learn'),
  match: () => import('./components/MatchGame'),
  recall: () => import('./components/Recall'),
  test: () => import('./components/PracticeTest'),
  crossword: () => import('./components/Crossword'),
  truefalse: () => import('./components/TrueFalse'),
  assemble: () => import('./components/Assemble'),
  sort: () => import('./components/Sort')
};

/** The other screens of a set: its cards, and its notes with blanks. */
export const SET_PARTS = {
  cards: () => import('./components/SetCards'),
  blanks: () => import('./components/ClozeDocument')
};

/** Fetches a mode as the pointer or focus reaches its tile, so it opens without a wait. Opening it reports any failure. */
export function warmMode(mode: StudyModeId): void {
  if (mode in MODE_SCREENS) warm(MODE_SCREENS[mode as keyof typeof MODE_SCREENS]);
}

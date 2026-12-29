import type { StudyModeId } from './modes';

/**
 * The study modes. Spaced review (the Review screen) schedules what every mode
 * records. The learning method behind each is in modeMethods.ts: every page
 * loads this file, and only the Study page needs those.
 */
export const MODES: ReadonlyArray<{ id: StudyModeId; label: string; blurb: string; kind: 'study' | 'game' }> = [
  { id: 'blanks', label: 'Fill in blanks', blurb: 'Type the missing words in your own notes.', kind: 'study' },
  { id: 'flashcards', label: 'Flashcards', blurb: 'Flip cards and sort what you know.', kind: 'study' },
  { id: 'learn', label: 'Learn', blurb: 'Short rounds until you know every card.', kind: 'study' },
  { id: 'test', label: 'Test', blurb: 'A practice test, graded at the end.', kind: 'study' },
  { id: 'recall', label: 'Recall', blurb: 'Write all you remember, then see what you left out.', kind: 'study' },
  { id: 'match', label: 'Match', blurb: 'Pair each term with its definition.', kind: 'game' },
  { id: 'truefalse', label: 'True or false', blurb: 'Is this the right match? Call it.', kind: 'game' },
  { id: 'sort', label: 'Sort', blurb: 'Put each term under its heading.', kind: 'game' },
  { id: 'crossword', label: 'Crossword', blurb: 'Fill the grid from the definitions.', kind: 'game' },
  { id: 'assemble', label: 'Assemble', blurb: 'Rebuild the term from scrambled pieces.', kind: 'game' }
];
/** One colour per mode, the same as on the project page (styles.css .c-*). */
export const MODE_COLOR: Record<StudyModeId, string> = {
  blanks: 'c-lime',
  flashcards: 'c-cobalt',
  learn: 'c-violet',
  test: 'c-mint',
  match: 'c-amber',
  recall: 'c-coral',
  crossword: 'c-teal',
  truefalse: 'c-rose',
  assemble: 'c-sky',
  sort: 'c-peri'
};
export const modeLabel = (mode: StudyModeId | 'overview'): string => (mode === 'overview' ? 'Overview' : MODES.find((m) => m.id === mode)?.label ?? 'Overview');

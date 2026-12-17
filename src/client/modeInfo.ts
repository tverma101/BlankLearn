import type { StudyModeId } from './modes';

/**
 * The study modes, each named with the learning method it uses. Spaced review
 * (the Review screen) schedules what every mode records.
 */
export const MODES: ReadonlyArray<{ id: StudyModeId; label: string; blurb: string; method: string; why: string; kind: 'study' | 'game' }> = [
  { id: 'blanks', label: 'Fill in blanks', blurb: 'Type the missing words in your own notes.', method: 'Cloze deletion', why: 'Recalling a word in its own sentence ties it to the context you will need it in.', kind: 'study' },
  { id: 'flashcards', label: 'Flashcards', blurb: 'Flip cards and sort what you know.', method: 'Active recall', why: 'Answering before you flip is what makes a memory stick, more than rereading.', kind: 'study' },
  { id: 'learn', label: 'Learn', blurb: 'Short rounds until every card is mastered.', method: 'Mastery learning', why: 'Cards move from multiple choice to typed answers, and missed ones come back until you get them.', kind: 'study' },
  { id: 'test', label: 'Test', blurb: 'A practice test, graded at the end.', method: 'Retrieval practice', why: 'Mixed question types under test conditions show what you actually know.', kind: 'study' },
  { id: 'recall', label: 'Recall', blurb: 'Write all you remember, then see what you left out.', method: 'Free recall', why: 'Pulling everything from memory with no cues is the hardest and most durable kind of practice.', kind: 'study' },
  { id: 'match', label: 'Match', blurb: 'Pair terms and definitions against the clock.', method: 'Speed drill', why: 'Fast pairing builds quick, automatic links between a term and its meaning.', kind: 'game' },
  { id: 'memory', label: 'Memory', blurb: 'Flip face-down tiles to find each pair.', method: 'Concentration', why: 'Hunting for a pair you cannot see yet makes you hold term and meaning together in mind.', kind: 'game' },
  { id: 'truefalse', label: 'True or false', blurb: 'Is this the right match? Decide fast.', method: 'Rapid verification', why: 'Judging near-misses quickly sharpens the line between terms you tend to confuse.', kind: 'game' },
  { id: 'crossword', label: 'Crossword', blurb: 'Fill the grid from the definitions.', method: 'Cued recall', why: 'Spelling each term into crossing letters makes you produce it exactly, not just recognise it.', kind: 'game' },
  { id: 'assemble', label: 'Assemble', blurb: 'Rebuild the term from scrambled pieces.', method: 'Reconstruction', why: 'Putting a term, formula or phrase back together piece by piece makes you notice its exact parts.', kind: 'game' }
];
/** One colour per mode, the same as on the project page (styles.css .c-*). */
export const MODE_COLOR: Record<StudyModeId, string> = {
  blanks: 'c-lime',
  flashcards: 'c-cobalt',
  learn: 'c-violet',
  test: 'c-mint',
  match: 'c-amber',
  memory: 'c-sky',
  recall: 'c-coral',
  crossword: 'c-teal',
  truefalse: 'c-rose',
  assemble: 'c-amber'
};
export const modeLabel = (mode: StudyModeId | 'overview'): string => (mode === 'overview' ? 'Overview' : MODES.find((m) => m.id === mode)?.label ?? 'Overview');

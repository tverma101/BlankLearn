import type { StudyModeId } from './modes';

/** The learning method each mode uses, and why it works: a Study tile's tooltip. */
export const MODE_METHOD: Record<StudyModeId, string> = {
  blanks: 'Cloze deletion. Recalling a word in its own sentence ties it to the context you will need it in.',
  flashcards: 'Active recall. Answering before you flip is what makes a memory stick, more than rereading.',
  learn: 'Mastery learning. Cards move from multiple choice to typed answers, and missed ones come back until you get them.',
  test: 'Retrieval practice. Mixed question types under test conditions show what you actually know.',
  recall: 'Free recall. Pulling everything from memory with no cues is the hardest and most durable kind of practice.',
  match: 'Speed drill. Fast pairing builds quick links between a term and its meaning. Face down is harder: you hold both in mind while you hunt for the pair.',
  truefalse: 'Rapid verification. Judging near-misses quickly sharpens the line between terms you tend to confuse.',
  crossword: 'Cued recall. Spelling each term into crossing letters makes you produce it exactly, not just recognise it.',
  assemble: 'Reconstruction. Putting a term, formula or phrase back together piece by piece makes you notice its exact parts.',
  sort: 'Categorising. Deciding what goes with what shows you how the ideas fit together, not just what each one means.'
};

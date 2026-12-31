/**
 * Public card API for Markdown notes.
 *
 * The implementation is split by concern:
 * - `card-model.ts` owns card identity, deduplication and learner edits;
 * - `card-units.ts` turns parser blocks into mapped prose/table/sentence units;
 * - `card-definitions.ts` recognizes terms and definitions;
 * - `card-extraction.ts` applies the source-context admission rules.
 *
 * Keep this module a stable facade: callers should not need to know which
 * internal module owns a card concern.
 */

export {
  CLOZE_GAP,
  FACTS_VERSION,
  MAX_CARDS,
  addedCardId,
  applyCardEdits,
  applyCardEditsWithCounts,
  dedupeCards,
  droppedEditCounts,
  withFullText,
} from './card-model.js';
export type { CardEdits, CardKind, CardQuiz, StudyCard } from './card-model.js';
export { extractCardFacts, extractCards, extractFactTermRanges } from './card-extraction.js';
export type { ExtractedCardFacts } from './card-extraction.js';

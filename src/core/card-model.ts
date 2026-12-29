/**
 * The card model: the public study-card shape, stable identity, deduplication,
 * and learner edits. This module does not parse Markdown or decide what text
 * becomes a card; `card-extraction.ts` owns that.
 */

import { sha256Hex } from './hash.js';
import { promptStatesAnswer } from './leaks.js';
import { normalizeAnswer } from './normalize.js';
import { clean, oneLine, plain } from './card-text.js';
import { withDecoys, type CardDecoys } from './card-decoys.js';
import { withTopics, type CardTopic } from './card-topics.js';

export const FACTS_VERSION = 'blanklearn-facts-v1';
export const MAX_CARDS = 200;
export const CLOZE_GAP = '\\_\\_\\_\\_';

export type CardKind = 'definition' | 'cloze';

/** The quiz question a card was made from, when the learner's quiz still holds it. */
export type CardQuiz = {
  choices: string[];
  /** Index of the right choice. */
  answer: number;
  /** Why it's right, in Markdown; empty when unknown. */
  why: string;
};

export type StudyCard = {
  id: string;
  kind: CardKind;
  /** The answer side for cloze cards; the term for definitions. Markdown. */
  term: string;
  /** The definition, or the sentence with the term hidden. Markdown. */
  definition: string;
  /** The source sentence, unchanged. Markdown. */
  context: string;
  /** 1-based line in the notes. */
  line: number;
  quiz?: CardQuiz;
  /** Wrong answers written for this card, for games and choice questions. */
  decoys?: string[];
  /** What the card is about, one of the groups Sort sorts into. */
  topic?: string;
};

/** A learner's changes to the extracted cards. The notes never change. */
export type CardEdits = {
  /** New text for an extracted card, keyed by its id (progress stays with the id). */
  changed?: Record<string, { term: string; definition: string }>;
  /** Extracted cards the learner deleted, plus retired ids of edited/deleted added cards. */
  deleted?: string[];
  /** Cards the learner added or imported. */
  added?: Array<{ term: string; definition: string }>;
  /** Wrong answers written for cards, by term (an AI's look-alikes). */
  decoys?: CardDecoys[];
  /** Topics given to cards, by term. */
  topics?: CardTopic[];
};

export function cardId(kind: CardKind, term: string, definition: string): string {
  return `card_${sha256Hex(`${FACTS_VERSION}\u0000${kind}\u0000${term}\u0000${definition}`).slice(0, 16)}`;
}

/** Id of a learner-added card: stable for the same text. */
export function addedCardId(term: string, definition: string): string {
  return `card_${sha256Hex(`${FACTS_VERSION}\u0000added\u0000${oneLine(term)}\u0000${oneLine(definition)}`).slice(0, 16)}`;
}

/** A card whose own prompt already states the answer cannot make a fair
 * question in either direction. Extraction applies the same rule while it
 * builds a card; this covers edited, added and directly supplied cards. */
function cardStatesItsAnswer(card: StudyCard): boolean {
  const term = plain(card.term);
  const definition = plain(card.definition);
  return (
    promptStatesAnswer(definition, term) || promptStatesAnswer(term, definition)
  );
}

/**
 * One card per normalized term and one per normalized prompt/definition.
 * Two cards that share either side can only produce identical prompts or
 * duplicate answer options, so the first card in reading order wins. Empty
 * sides are dropped rather than treated as one shared empty value.
 */
export function dedupeCards(cards: readonly StudyCard[]): StudyCard[] {
  const seenTerms = new Set<string>();
  const seenDefinitions = new Set<string>();
  const out: StudyCard[] = [];
  for (const card of cards) {
    const term = normalizeAnswer(plain(card.term));
    const definition = normalizeAnswer(plain(card.definition));
    if (!term || !definition) continue;
    if (seenTerms.has(term) || seenDefinitions.has(definition)) continue;
    if (cardStatesItsAnswer(card)) continue;
    seenTerms.add(term);
    seenDefinitions.add(definition);
    out.push(card);
  }
  return out;
}

/**
 * Apply edits to extracted cards. Pure: same cards and edits, same result.
 * Cards whose normalized term or definition already exists are skipped. A
 * change keyed to a card the extraction no longer produces is kept as a
 * learner card, never dropped.
 */
function applyEditsCounted(
  cards: readonly StudyCard[],
  edits: CardEdits | undefined
): { cards: StudyCard[]; changed: number; added: number } {
  if (!edits) return { cards: dedupeCards(cards), changed: 0, added: 0 };
  const deleted = new Set(edits.deleted ?? []);
  const out: StudyCard[] = [];
  const seenTerms = new Set<string>();
  const seenDefinitions = new Set<string>();
  let droppedChanged = 0;
  let droppedAdded = 0;
  const add = (card: StudyCard): boolean => {
    const term = normalizeAnswer(plain(card.term));
    const definition = normalizeAnswer(plain(card.definition));
    if (!term || !definition || seenTerms.has(term) || seenDefinitions.has(definition)) return false;
    // Edited and added cards bypass extraction, so the same answer-visibility
    // rule has to live here too; otherwise `/api/test` can print the answer in
    // the question.
    if (cardStatesItsAnswer(card)) return false;
    if (out.length >= MAX_CARDS) return false;
    seenTerms.add(term);
    seenDefinitions.add(definition);
    out.push(card);
    return true;
  };
  // Card ids are content-derived, so an extraction change between versions
  // gives one card a new id and leaves a saved edit keyed to the old one. The
  // edit carries both sides, so keep the text the learner typed as their own
  // card instead of dropping it. Applied before extraction, it wins the
  // same-term dedupe against a refreshed version of the card it belongs to.
  const extracted = new Set(cards.map((card) => card.id));
  for (const [id, change] of Object.entries(edits.changed ?? {})) {
    if (extracted.has(id)) continue;
    if (deleted.has(id)) {
      droppedChanged += 1;
      continue;
    }
    const term = clean(change.term);
    const definition = clean(change.definition);
    if (!term || !definition) continue;
    if (!add({ id: addedCardId(term, definition), kind: 'definition', term, definition, context: '', line: 0 })) {
      droppedChanged += 1;
    }
  }
  for (const card of cards) {
    if (deleted.has(card.id)) continue;
    const change = edits.changed?.[card.id];
    const cleaned = change && clean(change.term) && clean(change.definition)
      ? { term: clean(change.term), definition: clean(change.definition) }
      : null;
    const next = cleaned ? { ...card, ...cleaned } : card;
    if (!add(next) && cleaned) droppedChanged += 1;
  }
  for (const added of edits.added ?? []) {
    const term = clean(added.term);
    const definition = clean(added.definition);
    if (!term || !definition) continue;
    if (!add({ id: addedCardId(term, definition), kind: 'definition', term, definition, context: '', line: 0 })) {
      droppedAdded += 1;
    }
  }
  return { cards: out, changed: droppedChanged, added: droppedAdded };
}

export function applyCardEdits(cards: readonly StudyCard[], edits: CardEdits | undefined): StudyCard[] {
  return withTopics(withDecoys(applyEditsCounted(cards, edits).cards, edits?.decoys), edits?.topics);
}

/**
 * Apply edits and report dropped-edit counts in one pass, avoiding duplicate
 * normalization and answer-visibility scans on study API requests.
 */
export function applyCardEditsWithCounts(
  cards: readonly StudyCard[],
  edits: CardEdits | undefined
): { cards: StudyCard[]; droppedEdits: { changed: number; added: number } } {
  const { cards: edited, changed, added } = applyEditsCounted(cards, edits);
  return {
    cards: withTopics(withDecoys(edited, edits?.decoys), edits?.topics),
    droppedEdits: { changed, added }
  };
}

/**
 * How many saved edits `applyCardEdits` would leave out: changes whose new
 * text never reaches the result (duplicate, answer leaking into the prompt,
 * over the card cap, or a change to a deleted card) and added cards likewise
 * missing. An edit counts as applied when its cleaned text is in the result,
 * so an unchanged edit (the original kept) is not a loss.
 */
export function droppedEditCounts(
  cards: readonly StudyCard[],
  edits: CardEdits | undefined
): { changed: number; added: number } {
  const { changed, added } = applyEditsCounted(cards, edits);
  return { changed, added };
}

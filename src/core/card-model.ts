/**
 * The card model: the public study-card shape, stable identity, deduplication,
 * and learner edits. This module does not parse Markdown or decide what text
 * becomes a card; `card-extraction.ts` owns that.
 */

import { sha256Hex } from './hash.js';
import { promptStatesAnswer } from './leaks.js';
import { normalizeAnswer } from './normalize.js';
import { clean, plain } from './card-text.js';

export const FACTS_VERSION = 'blanklearn-facts-v1';
export const MAX_CARDS = 200;
export const CLOZE_GAP = '\\_\\_\\_\\_';

export type CardKind = 'definition' | 'cloze';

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
};

/** A learner's changes to the extracted cards. The notes never change. */
export type CardEdits = {
  /** New text for an extracted card, keyed by its id (progress stays with the id). */
  changed?: Record<string, { term: string; definition: string }>;
  /** Extracted cards the learner deleted. */
  deleted?: string[];
  /** Cards the learner added or imported. */
  added?: Array<{ term: string; definition: string }>;
};

export function cardId(kind: CardKind, term: string, definition: string): string {
  return `card_${sha256Hex(`${FACTS_VERSION}\u0000${kind}\u0000${term}\u0000${definition}`).slice(0, 16)}`;
}

/** Id of a learner-added card: stable for the same text. */
export function addedCardId(term: string, definition: string): string {
  return `card_${sha256Hex(`${FACTS_VERSION}\u0000added\u0000${clean(term)}\u0000${clean(definition)}`).slice(0, 16)}`;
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
export function applyCardEdits(cards: readonly StudyCard[], edits: CardEdits | undefined): StudyCard[] {
  if (!edits) return dedupeCards(cards);
  const deleted = new Set(edits.deleted ?? []);
  const out: StudyCard[] = [];
  const seenTerms = new Set<string>();
  const seenDefinitions = new Set<string>();
  const add = (card: StudyCard): void => {
    const term = normalizeAnswer(plain(card.term));
    const definition = normalizeAnswer(plain(card.definition));
    if (!term || !definition || seenTerms.has(term) || seenDefinitions.has(definition)) return;
    // Edited and added cards bypass extraction, so the same answer-visibility
    // rule has to live here too; otherwise `/api/test` can print the answer in
    // the question.
    if (cardStatesItsAnswer(card)) return;
    if (out.length >= MAX_CARDS) return;
    seenTerms.add(term);
    seenDefinitions.add(definition);
    out.push(card);
  };
  // Card ids are content-derived, so an extraction change between versions
  // gives one card a new id and leaves a saved edit keyed to the old one. The
  // edit carries both sides, so keep the text the learner typed as their own
  // card instead of dropping it. Applied before extraction, it wins the
  // same-term dedupe against a refreshed version of the card it belongs to.
  const extracted = new Set(cards.map((card) => card.id));
  for (const [id, change] of Object.entries(edits.changed ?? {})) {
    if (extracted.has(id) || deleted.has(id)) continue;
    const term = clean(change.term);
    const definition = clean(change.definition);
    if (!term || !definition) continue;
    add({ id: addedCardId(term, definition), kind: 'definition', term, definition, context: '', line: 0 });
  }
  for (const card of cards) {
    if (deleted.has(card.id)) continue;
    const change = edits.changed?.[card.id];
    const next = change && clean(change.term) && clean(change.definition)
      ? { ...card, term: clean(change.term), definition: clean(change.definition) }
      : card;
    add(next);
  }
  for (const added of edits.added ?? []) {
    const term = clean(added.term);
    const definition = clean(added.definition);
    if (!term || !definition) continue;
    add({ id: addedCardId(term, definition), kind: 'definition', term, definition, context: '', line: 0 });
  }
  return out;
}

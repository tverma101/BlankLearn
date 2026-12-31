/**
 * What names a card, and the limits every screen shares. Apart from
 * `card-model.ts` so the app's first download does not bring the answer-leak
 * and word-form rules with it.
 */

import { oneLine } from './card-text.js';
import { sha256Hex } from './hash.js';

export const FACTS_VERSION = 'blanklearn-facts-v1';
export const MAX_CARDS = 200;
export const CLOZE_GAP = '\\_\\_\\_\\_';

export type CardKind = 'definition' | 'cloze';

export function cardId(kind: CardKind, term: string, definition: string): string {
  return `card_${sha256Hex(`${FACTS_VERSION}\u0000${kind}\u0000${term}\u0000${definition}`).slice(0, 16)}`;
}

/** Id of a learner-added card: stable for the same text. */
export function addedCardId(term: string, definition: string): string {
  return `card_${sha256Hex(`${FACTS_VERSION}\u0000added\u0000${oneLine(term)}\u0000${oneLine(definition)}`).slice(0, 16)}`;
}

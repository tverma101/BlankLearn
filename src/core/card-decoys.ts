/**
 * Decoys: wrong answers written for a card ("Anabolism" for Catabolism), so
 * its games and choice questions can tempt with look-alikes instead of
 * whatever the set's other cards happen to hold. They are optional: a card
 * without any gets its wrong answers from the other cards, as before.
 *
 * They are kept in the card edits by term, not by card id, so they follow a
 * card through merges and re-extraction, and stop applying when its term
 * becomes something else.
 */

import { oneLine, plain } from './card-text.js';
import { normalizeAnswer } from './normalize.js';

export type CardDecoys = { term: string; wrong: string[] };

/** Most decoys one card keeps. */
export const MAX_DECOYS = 6;
/** Longest decoy kept; a longer one is an explanation, not an answer. */
export const MAX_DECOY_CHARS = 200;
/** Most cards with decoys in one set, the same as its card limit. */
export const MAX_DECOY_CARDS = 200;

const keyOf = (text: string) => normalizeAnswer(plain(text));

/** The usable decoys in a list from anywhere (an AI, a backup, a link): text, tidy, different from each other and from `answers`. */
export function cleanDecoys(value: unknown, answers: readonly string[] = []): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set(answers.map(keyOf));
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const text = oneLine(entry);
    const key = keyOf(text);
    if (!key || [...text].length > MAX_DECOY_CHARS || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length === MAX_DECOYS) break;
  }
  return out;
}

/** Stored decoys read back safely: rows that name a term and still hold a decoy. */
export function decoysOf(value: unknown): CardDecoys[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((row): CardDecoys[] => {
      const { term, wrong } = (row && typeof row === 'object' ? row : {}) as Partial<CardDecoys>;
      if (typeof term !== 'string' || !term.trim() || [...term].length > 1_000) return [];
      const kept = cleanDecoys(wrong, [term]);
      return kept.length ? [{ term, wrong: kept }] : [];
    })
    .slice(-MAX_DECOY_CARDS);
}

/** Both lists together: a card in both keeps its own decoys and gains the new ones it has room for. */
export function mergeDecoys(held: readonly CardDecoys[] | undefined, more: readonly CardDecoys[] | undefined): CardDecoys[] {
  const byTerm = new Map<string, CardDecoys>();
  for (const { term, wrong } of [...(held ?? []), ...(more ?? [])]) {
    const key = keyOf(term);
    const before = byTerm.get(key);
    byTerm.set(key, { term: before?.term ?? term, wrong: [...(before?.wrong ?? []), ...wrong] });
  }
  return decoysOf([...byTerm.values()]);
}

/** Cards with the decoys kept for their terms. A decoy that is really the card's answer is left out. */
export function withDecoys<T extends { term: string; definition: string }>(cards: readonly T[], decoys: readonly CardDecoys[] | undefined): Array<T & { decoys?: string[] }> {
  if (!decoys?.length) return [...cards];
  const byTerm = new Map(decoys.map(({ term, wrong }) => [keyOf(term), wrong]));
  return cards.map((card) => {
    const wrong = cleanDecoys(byTerm.get(keyOf(card.term)), [card.term, card.definition]);
    return wrong.length ? { ...card, decoys: wrong } : card;
  });
}

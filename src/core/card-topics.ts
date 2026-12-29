/**
 * Topics: what a card is about ("Parts of a class"), so a set made only of
 * cards can be sorted into groups as notes are by their headings. Optional,
 * and kept in the card edits by term, as decoys are (card-decoys.ts).
 */

import { oneLine, plain } from './card-text.js';
import { normalizeAnswer } from './normalize.js';

export type CardTopic = { term: string; topic: string };

/** Longest topic kept; it is a group's name, not a sentence. */
export const MAX_TOPIC_CHARS = 60;
/** Most cards with a topic in one set, the same as its card limit. */
export const MAX_TOPIC_CARDS = 200;

const keyOf = (text: string) => normalizeAnswer(plain(text));

/** A topic from anywhere (an AI, a backup, a form), tidy, or '' when it cannot be one. */
export function cleanTopic(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = oneLine(value);
  return keyOf(text) && [...text].length <= MAX_TOPIC_CHARS ? text : '';
}

/** Stored topics read back safely. A term named twice keeps its last topic. */
export function topicsOf(value: unknown): CardTopic[] {
  if (!Array.isArray(value)) return [];
  const byTerm = new Map<string, CardTopic>();
  for (const row of value) {
    const { term, topic } = (row && typeof row === 'object' ? row : {}) as Partial<CardTopic>;
    if (typeof term !== 'string' || [...term].length > 1_000 || !keyOf(term)) continue;
    const kept = cleanTopic(topic);
    if (kept) byTerm.set(keyOf(term), { term, topic: kept });
  }
  return [...byTerm.values()].slice(-MAX_TOPIC_CARDS);
}

/** Both lists together. A card that already has a topic keeps it. */
export const mergeTopics = (held: readonly CardTopic[] | undefined, more: readonly CardTopic[] | undefined): CardTopic[] =>
  topicsOf([...(more ?? []), ...(held ?? [])]);

/** The list with one card's topic set, or taken away when `topic` is empty. */
export function setTopic(held: readonly CardTopic[] | undefined, term: string, topic: string): CardTopic[] {
  const rest = (held ?? []).filter((row) => keyOf(row.term) !== keyOf(term));
  return topicsOf([...rest, { term, topic }]);
}

/** Cards with the topics kept for their terms. */
export function withTopics<T extends { term: string }>(cards: readonly T[], topics: readonly CardTopic[] | undefined): Array<T & { topic?: string }> {
  if (!topics?.length) return [...cards];
  const byTerm = new Map(topics.map(({ term, topic }) => [keyOf(term), topic]));
  return cards.map((card) => {
    const topic = byTerm.get(keyOf(card.term));
    return topic ? { ...card, topic } : card;
  });
}

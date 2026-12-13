/**
 * Pure logic for True or false: a rapid-verification game. Each claim shows
 * one term with one definition; the learner stamps it VALID (true) or
 * INVALID (false). About half the claims pair a term with its own
 * definition. The rest pair it with a confusable definition from another
 * card — one that shares words with the right definition or is a similar
 * length, so the game trains fine distinctions rather than obvious
 * nonsense. No React, clocks or randomness in here: callers pass a seeded
 * `random`, so a deal is exact in tests, as in games.ts. Pairs are on the
 * client by design (SEC-1: game modes, like Match and Memory).
 */

import type { StudyCard } from '../core/facts';
import { foldCardKey } from './foldKey';
import { GAME_MIN_CARDS, distinctMemoryCards } from './games';

/** Most statements in one round. */
export const TRUEFALSE_ROUND = 16;
/** Fewest distinct cards a round needs. */
export const TRUEFALSE_MIN_CARDS = GAME_MIN_CARDS;
/** Milliseconds to judge one claim outside calm mode. */
export const TRUEFALSE_TIME_MS = 7_000;
/** How long the correct pairing stays up after a false claim (or a wrong judgement). */
export const TRUEFALSE_REVEAL_MS = 1_500;
/** How long the stamp alone stays up after a right judgement of a true claim. */
export const TRUEFALSE_STAMP_MS = 650;
/** Horizontal swipe distance (px) that counts as an answer. */
export const TRUEFALSE_SWIPE_PX = 56;
/** Longest run of one verdict allowed in a deal. */
export const TRUEFALSE_MAX_RUN = 3;

export type TrueFalseClaim = {
  /** The card the term belongs to; a miss is recorded against this card. */
  cardId: string;
  term: string;
  /** The definition shown in the claim: the card's own, or another card's. */
  shownDefinition: string;
  /** The term's own definition, revealed after the answer. */
  correctDefinition: string;
  /** True when the shown definition is the term's own. */
  isTrue: boolean;
  /** The card whose definition is shown on a false claim; null on a true one. */
  wrongCardId: string | null;
};

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * Cards usable in this game: first card per id, then no two sharing a term
 * or a definition (the Match/Memory rule in games.ts). A shuffled greedy
 * pass can in a pathological set keep fewer pairs than the plain order, so
 * the deal falls back to plain order when the shuffle keeps too few.
 */
export function usableTrueFalseCards(cards: readonly StudyCard[], random: () => number): StudyCard[] {
  const byId = new Map<string, StudyCard>();
  for (const card of cards) if (!byId.has(card.id)) byId.set(card.id, card);
  const deduped = [...byId.values()];
  const shuffled = distinctMemoryCards(shuffle(deduped, random));
  return shuffled.length >= TRUEFALSE_MIN_CARDS ? shuffled : distinctMemoryCards(deduped);
}

/** Small function words carry no distinction between definitions. */
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'of', 'to', 'in', 'on', 'is', 'are', 'was', 'were', 'be', 'been',
  'and', 'or', 'for', 'with', 'by', 'at', 'as', 'it', 'its', 'this', 'that', 'these',
  'those', 'from', 'into', 'than', 'then', 'so', 'such'
]);

/** Content words of a definition: lowercase letter/digit runs (unicode-aware), minus stop words. */
export function definitionWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const match of text.toLowerCase().matchAll(/[\p{L}\p{N}]+/gu)) {
    const word = match[0];
    if (!STOP_WORDS.has(word)) words.add(word);
  }
  return words;
}

/**
 * How confusable a wrong definition is against the right one: shared
 * content words dominate (an overlap coefficient over the smaller word
 * set), then similar length. Ranges 0 (nothing alike) to about 3.
 */
export function confusableScore(right: string, candidate: string, rightWords?: ReadonlySet<string>, candidateWords?: ReadonlySet<string>): number {
  const a = rightWords ?? definitionWords(right);
  const b = candidateWords ?? definitionWords(candidate);
  let shared = 0;
  for (const word of b) if (a.has(word)) shared += 1;
  const overlap = a.size && b.size ? shared / Math.min(a.size, b.size) : 0;
  const longer = Math.max(right.length, candidate.length, 1);
  const lengthFit = 1 - Math.abs(right.length - candidate.length) / longer;
  return 2 * overlap + lengthFit;
}

/**
 * The most confusable wrong definition for `card` from `pool`: another
 * card (never the card itself, never a definition that folds to the same
 * text — case, spacing or punctuation variants of the right definition
 * would make a "false" claim actually true). Ties go to the pool order
 * the caller dealt, which the caller shuffles with the seeded random.
 */
export function pickConfusable(card: StudyCard, pool: readonly StudyCard[]): StudyCard | null {
  const rightWords = definitionWords(card.definition);
  const rightKey = foldCardKey(card.definition);
  let best: StudyCard | null = null;
  let bestScore = -1;
  for (const other of pool) {
    if (other.id === card.id || foldCardKey(other.definition) === rightKey) continue;
    const score = confusableScore(card.definition, other.definition, rightWords);
    if (score > bestScore) {
      bestScore = score;
      best = other;
    }
  }
  return best;
}

/**
 * A verdict pattern for `count` claims: as even as possible (the extra
 * claim on an odd count is true), shuffled with the seeded random, then
 * repaired until no verdict repeats more than TRUEFALSE_MAX_RUN times.
 * Counts differ by at most one, so an alternating pattern always exists
 * and is the fallback if repair swaps run out.
 */
export function arrangeVerdicts(count: number, random: () => number): boolean[] {
  if (count <= 0) return [];
  const trues = Math.ceil(count / 2);
  const pattern = shuffle([...Array<boolean>(trues).fill(true), ...Array<boolean>(count - trues).fill(false)], random);
  const maxRunAt = (values: readonly boolean[]): number => {
    let worst = 1;
    let run = 1;
    for (let i = 1; i < values.length; i += 1) {
      run = values[i] === values[i - 1] ? run + 1 : 1;
      if (run > worst) worst = run;
    }
    return worst;
  };
  for (let attempt = 0; attempt < 200 && maxRunAt(pattern) > TRUEFALSE_MAX_RUN; attempt += 1) {
    // Find the first over-long run, then swap one of its inner positions
    // with an opposite verdict outside it.
    let start = 0;
    for (let i = 1; i <= pattern.length; i += 1) {
      if (i === pattern.length || pattern[i] !== pattern[start]) {
        if (i - start > TRUEFALSE_MAX_RUN) {
          const inside = start + 1 + Math.floor(random() * (i - start - 1));
          const outside: number[] = [];
          for (let j = 0; j < pattern.length; j += 1) {
            if ((j < start || j >= i) && pattern[j] !== pattern[inside]) outside.push(j);
          }
          if (outside.length) {
            const j = outside[Math.floor(random() * outside.length)]!;
            [pattern[inside], pattern[j]] = [pattern[j]!, pattern[inside]!];
          }
          break;
        }
        start = i;
      }
    }
  }
  if (maxRunAt(pattern) > TRUEFALSE_MAX_RUN) {
    // Alternating fallback: with counts this even it can never repeat thrice.
    const pool = [...pattern];
    const first = pool.includes(true) && (!pool.includes(false) || random() < 0.5) ? true : false;
    const out: boolean[] = [];
    let want = first;
    while (pool.length) {
      let at = pool.indexOf(want);
      if (at < 0) at = 0;
      out.push(pool.splice(at, 1)[0]!);
      want = !want;
    }
    return out;
  }
  return pattern;
}

/**
 * Deal up to `count` claims (default TRUEFALSE_ROUND): distinct terms,
 * about half true, no verdict more than TRUEFALSE_MAX_RUN in a row, and a
 * false claim's definition is the most confusable other card's in the
 * usable pool. Returns [] when the set cannot field a round (fewer than
 * TRUEFALSE_MIN_CARDS cards with distinct terms and definitions).
 */
export function buildClaims(
  cards: readonly StudyCard[],
  random: () => number,
  count: number = TRUEFALSE_ROUND
): TrueFalseClaim[] {
  const pool = usableTrueFalseCards(cards, random);
  const picked = pool.slice(0, Math.max(0, count));
  if (picked.length < TRUEFALSE_MIN_CARDS) return [];
  const verdicts = arrangeVerdicts(picked.length, random);
  // Word sets once per pool card: scoring every candidate of a 300-card
  // set reuses these instead of re-tokenising.
  const wordsById = new Map(pool.map((card) => [card.id, definitionWords(card.definition)]));
  return picked.map((card, i) => {
    const isTrue = verdicts[i]!;
    if (isTrue) {
      return { cardId: card.id, term: card.term, shownDefinition: card.definition, correctDefinition: card.definition, isTrue, wrongCardId: null };
    }
    const rightWords = wordsById.get(card.id)!;
    const rightKey = foldCardKey(card.definition);
    let wrong: StudyCard | null = null;
    let bestScore = -1;
    for (const other of pool) {
      if (other.id === card.id || foldCardKey(other.definition) === rightKey) continue;
      const score = confusableScore(card.definition, other.definition, rightWords, wordsById.get(other.id));
      if (score > bestScore) {
        bestScore = score;
        wrong = other;
      }
    }
    // The pool holds distinct definitions, so a wrong card always exists
    // here; the fallback keeps the type honest if that ever changes.
    const shown = wrong ?? card;
    return {
      cardId: card.id,
      term: card.term,
      shownDefinition: shown.definition,
      correctDefinition: card.definition,
      isTrue: shown.id === card.id,
      wrongCardId: shown.id === card.id ? null : shown.id
    };
  });
}

/**
 * Points for one judgement: 100 for right, plus a streak bonus of 10 per
 * streak step past the first (the second right answer in a row earns +10,
 * the sixth and beyond +50), plus a speed bonus of up to 50 outside calm
 * mode, scaled by the fraction of the claim's time left. Always an
 * integer; a wrong judgement or a time-out earns 0.
 */
export function trueFalsePoints(args: {
  correct: boolean;
  /** Streak length including this answer (1 for the first right answer). */
  streak: number;
  remainingMs: number;
  timeMs: number;
  calm: boolean;
}): number {
  if (!args.correct) return 0;
  const streakBonus = Math.min(50, 10 * Math.max(0, args.streak - 1));
  const speedBonus = args.calm || args.timeMs <= 0 ? 0 : Math.round(50 * Math.min(1, Math.max(0, args.remainingMs / args.timeMs)));
  return 100 + streakBonus + speedBonus;
}

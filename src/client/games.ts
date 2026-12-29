/**
 * Pure logic for the card games: question dealing and the memory deal. Keeping
 * this free of React and clocks lets tests inject a seeded `random` and
 * check exact outcomes, the same way Match deals its tiles. True or false
 * pairs a term with a definition to judge, and Memory deals each card's two
 * sides as tiles, so the pairs are on the client by
 * design (SEC-1: game modes, like Match) and no test/learn answer key is
 * involved.
 */

import type { StudyCard } from '../core/facts';
import { usableAssembleCards, ASSEMBLE_MIN_CARDS } from './assemble';
import { buildCrossword, usableCandidates, CROSSWORD_MIN_TERMS } from './crossword';
import { foldCardKey } from './foldKey';
import type { StudyModeId } from './modes';
import { SORT_NEEDS, sortGroups } from './sort';

/** Fewest cards a round needs: one answer plus three distinct distractors. */
export const GAME_MIN_CARDS = 4;

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}
/**
 * Whether these cards can field a True or false round: at least
 * GAME_MIN_CARDS distinct cards, with at least that many distinct terms and
 * definition-side texts, so every question can offer distinct prompts and
 * distinct distractors.
 */
export function gameEligible(cards: readonly StudyCard[]): boolean {
  const ids = new Set<string>();
  const terms = new Set<string>();
  const definitions = new Set<string>();
  for (const card of cards) {
    ids.add(card.id);
    terms.add(card.term);
    definitions.add(card.definition);
  }
  return ids.size >= GAME_MIN_CARDS && terms.size >= GAME_MIN_CARDS && definitions.size >= GAME_MIN_CARDS;
}

/* ── Match with tiles face down (a memory board) ──────────────────── */

/** Fewest pairs a Memory deal needs. */
export const MEMORY_MIN_PAIRS = 3;
/** Pairs in a default Memory deal. */
export const MEMORY_DEFAULT_PAIRS = 6;
/** Pairs in a large Memory deal, offered when the set has enough usable cards. */
export const MEMORY_MAX_PAIRS = 8;

/** One tile of a Memory board: a card's term side or its definition side. */
export type MemoryTile = { key: string; cardId: string; side: 'term' | 'definition'; text: string };

/**
 * Cards usable as Memory pairs: no two share a term or a definition, so
 * every tile text is unique on its side (the same rule Match deals by).
 * Sharing is judged on folded text (foldCardKey): terms or definitions
 * differing only by case, spacing or punctuation are still the same
 * prompt, and keeping both would deal ambiguous pairs. Which cards
 * survive a shared term or definition depends on order, as in Match;
 * the deal shuffles first, so tests seed the random.
 */
export function distinctMemoryCards(cards: readonly StudyCard[]): StudyCard[] {
  const terms = new Set<string>();
  const definitions = new Set<string>();
  return cards.filter((card) => {
    const termKey = foldCardKey(card.term);
    const definitionKey = foldCardKey(card.definition);
    if (terms.has(termKey) || definitions.has(definitionKey)) return false;
    terms.add(termKey);
    definitions.add(definitionKey);
    return true;
  });
}

/** Whether these cards can field a Memory deal: at least MEMORY_MIN_PAIRS usable pairs. */
export function memoryEligible(cards: readonly StudyCard[]): boolean {
  return distinctMemoryCards(cards).length >= MEMORY_MIN_PAIRS;
}

/* ── Per-mode minimums ───────────────────────────────────────────────── */

/** A card as the per-mode minimum checks need it: term and definition, plus id when cards carry one. StudyCards and plain pairs both fit. */
export type ModeCard = { term: string; definition: string; id?: string; line?: number; kind?: StudyCard['kind']; topic?: string };

/** What the per-mode checks read of a card the engine made. */
export const modeCard = ({ id, term, definition, line, kind, topic }: StudyCard): ModeCard => ({ id, term, definition, line, kind, topic });

/** Modes with a card minimum; every other mode opens on any set. */
export const GATED_GAME_MODES: readonly StudyModeId[] = ['match', 'crossword', 'truefalse', 'assemble', 'sort'];

const MODE_LABEL: Partial<Record<StudyModeId, string>> = {
  match: 'Match',
  crossword: 'Crossword',
  truefalse: 'True or false',
  assemble: 'Assemble'
};

/**
 * Why `cards` cannot field `mode`, or null when it can. The AI reads this
 * (from open_screen and create results) and tops the set up instead of
 * opening a screen that can only refuse. Minimums mirror the screens:
 * Match 2 distinct pairs (3 with tiles face down; the screen falls back to face up), True or false a full gameEligible
 * round, Assemble 3 different cards,
 * Crossword 3 terms of 2-15 letters (spaces, hyphens and apostrophes
 * removed, letters only). Sort reads its groups from the headings of `notes`
 * or the topics on the cards, so without either it has none.
 */
export function modeShortfall(mode: StudyModeId, cards: readonly ModeCard[], notes?: string | null): string | null {
  const label = MODE_LABEL[mode] ?? mode;
  // The eligibility helpers want StudyCards; only id, term and definition
  // are read, so id-less pairs get a positional id each.
  const list = cards.map((card, i) => ({ id: card.id ?? `mode-card-${i}`, term: card.term, definition: card.definition }));
  const study = list as unknown as StudyCard[];
  switch (mode) {
    case 'match': {
      // Match deals raw-distinct pairs (Match.tsx distinctPairs), not folded ones.
      const terms = new Set<string>();
      const definitions = new Set<string>();
      const usable = list.filter((card) => {
        if (terms.has(card.term) || definitions.has(card.definition)) return false;
        terms.add(card.term);
        definitions.add(card.definition);
        return true;
      }).length;
      return usable >= 2 ? null : `${label} needs 2 pairs with different terms and definitions; this set has ${usable}`;
    }
    case 'truefalse': {
      if (mode === 'truefalse' && gameEligible(study)) {
        // The screen also wants that many cards once case twins are folded
        // together (TRUEFALSE_MIN_CARDS is GAME_MIN_CARDS; truefalse.ts imports this file).
        const folded = distinctMemoryCards(study).length;
        return folded >= GAME_MIN_CARDS ? null : `${label} needs ${GAME_MIN_CARDS} cards with different terms and definitions; this set has ${folded}`;
      }
      if (gameEligible(study)) return null;
      const usable = Math.min(
        new Set(list.map((c) => c.id)).size,
        new Set(list.map((c) => c.term)).size,
        new Set(list.map((c) => c.definition)).size
      );
      return `${label} needs ${GAME_MIN_CARDS} cards with different terms and definitions; this set has ${usable}`;
    }
    // Assemble and Crossword count by their own screens'
    // eligibility (distinct folded terms/definitions, tokenisable term,
    // crossword-fit terms), so the gate never promises a mode the screen
    // itself would refuse.
    case 'assemble': {
      const usable = usableAssembleCards(study).length;
      return usable >= ASSEMBLE_MIN_CARDS ? null : `${label} needs ${ASSEMBLE_MIN_CARDS} different cards; this set has ${usable}`;
    }
    case 'crossword': {
      const candidates = usableCandidates(study).candidates;
      const usable = candidates.length;
      if (usable < CROSSWORD_MIN_TERMS) {
        return `Crossword needs ${CROSSWORD_MIN_TERMS} terms of 2-15 letters (letters only; spaces, hyphens and apostrophes are removed); this set has ${usable}`;
      }
      // The screen refuses a grid that places too few terms; terms that share
      // no letters never cross, whatever the deal. A few fixed seeds stand in
      // for the screen's retries.
      for (const seed of CROSSWORD_PROBE_SEEDS) {
        const built = buildCrossword(candidates, seededRandom(seed));
        if (built && built.entries.length >= CROSSWORD_MIN_TERMS) return null;
      }
      return `Crossword needs ${CROSSWORD_MIN_TERMS} terms that share letters so they can cross; these terms do not`;
    }
    case 'sort':
      return sortGroups(cards, notes).length ? null : SORT_NEEDS;
    default:
      return null;
  }
}

const CROSSWORD_PROBE_SEEDS = [1, 2, 3, 4, 5];

/** A small deterministic generator (mulberry32) for the crossword readiness probe. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The gated game modes these cards can already field, in mode order. */
export function gameModesReady(cards: readonly ModeCard[], notes?: string): StudyModeId[] {
  return GATED_GAME_MODES.filter((mode) => modeShortfall(mode, cards, notes) === null);
}

/**
 * Deal a board of `pairs` pairs (fewer when the set has fewer usable
 * cards): shuffle the cards, keep the distinct pairs, then deal each
 * card's term and definition tiles in a shuffled order.
 */
export function dealMemory(cards: readonly StudyCard[], random: () => number, pairs: number = MEMORY_DEFAULT_PAIRS): MemoryTile[] {
  const picked = distinctMemoryCards(shuffle(cards, random)).slice(0, Math.max(0, pairs));
  const tiles = picked.flatMap((card): MemoryTile[] => [
    { key: `${card.id}:t`, cardId: card.id, side: 'term', text: card.term },
    { key: `${card.id}:d`, cardId: card.id, side: 'definition', text: card.definition }
  ]);
  return shuffle(tiles, random);
}

/** Two different tiles belong to the same card. */
export function isMemoryMatch(a: MemoryTile, b: MemoryTile): boolean {
  return a.key !== b.key && a.cardId === b.cardId;
}

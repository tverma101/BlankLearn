/**
 * Pure logic for Bond Lab: dealing the bench, how confident play earns
 * stronger bonds, which bonds the heat breaks, scoring, and the chemistry
 * flavour (plain-formula detection for subscripts and element-tile colours).
 * No React and no clocks inside: randomness and timings arrive as parameters,
 * so tests seed them, as in games.ts. Pairs are on the client by design
 * (SEC-1: game modes, like Match and Memory); no answer key is stored.
 */

import type { StudyCard } from '../core/facts';
import { ELEMENT_SYMBOLS } from './elements';
import { distinctMemoryCards } from './games';

/* ── Dealing ───────────────────────────────────────────────────────── */

export const BOND_MIN_PAIRS = 3;
/** Pairs in a full Bond Lab deal (fewer on a small set). */
export const BOND_MAX_PAIRS = 8;

export type BondPiece = {
  key: string;
  cardId: string;
  side: 'term' | 'definition';
  text: string;
};

export type BondDeal = {
  /** The picked cards, one molecule each. */
  cards: StudyCard[];
  /** Every card's two pieces on the bench, in a shuffled order. */
  pieces: BondPiece[];
};

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** Whether these cards can field a Bond Lab round: at least BOND_MIN_PAIRS distinct pairs. */
export function bondsEligible(cards: readonly StudyCard[]): boolean {
  return distinctMemoryCards(cards).length >= BOND_MIN_PAIRS;
}

/** How many pairs a set can field (capped at BOND_MAX_PAIRS), for the intro message. */
export const bondUsablePairs = (cards: readonly StudyCard[]): number =>
  Math.min(BOND_MAX_PAIRS, distinctMemoryCards(cards).length);

/**
 * Deal a bench: shuffle the cards, keep the distinct pairs (no two share a
 * term or a definition, so no piece text is ambiguous), take up to `pairs`,
 * then deal each card's term and definition pieces shuffled together.
 */
export function dealBonds(cards: readonly StudyCard[], random: () => number, pairs: number = BOND_MAX_PAIRS): BondDeal {
  const picked = distinctMemoryCards(shuffle(cards, random)).slice(0, Math.max(0, pairs));
  const pieces = picked.flatMap((card): BondPiece[] => [
    { key: `${card.id}:t`, cardId: card.id, side: 'term', text: card.term },
    { key: `${card.id}:d`, cardId: card.id, side: 'definition', text: card.definition }
  ]);
  return { cards: picked, pieces: shuffle(pieces, random) };
}

/* ── Interaction strengths ─────────────────────────────────────────── */
/*
 * The four rungs are how a protein's parts hold together, weakest to
 * strongest: a hydrogen bond, a hydrophobic contact, a salt bridge (the
 * ionic attraction between opposite charges) and a disulfide bridge (a
 * covalent S–S link). Heat breaks the first three — that is protein
 * denaturing — but not the covalent disulfide bridge, which a reducing
 * agent, not a warm bath, would break. (Covalent single/double/triple
 * bond orders used to stand here; they do not give way at 60–80 °C, and
 * teaching that they did was wrong chemistry.)
 */

export type BondOrder = 'hydrogen' | 'hydrophobic' | 'salt-bridge' | 'disulfide';

/** Weakest to strongest: the order the heat tests them in. */
export const BOND_ORDERS: readonly BondOrder[] = ['hydrogen', 'hydrophobic', 'salt-bridge', 'disulfide'];

/** The symbol drawn between the two pieces of a molecule. */
export const BOND_SYMBOL: Record<BondOrder, string> = {
  hydrogen: '···',
  hydrophobic: '○○○',
  'salt-bridge': '+−',
  disulfide: 'S–S'
};

export const BOND_LABEL: Record<BondOrder, string> = {
  hydrogen: 'hydrogen bond',
  hydrophobic: 'hydrophobic contact',
  'salt-bridge': 'salt bridge',
  disulfide: 'disulfide bridge'
};

/** Strength feeding the score: a disulfide bridge counts most, a hydrogen bond least. */
export const BOND_STRENGTH: Record<BondOrder, number> = {
  hydrogen: 0.5,
  hydrophobic: 1,
  'salt-bridge': 2,
  disulfide: 3
};

export const strengthOf = (order: BondOrder): number => BOND_STRENGTH[order];

/** Answer within this long of the previous action and the bond comes out strongest. */
export const QUICK_MS = 8_000;

/**
 * The interaction a correct join earns in synthesis: first try and quick
 * earns a disulfide bridge, first try but slow a salt bridge, one earlier
 * miss a hydrophobic contact, and two or more misses only a hydrogen
 * bond (the weakest kind). The caller passes quick=false in calm mode,
 * so calm play grades on accuracy only and a first try earns the salt
 * bridge, not the disulfide.
 */
export function bondOrderFor(result: { firstTry: boolean; quick: boolean; misses: number }): BondOrder {
  if (result.misses >= 2) return 'hydrogen';
  if (result.misses === 1 || !result.firstTry) return 'hydrophobic';
  return result.quick ? 'disulfide' : 'salt-bridge';
}

/** One rung stronger, for an interaction re-formed after the heat broke it. A disulfide bridge stays a disulfide bridge. */
export function upgrade(order: BondOrder): BondOrder {
  const index = BOND_ORDERS.indexOf(order);
  return BOND_ORDERS[Math.min(index + 1, BOND_ORDERS.length - 1)] ?? 'disulfide';
}

/* ── Heat and denaturing ───────────────────────────────────────────── */

export const DENATURE_START_C = 25;
export const DENATURE_END_C = 100;
/** Milliseconds for the gauge to climb from 25 °C to 100 °C in timed mode. */
export const DENATURE_MS = 30_000;
/** Degrees the gauge climbs per learner action (or per press) in calm mode. */
export const CALM_HEAT_STEP_C = 5;

/** Temperature at which each interaction gives way. Disulfide bridges are covalent: heat alone never breaks them here (a reducing agent would), so they hold at every temperature. Real proteins unfold over a range; these steps are simplified. */
export const BREAK_TEMPERATURES: Record<BondOrder, number> = {
  hydrogen: 40,
  hydrophobic: 60,
  'salt-bridge': 80,
  disulfide: Number.POSITIVE_INFINITY
};

/** The last temperature at which a bond can break. Past it, an intact molecule is finished early. */
export const LAST_BREAK_C = 80;

/** Whether a bond of this order has broken by `tempC` (the threshold temperature itself breaks it). */
export const breaksAtTemperature = (order: BondOrder, tempC: number): boolean => tempC >= BREAK_TEMPERATURES[order];

/** The distinct orders among `orders` that have broken by `tempC`, weakest first. */
export function ordersBrokenAt(orders: readonly BondOrder[], tempC: number): BondOrder[] {
  return BOND_ORDERS.filter((order) => orders.includes(order) && breaksAtTemperature(order, tempC));
}

/** The gauge temperature after `elapsedMs` of active heating, clamped to the climb. */
export function temperatureAt(elapsedMs: number): number {
  const fraction = Math.min(1, Math.max(0, elapsedMs / DENATURE_MS));
  return DENATURE_START_C + fraction * (DENATURE_END_C - DENATURE_START_C);
}

/* ── Scoring ───────────────────────────────────────────────────────── */

/** Highest strength sum one pair can contribute (a disulfide bridge). */
const MAX_STRENGTH_PER_PAIR = 3;
/** Points the strength sum scales to; the rest of the 0–1000 score is the speed bonus. */
const STRENGTH_POINTS = 900;
/** Most points finishing quickly can add (timed mode only). */
export const MAX_SPEED_BONUS = 100;

/** The speed bonus for finishing in `elapsedMs` against a par time: 100 at once, 0 at or past par. */
export function speedBonusFor(elapsedMs: number, parMs = 90_000): number {
  if (parMs <= 0) return 0;
  const fraction = Math.min(1, Math.max(0, 1 - elapsedMs / parMs));
  return Math.round(MAX_SPEED_BONUS * fraction);
}

/**
 * Score a finished molecule: each pair's end strength (a pair still broken
 * at the end, `null`, counts 0), scaled to 0–900, plus the speed bonus,
 * clamped to a 0–1000 integer.
 */
export function scoreBonds(orders: ReadonlyArray<BondOrder | null>, speedBonus = 0): number {
  if (orders.length === 0) return 0;
  const sum = orders.reduce<number>((total, order) => total + (order ? strengthOf(order) : 0), 0);
  const scaled = Math.round((sum / (MAX_STRENGTH_PER_PAIR * orders.length)) * STRENGTH_POINTS);
  return Math.min(1000, Math.max(0, scaled + Math.max(0, Math.round(speedBonus))));
}

/** How much of the strongest possible molecule survived, as a whole percent. */
export function stabilityPercent(orders: ReadonlyArray<BondOrder | null>): number {
  if (orders.length === 0) return 0;
  const sum = orders.reduce<number>((total, order) => total + (order ? strengthOf(order) : 0), 0);
  return Math.round((sum / (MAX_STRENGTH_PER_PAIR * orders.length)) * 100);
}

/** How many pairs ended at each order, broken pairs counted apart. */
export function bondCounts(orders: ReadonlyArray<BondOrder | null>): Record<BondOrder, number> & { broken: number } {
  const counts: Record<BondOrder, number> & { broken: number } = { hydrogen: 0, hydrophobic: 0, 'salt-bridge': 0, disulfide: 0, broken: 0 };
  for (const order of orders) {
    if (order) counts[order] += 1;
    else counts.broken += 1;
  }
  return counts;
}

/* ── Chemistry flavour: formulas and element tiles ─────────────────── */

/** Element symbols a formula token may use (the shared full 118 list, so W, Ir, Np and the rest tokenise). Keeps ordinary words ("Water", "Mercury") from reading as formulas. */
const ELEMENTS = ELEMENT_SYMBOLS;

export type FormulaToken =
  | { kind: 'element'; symbol: string; subscript?: string }
  | { kind: 'charge'; text: string };

/** Longest text still worth reading as a formula; longer card text stays plain text. */
const MAX_FORMULA_LENGTH = 40;

/**
 * Read one element token at `index` in `text`: an upper-case letter, an
 * optional lower-case letter, and optional digits. Returns the token and the
 * next index, or null when no valid element sits there. A two-letter symbol
 * only counts when it is a real element; a one-letter symbol only when the
 * next character cannot extend it into a word (so "Carbon" is not Ca + rest).
 */
function readElementToken(text: string, index: number): { symbol: string; subscript?: string; next: number } | null {
  const head = text[index];
  if (!head || head < 'A' || head > 'Z') return null;
  const second = text[index + 1] ?? '';
  const digitsAt = (from: number): { digits: string; next: number } => {
    let end = from;
    while (end < text.length && text[end]! >= '0' && text[end]! <= '9') end += 1;
    return { digits: text.slice(from, end), next: end };
  };
  // Digits followed by a final + or - are a charge, not a subscript count:
  // Fe3+ is iron with charge 3+, not Fe with three irons then a bare +.
  const chargeFollows = (from: number): boolean => {
    const sign = text[from] ?? '';
    return (sign === '+' || sign === '-') && from === text.length - 1;
  };
  if (second >= 'a' && second <= 'z') {
    const symbol = head + second;
    if (ELEMENTS.has(symbol)) {
      const { digits, next } = digitsAt(index + 2);
      if (digits && chargeFollows(next)) return { symbol, next: index + 2 };
      return digits ? { symbol, subscript: digits, next } : { symbol, next };
    }
    // Not a two-letter element: a one-letter element followed by a lower-case
    // letter would be a word, not a formula (the "C" of "Carbon").
    return null;
  }
  if (!ELEMENTS.has(head)) return null;
  const { digits, next } = digitsAt(index + 1);
  if (digits && chargeFollows(next)) return { symbol: head, next: index + 1 };
  return digits ? { symbol: head, subscript: digits, next } : { symbol: head, next };
}

/**
 * Tokenise a plain chemical formula: the whole trimmed text is element
 * tokens (each optionally followed by a count) with an optional charge,
 * like `H2O`, `C6H12O6`, `SO4^2-` or `Fe3+`. Returns null for anything else,
 * including text with spaces, math (`$…$`), code or prose, so subscripts are
 * only ever drawn where a formula is the whole piece of text.
 */
export function formulaTokens(text: string): FormulaToken[] | null {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > MAX_FORMULA_LENGTH) return null;
  const tokens: FormulaToken[] = [];
  let index = 0;
  while (index < trimmed.length) {
    const head = trimmed[index]!;
    // A trailing charge: `2-`, `3+`, `^2-`, or a bare `+`/`-`.
    if (head === '^' || ((head >= '0' && head <= '9') || head === '+' || head === '-') && tokens.length > 0 && index > 0 && /[A-Za-z0-9]/.test(trimmed[index - 1]!)) {
      const charge = /^\^?\d*[+-]/.exec(trimmed.slice(index));
      if (charge && index + charge[0].length === trimmed.length) {
        tokens.push({ kind: 'charge', text: charge[0] });
        index = trimmed.length;
        break;
      }
      return null;
    }
    const token = readElementToken(trimmed, index);
    if (!token) return null;
    tokens.push(token.subscript ? { kind: 'element', symbol: token.symbol, subscript: token.subscript } : { kind: 'element', symbol: token.symbol });
    index = token.next;
  }
  return tokens.length > 0 ? tokens : null;
}

/** Whether the whole (trimmed) text is a plain chemical formula. */
export const isPlainFormula = (text: string): boolean => formulaTokens(text) !== null;

/**
 * The first element of a formula the text is or starts with, for the corner
 * tile: `H2O` gives `H` and `NaCl solution` gives `Na`. A leading run of
 * element tokens counts only when it holds a count (a digit) or ends at a
 * boundary, so an ordinary word that happens to start with element letters
 * ("Carbon", "Oxygen") gives null and the tile takes the mode colour instead.
 */
export function firstElementSymbol(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  let index = 0;
  let first: string | null = null;
  let sawDigits = false;
  while (index < trimmed.length) {
    const token = readElementToken(trimmed, index);
    if (!token) break;
    if (first === null) first = token.symbol;
    if (token.subscript) sawDigits = true;
    index = token.next;
    // The run must end at a boundary (space, punctuation, digit-less end);
    // a letter straight after a digit-less token means a word, not a formula.
    const next = trimmed[index];
    if (next === undefined || !/[A-Za-z]/.test(next)) break;
    if (!sawDigits && token.subscript === undefined && (next >= 'a' && next <= 'z')) break;
  }
  if (first === null) return null;
  const next = trimmed[index];
  const atBoundary = next === undefined || !/[A-Za-z]/.test(next);
  return sawDigits || atBoundary ? first : null;
}

/** CPK-style tile colours for the common elements; any other element takes a plain grey. */
const ELEMENT_TILE_COLORS: Record<string, { background: string; color: string }> = {
  H: { background: '#f5f5f2', color: '#26241f' },
  C: { background: '#45413c', color: '#ffffff' },
  N: { background: '#3050f8', color: '#ffffff' },
  O: { background: '#d92b2b', color: '#ffffff' },
  S: { background: '#e6c200', color: '#26241f' },
  P: { background: '#f08c00', color: '#26241f' },
  Cl: { background: '#1d9e57', color: '#ffffff' },
  // CPK fluorine is a pale green, chlorine a deeper one; keep them distinct.
  F: { background: '#9be15d', color: '#26241f' },
  Na: { background: '#8a63d2', color: '#ffffff' },
  K: { background: '#8a63d2', color: '#ffffff' },
  Fe: { background: '#c2571b', color: '#ffffff' }
};

const OTHER_ELEMENT_TILE = { background: '#8a8f98', color: '#ffffff' };

/** Tile colours for an element symbol, or null when `symbol` is not an element at all. */
export function elementTileColors(symbol: string): { background: string; color: string } | null {
  if (!ELEMENTS.has(symbol)) return null;
  return ELEMENT_TILE_COLORS[symbol] ?? OTHER_ELEMENT_TILE;
}

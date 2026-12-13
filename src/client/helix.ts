/**
 * Pure logic for Helix: typed recall where the learner types each term from
 * its definition and every right answer zips a base pair onto a DNA strand.
 * No React, clocks, or randomness inside: dealing takes a seeded `random`,
 * and grading is a pure string comparison built on the core normaliser
 * (`src/core/normalize.ts`) with Helix-specific rules on top (leading
 * articles, whole-answer typo tolerance, case-sensitive formulas).
 *
 * Pairs are on the client by design (SEC-1: game modes, like Match); the
 * definition is shown and the term is typed, so the answer side of each card
 * lives in the browser exactly as it does for Memory. Helix is a typed-recall
 * game, so a correct answer may be reported to spaced review as 'correct'.
 */

import type { StudyCard } from '../core/facts';
import { normalizeAnswer } from '../core/normalize';
import { ELEMENT_SYMBOLS } from './elements';
import { foldCardKey } from './foldKey';

/** Fewest distinct cards a Helix round needs. */
export const HELIX_MIN_CARDS = 3;
/** Cards in a full Helix round (fewer on a small set). */
export const HELIX_ROUND = 12;
/** Milliseconds on the replication clock outside calm mode. */
export const HELIX_TIME_MS = 60_000;
/** Cards inserted between a miss and its one repair attempt, when room allows. */
export const HELIX_REPAIR_GAP = 2;

/** Points for a card answered right the first time, before the streak multiplier. */
export const HELIX_FIRST_TRY_POINTS = 100;
/** Points for a missed card answered right on its repair attempt, before hint halving. */
export const HELIX_REPAIR_POINTS = 50;

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/**
 * Cards usable for typed recall: distinct ids, a non-blank term and
 * definition, no two sharing a term or a definition (the same ambiguity rule
 * Match and Memory deal by: two definitions with one typed answer, or two
 * terms with one prompt, would be unfair in either direction).
 */
export function helixUsableCards(cards: readonly StudyCard[]): StudyCard[] {
  const ids = new Set<string>();
  const terms = new Set<string>();
  const definitions = new Set<string>();
  const usable: StudyCard[] = [];
  for (const card of cards) {
    if (ids.has(card.id) || !card.term.trim() || !card.definition.trim()) continue;
    // Folded keys: prompts differing only by case, spacing or punctuation
    // would otherwise show as near-identical definitions to type from.
    const termKey = foldCardKey(card.term);
    const definitionKey = foldCardKey(card.definition);
    if (terms.has(termKey) || definitions.has(definitionKey)) continue;
    ids.add(card.id);
    terms.add(termKey);
    definitions.add(definitionKey);
    usable.push(card);
  }
  return usable;
}

/** Whether these cards can field a Helix round: at least HELIX_MIN_CARDS usable cards. */
export function helixEligible(cards: readonly StudyCard[]): boolean {
  return helixUsableCards(cards).length >= HELIX_MIN_CARDS;
}

/** Deal up to `count` cards (default HELIX_ROUND) in a seeded shuffled order. */
export function dealHelix(cards: readonly StudyCard[], random: () => number, count: number = HELIX_ROUND): StudyCard[] {
  return shuffle(helixUsableCards(cards), random).slice(0, Math.max(0, count));
}

/**
 * Where a missed card re-enters the queue: HELIX_REPAIR_GAP cards later when
 * the remaining queue has room, otherwise at the end, so its one repair
 * attempt always comes later in the round (immediately next only when it was
 * the last card left).
 */
export function repairInsertIndex(remaining: number): number {
  return Math.min(HELIX_REPAIR_GAP, Math.max(0, remaining));
}

/** Insert `cardId` into a copy of `queue` at its repair slot. */
export function withRepairQueued(queue: readonly string[], cardId: string): string[] {
  const next = [...queue];
  next.splice(repairInsertIndex(next.length), 0, cardId);
  return next;
}

/* ── Scoring ───────────────────────────────────────────────────────── */

/** Polymerase speed: the streak multiplier a streak length earns (x1, then x1.5 at 3+, x2 at 5+). */
export function streakMultiplier(streak: number): number {
  if (streak >= 5) return 2;
  if (streak >= 3) return 1.5;
  return 1;
}

/**
 * Points for one accepted answer. A first-try card earns
 * HELIX_FIRST_TRY_POINTS at the multiplier for the streak it just made; a
 * repaired card earns the flat HELIX_REPAIR_POINTS. Every hint taken on the
 * card halves its points, rounded to a whole number.
 */
export function pointsForAnswer(firstTry: boolean, hints: number, streak: number): number {
  const base = firstTry ? HELIX_FIRST_TRY_POINTS * streakMultiplier(streak) : HELIX_REPAIR_POINTS;
  return Math.round(base / 2 ** Math.max(0, hints));
}

/* ── Base pairs ────────────────────────────────────────────────────── */

export type BasePair = { left: string; right: string };

const COMPLEMENT: Record<string, string> = { A: 'T', T: 'A', G: 'C', C: 'G' };
/** A deterministic wrong partner for a mutation rung: always mismatched. */
const WRONG_PARTNER: Record<string, string> = { A: 'C', C: 'A', G: 'T', T: 'G' };
const BASES = ['A', 'T', 'G', 'C'] as const;

/**
 * The strand base a term earns, chosen from its letters deterministically:
 * the first A, C, G, or T in the term (case-insensitive), or a stable pick
 * from the term's character codes when it has none. Identical terms always
 * zip the identical pair.
 */
export function baseForTerm(term: string): string {
  for (const ch of term) {
    const upper = ch.toUpperCase();
    if (upper === 'A' || upper === 'C' || upper === 'G' || upper === 'T') return upper;
  }
  let sum = 0;
  for (const ch of term) sum += ch.codePointAt(0) ?? 0;
  return BASES[sum % BASES.length] as string;
}

/** The matched base pair (A–T or G–C) a correct answer on `term` adds. */
export function pairForTerm(term: string): BasePair {
  const left = baseForTerm(term);
  return { left, right: COMPLEMENT[left] as string };
}

/** The mismatched pair a miss on `term` leaves in the strand. */
export function mutationPairForTerm(term: string): BasePair {
  const left = baseForTerm(term);
  return { left, right: WRONG_PARTNER[left] as string };
}

/* ── Answer shape: blanks and hints ────────────────────────────────── */

/** The term's words with runs of whitespace collapsed (the unit the blank pattern counts). NFC first, so a decomposed accent (e + combining mark) counts as the one letter it reads as, not a phantom slot. */
export function termWords(term: string): string[] {
  return term.trim().normalize('NFC').split(/\s+/u).filter((word) => word !== '');
}

/** Non-space character count (code points) per word, for the free "(5, 4)" pattern. */
export function letterPattern(term: string): number[] {
  return termWords(term).map((word) => [...word].length);
}

/** hintable characters in the term (every non-space code point). */
export const hintableCount = (term: string): number => letterPattern(term).reduce((sum, n) => sum + n, 0);

/** Most hints a card allows: every hintable character but the last letter. */
export const maxHintsFor = (term: string): number => Math.max(0, hintableCount(term) - 1);

/**
 * Blank groups for display: one array per word holding the character shown
 * in each slot — the term's own character once `hints` letters have been
 * revealed in reading order (spaces skipped), an underscore before that.
 */
export function blankGroups(term: string, hints: number): string[][] {
  let reveal = Math.min(Math.max(0, hints), maxHintsFor(term));
  return termWords(term).map((word) =>
    [...word].map((ch) => {
      if (reveal <= 0) return '_';
      reveal -= 1;
      return ch;
    })
  );
}

/** The free baseline pattern, e.g. "(5, 4)" for a two-word term, "(3)" for H2O. */
export const letterPatternText = (term: string): string => `(${letterPattern(term).join(', ')})`;

/* ── Typo distance ─────────────────────────────────────────────────── */

/**
 * Damerau–Levenshtein distance (optimal string alignment: insertion,
 * deletion, substitution, or one adjacent transposition per edit) over
 * Unicode code points, so a swapped pair like "recieve" costs 1.
 */
export function damerauLevenshtein(a: string, b: string): number {
  const aa = [...a];
  const bb = [...b];
  if (aa.length === 0) return bb.length;
  if (bb.length === 0) return aa.length;
  const rows = aa.length + 1;
  const cols = bb.length + 1;
  const d: number[][] = Array.from({ length: rows }, (_, i) => Array.from({ length: cols }, (_v, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = aa[i - 1] === bb[j - 1] ? 0 : 1;
      let best = Math.min((d[i - 1]![j] as number) + 1, (d[i]![j - 1] as number) + 1, (d[i - 1]![j - 1] as number) + cost);
      if (i > 1 && j > 1 && aa[i - 1] === bb[j - 2] && aa[i - 2] === bb[j - 1]) {
        best = Math.min(best, (d[i - 2]![j - 2] as number) + 1);
      }
      d[i]![j] = best;
    }
  }
  return d[aa.length]![bb.length] as number;
}

/** Edit distance a near-miss may cost: 1 for answers of 5+ characters, 2 for 10+, else 0. */
export function typoAllowance(normalizedExpected: string): number {
  const length = [...normalizedExpected].length;
  if (length >= 10) return 2;
  if (length >= 5) return 1;
  return 0;
}

/* ── Formula detection ─────────────────────────────────────────────── */

/** Element symbols, case included: the alphabet a chemistry formula is spelled in (shared with Assemble and Bond Lab). */
const ELEMENTS = ELEMENT_SYMBOLS;

/**
 * Whether `s` reads entirely as chemistry: a run of element symbols (exact
 * case), digit runs, and parentheses, with an optional trailing charge.
 * Ordinary capitalised words fail, because a lowercase letter cannot start a
 * symbol ("Water" would need W followed by a symbol starting at "ater").
 */
function segmentsAsFormula(s: string, allowDigits: boolean): boolean {
  let i = 0;
  let elements = 0;
  while (i < s.length) {
    const ch = s[i] as string;
    if (allowDigits && ch >= '0' && ch <= '9') {
      while (i < s.length && (s[i] as string) >= '0' && (s[i] as string) <= '9') i += 1;
      continue;
    }
    if (ch === '(' || ch === ')') {
      i += 1;
      continue;
    }
    if ((ch === '+' || ch === '-') && i === s.length - 1) {
      i += 1;
      continue;
    }
    const two = s.slice(i, i + 2);
    if (two.length === 2 && ELEMENTS.has(two)) {
      elements += 1;
      i += 2;
      continue;
    }
    if (ELEMENTS.has(ch)) {
      elements += 1;
      i += 1;
      continue;
    }
    return false;
  }
  return elements > 0;
}

/** Characters stripped from the edges when ignoring surrounding punctuation (never + - = ^ _, which carry meaning in a formula). */
const EDGE_PUNCTUATION = new Set([..."\"'`‘’“”«»‹›()[]{}<>,.;:!?"]);

/** Strip surrounding punctuation and whitespace from both ends, repeatedly. */
export function stripSurroundingPunctuation(text: string): string {
  const chars = [...text];
  let lo = 0;
  let hi = chars.length;
  while (lo < hi && (EDGE_PUNCTUATION.has(chars[lo] as string) || /\s/u.test(chars[lo] as string))) lo += 1;
  while (hi > lo && (EDGE_PUNCTUATION.has(chars[hi - 1] as string) || /\s/u.test(chars[hi - 1] as string))) hi -= 1;
  return chars.slice(lo, hi).join('');
}

/**
 * Whether a term looks like a chemistry formula or a written maths
 * expression, so it is graded exactly and case-sensitively: "Co" (cobalt) is
 * not "CO" (carbon monoxide), and "H2O" typed "h2o" is not the formula.
 * Spaced prose with a number ("Apollo 11", "vitamin B12") is not a formula:
 * a word of three or more letters keeps it on the forgiving path.
 */
/** Fold Unicode sub/superscript digits to ASCII digits, for detection only. */
function foldSubSupDigits(text: string): string {
  return [...text]
    .map((ch) => {
      const cp = ch.codePointAt(0) as number;
      if (cp >= 0x2080 && cp <= 0x2089) return String(cp - 0x2080);
      if (cp >= 0x2070 && cp <= 0x2079) return String(cp - 0x2070);
      if (cp === 0x00b9) return '1';
      if (cp === 0x00b2) return '2';
      if (cp === 0x00b3) return '3';
      return ch;
    })
    .join('');
}

/**
 * Two-letter element symbols that are also ordinary English words ("No",
 * "Be", "He", "At", "In", "As", "Am", "Re"). On their own they read as
 * the word, not the element, so they stay on the forgiving path unless a
 * digit, charge or longer formula says otherwise ("No" typed "no" is
 * right; "No2" is still the gas).
 */
const WORD_ELEMENT_SYMBOLS = new Set(['No', 'Be', 'He', 'At', 'In', 'As', 'Am', 'Re']);

/**
 * Whether an underscore sits in maths shape: a short letter base (one to
 * three letters) followed by a digit or a braced subscript, as in x_1,
 * x_{n} or log_2. Identifiers like snake_case and my_func keep `_` as an
 * ordinary letter and stay on the forgiving path.
 */
function hasMathUnderscore(t: string): boolean {
  for (let i = 0; i < t.length; i += 1) {
    if (t[i] !== '_') continue;
    let start = i;
    while (start > 0 && /[A-Za-z0-9]/.test(t[start - 1] as string)) start -= 1;
    if (!/^[A-Za-z]{1,3}$/.test(t.slice(start, i))) continue;
    const after = t[i + 1] ?? '';
    if (after >= '0' && after <= '9') return true;
    if (after === '{' && /[A-Za-z0-9]/.test(t[i + 2] ?? '')) return true;
  }
  return false;
}

export function looksLikeFormula(term: string): boolean {
  const t = foldSubSupDigits(stripSurroundingPunctuation(term.trim().replace(/\$/g, '').trim()));
  if (t === '') return false;
  if (/\^/.test(t) && /[A-Za-z0-9]/.test(t)) return true;
  if (hasMathUnderscore(t)) return true;
  if (/\s/u.test(t)) {
    const words = t.split(/\s+/u);
    const longWords = words.filter((w) => /^\p{L}{3,}$/u.test(w));
    return /\p{Nd}/u.test(t) && longWords.length === 0 && /[A-Za-z]/.test(t);
  }
  if (/\p{Nd}/u.test(t)) return segmentsAsFormula(t, true);
  if (WORD_ELEMENT_SYMBOLS.has(t)) return false;
  return t.length >= 2 && segmentsAsFormula(t, false);
}

/* ── Grading ───────────────────────────────────────────────────────── */

export type HelixGrade = {
  outcome: 'correct' | 'close' | 'wrong';
  /** The expected term after Helix normalisation (diagnostics and tests). */
  normalizedExpected: string;
  /** The submitted text after the same normalisation. */
  normalizedSubmitted: string;
};

/** Drop a leading article ("the", "a", "an") when words remain after it. */
function stripLeadingArticle(text: string): string {
  let out = text;
  for (let i = 0; i < 2; i += 1) {
    const match = /^(?:the|a|an)\s+(.+)$/u.exec(out);
    if (!match) return out;
    out = match[1] as string;
  }
  return out;
}

/**
 * Normalise one side of a Helix answer. Formulas keep their exact characters
 * and case (core chemistry equivalence still folds subscripts and maths
 * delimiters, so H₂O, $H2O$, and H2O agree); other terms fold case and
 * accents, collapse whitespace, ignore surrounding punctuation and a leading
 * article, and — when the term carries a number — keep numbers exact instead
 * of applying core numeric equivalence.
 */
function normalizeHelixTerm(value: string, formula: boolean, expectedHasDigit: boolean): string {
  const normalized = normalizeAnswer(value, {
    caseFold: !formula,
    stripDiacritics: !formula,
    stripTrailingPunctuation: true,
    numericEquivalence: !formula && !expectedHasDigit,
    unitSpacingEquivalence: !formula,
    chemistryEquivalence: true,
    typoTolerance: 'none'
  });
  const stripped = stripSurroundingPunctuation(normalized);
  return formula ? stripped : stripLeadingArticle(stripped);
}

/**
 * Grade a typed term against the card's term.
 * - `correct`: equal after normalisation (case- and accent-insensitive for
 *   ordinary terms; exact characters for formulas).
 * - `close`: a near-miss typo within the allowance (Damerau–Levenshtein 1
 *   for answers of 5+ characters, 2 for 10+). Never for formulas or terms
 *   with digits, whose numbers must match exactly. The caller shows the
 *   exact spelling.
 * - `wrong`: anything else, including an empty submission.
 */
export function gradeHelixAnswer(expected: string, submitted: string): HelixGrade {
  const formula = looksLikeFormula(expected);
  const expectedHasDigit = /\p{Nd}/u.test(expected);
  const normalizedExpected = normalizeHelixTerm(expected, formula, expectedHasDigit);
  const normalizedSubmitted = normalizeHelixTerm(submitted, formula, expectedHasDigit);
  if (normalizedSubmitted !== '' && normalizedExpected === normalizedSubmitted) {
    return { outcome: 'correct', normalizedExpected, normalizedSubmitted };
  }
  if (!formula && !expectedHasDigit && normalizedSubmitted !== '') {
    const allowance = typoAllowance(normalizedExpected);
    if (allowance > 0 && damerauLevenshtein(normalizedExpected, normalizedSubmitted) <= allowance) {
      return { outcome: 'close', normalizedExpected, normalizedSubmitted };
    }
  }
  return { outcome: 'wrong', normalizedExpected, normalizedSubmitted };
}

/** Whether a grade counts as a right answer (exact, or close enough to check the spelling). */
export const isAcceptedGrade = (grade: HelixGrade): boolean => grade.outcome === 'correct' || grade.outcome === 'close';

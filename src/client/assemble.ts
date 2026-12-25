/**
 * Assemble (pure logic): break a card's term into pieces a learner snaps
 * back together in order — chemical elements and counts, math symbols,
 * words, or syllable-ish chunks of one long word — deal a round with
 * decoy pieces from the card's own decoys and other cards, and score
 * assembled cards. No React, no clock, no randomness of its own: callers
 * pass a seeded `random`, so the same cards and seed always deal the same
 * round (as in games.ts).
 *
 * Pairs are on the client by design like Match (SEC-1: game
 * modes): the definition is the prompt and the term's pieces are the
 * tiles, so there is no stored answer key beyond the learner's own cards.
 */

import { asksQuestion, definitionAnswer, literalSpans } from '../core/card-text';
import { needsOriginalChoices } from '../core/quiz-cards';
import type { StudyCard } from '../core/facts';
import { ELEMENT_SYMBOLS } from './elements';
import { distinctMemoryCards } from './games';

/** Pieces in a round at most (fewer on a small set). */
export const ASSEMBLE_ROUND = 10;
/** Fewest usable cards a round needs. */
export const ASSEMBLE_MIN_CARDS = 3;
/** Round clock outside calm mode, in milliseconds. */
export const ASSEMBLE_ROUND_MS = 90_000;
/** Extra points for a fast first-try assembly, outside calm mode. */
export const SPEED_BONUS_MAX = 50;
/** Answering within this window earns the full speed bonus; it fades to 0. */
export const SPEED_WINDOW_MS = 30_000;

export type AssembleTokenKind =
  | 'element'
  | 'count'
  | 'charge'
  | 'operator'
  | 'symbol'
  | 'variable'
  | 'number'
  | 'function'
  | 'word'
  | 'chunk'
  | 'letter';

/** One piece of a term. `text` is the plain piece (counts are digits, not
 *  markup); `sub`/`sup` only say how a chemical count or a math exponent
 *  is drawn inside its tile. */
export type AssembleToken = {
  text: string;
  kind: AssembleTokenKind;
  sub?: boolean;
  sup?: boolean;
};

/** How a term breaks up; decoys are drawn from cards of the same kind. */
export type TermKind = 'chemical' | 'math' | 'code' | 'words' | 'word';

/** A tile on the bench: an answer piece, or a decoy from another card. */
export type AssembleTile = AssembleToken & {
  uid: string;
  decoy: boolean;
  /** Position in the answer for real pieces; null for decoys. */
  answerIndex: number | null;
};

export type AssembleRoundCard = {
  card: StudyCard;
  answer: AssembleToken[];
  tiles: AssembleTile[];
};

/* ── small helpers ──────────────────────────────────────────────────── */

const SUPERSCRIPTS: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
  '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁺': '+', '⁻': '-'
};
const SUBSCRIPTS: Record<string, string> = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4',
  '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9', '₊': '+', '₋': '-'
};

/** A piece's text with Unicode super/subscripts folded to plain digits and
 *  signs, so "²" and "2" compare (and interchangeable duplicates match). */
export function normalizeTokenText(text: string): string {
  return Array.from(text, (ch) => SUPERSCRIPTS[ch] ?? SUBSCRIPTS[ch] ?? (ch === '−' ? '-' : ch)).join('');
}

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

const isDigitChar = (ch: string): boolean =>
  (ch >= '0' && ch <= '9') || ch in SUBSCRIPTS || ch in SUPERSCRIPTS;
const isSubDigit = (ch: string): boolean => ch in SUBSCRIPTS;
const isSupChar = (ch: string): boolean => ch in SUPERSCRIPTS;
const LETTER = /\p{L}/u;
const isLetter = (ch: string): boolean => LETTER.test(ch);

/** Strip $…$ math wrappers, backticks and **bold** wrappers, remembering
 *  the $ / backtick flags the classifier needs. Only a paired $…$ span
 *  (or $$…$$) counts as maths: a lone $ in prose ("price $5") stays in
 *  the text and never sends the term down the letter-splitting math path. */
function basicClean(term: string): { text: string; hadDollar: boolean; hadBacktick: boolean } {
  let text = term.trim();
  const hadBacktick = text.includes('`');
  let hadDollar = false;
  const stripMath = (part: string): string => {
    part = part.replace(/\$\$\$\$/g, () => {
      hadDollar = true;
      return '';
    });
    if (part === '$$') {
      hadDollar = true;
      part = '';
    }
    part = part.replace(/\$\$([\s\S]+?)\$\$/g, (_match: string, inner: string) => {
      hadDollar = true;
      return inner;
    });
    return part.replace(/\$([^$\n]+)\$/g, (match: string, inner: string, offset: number, whole: string) => {
      const after = whole[offset + match.length] ?? '';
      // A currency pair ("$5 and $10") is not maths: the closing $ runs
      // straight into the next amount, or the span starts with an amount
      // and trails off with a space.
      if (/\d/.test(after)) return match;
      if (/^\d/.test(inner) && /\s$/.test(inner)) return match;
      hadDollar = true;
      return inner;
    });
  };
  // A dollar inside a marked code span is literal (for example Java's
  // $name identifier), not a maths delimiter. Reuse the shared lexer
  // to keep math handling unchanged outside recognized code spans.
  const code = hadBacktick
    ? literalSpans(text).filter(([from, to]) => text.slice(from, to).trimStart().startsWith('`'))
    : [];
  let at = 0;
  let cleaned = '';
  for (const [from, to] of code) {
    cleaned += stripMath(text.slice(at, from)) + text.slice(from, to);
    at = to;
  }
  text = cleaned + stripMath(text.slice(at));
  text = text.replace(/`/g, '');
  text = text.replace(/^\*\*(.+)\*\*$/s, '$1').replace(/^__(.+)__$/s, '$1');
  return { text: text.trim(), hadDollar, hadBacktick };
}

/* ── chemical formulas and equations ────────────────────────────────── */

/** The 118 element symbols (shared list); used to tell a formula (NaCl) from a word. */
const ELEMENTS = ELEMENT_SYMBOLS;

const CHEM_MULTI_OPS = ['<=>', '<->', '->', '=>'];
const CHEM_OPERATORS = new Set(['+', '-', '=', '*', '/', '·', '•', '→']);

/** Parse a formula/equation: elements, attached counts, charges and
 *  operators. Returns null when the text is not chemical-shaped (a stray
 *  lowercase letter that is not half of an element symbol fails it). */
function parseChemical(raw: string): AssembleToken[] | null {
  const chars = Array.from(raw);
  const tokens: AssembleToken[] = [];
  let i = 0;
  const prev = (): AssembleToken | undefined => tokens[tokens.length - 1];
  while (i < chars.length) {
    const ch = chars[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    // Multi-character operators first, so "->" is one piece.
    const multi = CHEM_MULTI_OPS.find((op) => chars.slice(i, i + op.length).join('') === op);
    if (multi) {
      tokens.push({ text: multi, kind: 'operator' });
      i += multi.length;
      continue;
    }
    if (ch === '^') {
      tokens.push({ text: '^', kind: 'operator' });
      i += 1;
      let charge = '';
      while (i < chars.length && isDigitChar(chars[i]!)) charge += normalizeTokenText(chars[i++]!);
      if (chars[i] === '+' || chars[i] === '-') charge += chars[i++]!;
      else if (charge && (chars[i] === '²' || chars[i] === '³')) charge += normalizeTokenText(chars[i++]!);
      if (!charge) return null;
      tokens.push({ text: charge, kind: 'charge', sup: true });
      continue;
    }
    if (isSupChar(ch)) {
      let charge = '';
      while (i < chars.length && isSupChar(chars[i]!)) charge += normalizeTokenText(chars[i++]!);
      tokens.push({ text: charge, kind: 'charge', sup: true });
      continue;
    }
    if (isDigitChar(ch)) {
      let digits = '';
      let allSub = isSubDigit(ch);
      // Stop before a superscript run: "SO₄²⁻" is count 4, then charge 2-.
      while (i < chars.length && isDigitChar(chars[i]!) && !isSupChar(chars[i]!)) {
        const d = chars[i]!;
        if (!isSubDigit(d)) allSub = false;
        digits += normalizeTokenText(d);
        i += 1;
      }
      const before = prev();
      // A count glued to an element or a closing bracket is a subscript;
      // a leading coefficient ("2H2 + …") stays on the baseline.
      const sub = allSub || before?.kind === 'element' || before?.text === ')';
      tokens.push({ text: digits, kind: 'count', ...(sub ? { sub: true } : {}) });
      continue;
    }
    if (ch >= 'A' && ch <= 'Z') {
      let element = ch;
      i += 1;
      const next = chars[i];
      if (next && next >= 'a' && next <= 'z') {
        element += next;
        i += 1;
      }
      tokens.push({ text: element, kind: 'element' });
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ text: ch, kind: 'symbol' });
      i += 1;
      continue;
    }
    if (CHEM_OPERATORS.has(ch) || ch === ',' || ch === '.') {
      tokens.push({ text: ch === '−' ? '-' : ch, kind: 'operator' });
      i += 1;
      continue;
    }
    return null;
  }
  return tokens.length > 0 ? tokens : null;
}

/** Chemical when the parse succeeds and something marks it as a formula:
 *  a count, an equation operator, or nothing but real element symbols. */
function chemicalTokens(raw: string): AssembleToken[] | null {
  const tokens = parseChemical(raw);
  if (!tokens) return null;
  const elements = tokens.filter((t) => t.kind === 'element');
  if (elements.length === 0) return null;
  const hasCount = tokens.some((t) => t.kind === 'count' || t.kind === 'charge');
  const hasOperator = tokens.some((t) => t.kind === 'operator');
  const allKnown = elements.every((t) => ELEMENTS.has(t.text));
  return hasCount || hasOperator || allKnown ? tokens : null;
}

/* ── math and code ──────────────────────────────────────────────────── */

const MATH_FUNCTIONS = new Set(['sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'log', 'ln', 'exp', 'sqrt', 'min', 'max', 'lim', 'abs']);
const MATH_MULTI_OPS = ['===', '!==', '->', '=>', '>=', '<=', '==', '!='];
const MATH_OP_CHARS = new Set(Array.from('+-*/=<>()[]{}|,%!°·×÷−^_~'));
const GREEK_OR_SYMBOL = /[α-ωΑ-Ω√∞π≤≥≠≈±°×÷]/;

/** Operators or Greek/symbol letters say the term is maths, not prose. */
function looksMath(raw: string): boolean {
  if (GREEK_OR_SYMBOL.test(raw)) return true;
  if (/[\p{L}\d]/u.test(raw) && /[=+^*/<>≤≥%~|]/.test(raw)) return true;
  return false;
}

/** Parse maths into variables, numbers, functions and operators. A letter
 *  run that is not a known function splits into single variables, so
 *  "mc^2" is m, c, ^, 2. The piece after ^ or _ is flagged sup/sub. */
function tokenizeMath(raw: string): AssembleToken[] {
  const chars = Array.from(raw);
  const tokens: AssembleToken[] = [];
  const adornment = (): { sup?: boolean; sub?: boolean } => {
    const before = tokens[tokens.length - 1];
    if (before?.text === '^') return { sup: true };
    if (before?.text === '_') return { sub: true };
    return {};
  };
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const multi = MATH_MULTI_OPS.find((op) => chars.slice(i, i + op.length).join('') === op);
    if (multi) {
      tokens.push({ text: multi, kind: 'operator' });
      i += multi.length;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || isSubDigit(ch) || isSupChar(ch)) {
      let digits = '';
      while (i < chars.length && (isDigitChar(chars[i]!))) digits += normalizeTokenText(chars[i++]!);
      if (chars[i] === '.' && chars[i + 1] && chars[i + 1]! >= '0' && chars[i + 1]! <= '9') {
        digits += '.';
        i += 1;
        while (i < chars.length && isDigitChar(chars[i]!)) digits += normalizeTokenText(chars[i++]!);
      }
      tokens.push({ text: digits, kind: 'number', ...adornment() });
      continue;
    }
    if (isLetter(ch)) {
      let run = '';
      while (i < chars.length && isLetter(chars[i]!)) run += chars[i++]!;
      const flag = adornment();
      if (run.length > 1 && MATH_FUNCTIONS.has(run.toLowerCase())) {
        tokens.push({ text: run, kind: 'function', ...flag });
      } else {
        // Greek letter names written out (pi, tau) stay one piece.
        if (run.length > 1 && ['pi', 'tau', 'phi'].includes(run.toLowerCase())) {
          tokens.push({ text: run, kind: 'variable', ...flag });
        } else {
          Array.from(run).forEach((letter, idx) => {
            tokens.push({ text: letter, kind: 'variable', ...(idx === 0 ? flag : {}) });
          });
        }
      }
      continue;
    }
    if (MATH_OP_CHARS.has(ch) || ch === "'" || ch === '"') {
      tokens.push({ text: ch === '−' ? '-' : ch, kind: ch === "'" || ch === '"' ? 'symbol' : 'operator' });
      i += 1;
      continue;
    }
    tokens.push({ text: ch, kind: 'symbol' });
    i += 1;
  }
  return tokens;
}

const CODE_MULTI_OPS = ['===', '!==', '...', '::', '->', '=>', '++', '--', '&&', '||', '==', '!=', '>=', '<=', '+=', '-=', '**'];

/** Code-like terms: identifiers and numbers stay whole (snake_case keeps
 *  its underscores); every symbol run is its own piece. */
function tokenizeCode(raw: string): AssembleToken[] {
  const chars = Array.from(raw);
  const tokens: AssembleToken[] = [];
  let i = 0;
  while (i < chars.length) {
    const ch = chars[i]!;
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const multi = CODE_MULTI_OPS.find((op) => chars.slice(i, i + op.length).join('') === op);
    if (multi) {
      tokens.push({ text: multi, kind: 'symbol' });
      i += multi.length;
      continue;
    }
    if (isLetter(ch) || ch === '_' || ch === '$') {
      let run = '';
      while (i < chars.length && (isLetter(chars[i]!) || (chars[i]! >= '0' && chars[i]! <= '9') || chars[i] === '_' || chars[i] === '$')) {
        run += chars[i++]!;
      }
      tokens.push({ text: run, kind: 'word' });
      continue;
    }
    if (ch >= '0' && ch <= '9') {
      let digits = '';
      while (i < chars.length && chars[i]! >= '0' && chars[i]! <= '9') digits += chars[i++]!;
      if (chars[i] === '.' && chars[i + 1] && chars[i + 1]! >= '0' && chars[i + 1]! <= '9') {
        digits += '.';
        i += 1;
        while (i < chars.length && chars[i]! >= '0' && chars[i]! <= '9') digits += chars[i++]!;
      }
      tokens.push({ text: digits, kind: 'number' });
      continue;
    }
    tokens.push({ text: ch, kind: 'symbol' });
    i += 1;
  }
  return tokens;
}

/** Backticks, statement punctuation, namespaces or dotted calls say code. */
function looksCode(raw: string, hadBacktick: boolean): boolean {
  if (hadBacktick) return true;
  if (/[;{}]/.test(raw) || raw.includes('::')) return true;
  if (/[\p{L}_][\p{L}\d_]*\.\p{L}/u.test(raw) && /[()=+\-*/<>]/.test(raw)) return true;
  if (/[A-Za-z_][\w]*\.[A-Za-z_]/.test(raw) && /\b(return|self|this)\b/.test(raw)) return true;
  return false;
}

/* ── words and syllable-ish chunks ──────────────────────────────────── */

/** Vowel test for chunk boundaries, accents folded away (café counts). */
function isVowelChar(ch: string): boolean {
  const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return /^[aeiouy]$/.test(base);
}

/** How much a boundary between two letters looks like a syllable edge:
 *  a vowel handing over to a consonant onset is best, a consonant cluster
 *  before a vowel is next. Splitting ch/sh/th/ph/wh or a double letter is
 *  penalised so "the" and "photo" stay whole. */
function boundaryScore(chars: string[], at: number): number {
  const prevCh = chars[at - 1]!;
  const nextCh = chars[at]!;
  const after = chars[at + 1];
  const prevVowel = isVowelChar(prevCh);
  const nextVowel = isVowelChar(nextCh);
  let score: number;
  if (prevVowel && !nextVowel) score = 5;
  else if (!prevVowel && !nextVowel) {
    const after2 = chars[at + 2];
    // A cluster before a vowel is an onset; so is a digraph (th in "the").
    const onset = (after && isVowelChar(after)) || (after?.toLowerCase() === 'h' && after2 && isVowelChar(after2));
    score = onset ? 4 : 1;
  }
  else if (prevVowel && nextVowel) score = 2;
  else score = 0;
  const pair = `${prevCh.toLowerCase()}${nextCh.toLowerCase()}`;
  if (['ch', 'sh', 'th', 'ph', 'wh', 'qu'].includes(pair)) score -= 8;
  // Ending a piece right after a digraph ("ch|lo…") strands the digraph.
  if (at >= 2 && ['ch', 'sh', 'th', 'ph', 'wh'].includes(`${chars[at - 2]!.toLowerCase()}${prevCh.toLowerCase()}`)) score -= 6;
  if (prevCh === nextCh && !prevVowel) score -= 4;
  return score;
}

/** Chunk count for one written word: 3–5 pieces from about six letters up,
 *  two for short words, capped so every piece keeps at least two letters. */
function chunkTarget(length: number): number {
  const wanted = length <= 5 ? 2 : length <= 8 ? 3 : length <= 11 ? 4 : 5;
  return Math.max(1, Math.min(wanted, Math.floor(length / 2)));
}

/** Split one letter run near syllable-ish boundaries, closest to even
 *  pieces first. Runs of three or fewer letters fall back to letters,
 *  since no split can keep two letters in every piece. */
function chunkLetterRun(run: string): string[] {
  const chars = Array.from(run);
  if (chars.length <= 3) return chars;
  const target = chunkTarget(chars.length);
  const pieces: string[] = [];
  let rest = chars;
  for (let left = target; left > 1; left -= 1) {
    const ideal = rest.length / left;
    const maxAt = rest.length - 2 * (left - 1);
    let bestAt = 2;
    let bestScore = -Infinity;
    for (let at = 2; at <= maxAt; at += 1) {
      const score = boundaryScore(rest, at) - Math.abs(at - ideal) * 2;
      if (score > bestScore) {
        bestScore = score;
        bestAt = at;
      }
    }
    pieces.push(rest.slice(0, bestAt).join(''));
    rest = rest.slice(bestAt);
  }
  pieces.push(rest.join(''));
  return pieces;
}

/** One written word: chunk letter runs, keep digit runs and separators
 *  (hyphens, apostrophes) as their own pieces. */
function tokenizeSingleWord(word: string): AssembleToken[] {
  const tokens: AssembleToken[] = [];
  const parts = word.match(/[\p{L}]+|[\d]+|[^\p{L}\d]+/gu) ?? [];
  // In a hyphenated compound each part is a word of its own ("mother-in-law").
  const hyphenated = parts.some((part) => !LETTER.test(part[0]!) && !/^\d/.test(part));
  for (const part of parts) {
    if (LETTER.test(part[0]!)) {
      const run = Array.from(part);
      if (hyphenated && run.length <= 8) {
        tokens.push({ text: part, kind: 'word' });
        continue;
      }
      const kind: AssembleTokenKind = run.length <= 3 ? 'letter' : 'chunk';
      for (const piece of chunkLetterRun(part)) tokens.push({ text: piece, kind });
    } else if (/^\d/.test(part)) {
      tokens.push({ text: part, kind: 'number' });
    } else {
      for (const ch of Array.from(part)) tokens.push({ text: ch, kind: 'symbol' });
    }
  }
  return tokens;
}

/** Two to six words: one piece per word, so "Homo sapiens" stays word by
 *  word. Longer phrase terms are grouped into at most six pieces. */
function tokenizeWords(words: string[]): AssembleToken[] {
  if (words.length <= 6) return words.map((word) => ({ text: word, kind: 'word' as const }));
  const groups = Math.min(6, Math.ceil(words.length / 2));
  const tokens: AssembleToken[] = [];
  let at = 0;
  for (let g = 0; g < groups; g += 1) {
    const size = Math.ceil((words.length - at) / (groups - g));
    tokens.push({ text: words.slice(at, at + size).join(' '), kind: 'word' });
    at += size;
  }
  return tokens;
}

/** The same cleaned term shown in Assemble's answer reveal. */
export function assembleRevealText(term: string): string {
  return basicClean(term).text;
}

/** Which path a term takes, in priority order: code marks first, then a
 *  chemical parse, then maths (dollars or operators), then plain words. */
export function classifyTerm(term: string): TermKind {
  const { text, hadDollar, hadBacktick } = basicClean(term);
  if (!text) return 'word';
  if (looksCode(text, hadBacktick)) return 'code';
  if (chemicalTokens(text)) return 'chemical';
  if (hadDollar || looksMath(text)) return 'math';
  if (text.split(/\s+/).filter(Boolean).length >= 2) return 'words';
  return 'word';
}

/** Break a term into its answer pieces, in order. Deterministic. */
export function tokenizeTerm(term: string): AssembleToken[] {
  const { text, hadDollar, hadBacktick } = basicClean(term);
  if (!text) return [];
  if (looksCode(text, hadBacktick)) return tokenizeCode(text);
  const chemical = chemicalTokens(text);
  if (chemical) return chemical;
  if (hadDollar || looksMath(text)) return tokenizeMath(text);
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return tokenizeWords(words);
  return tokenizeSingleWord(words[0] ?? text);
}

/* ── round building ─────────────────────────────────────────────────── */

/** Cards that can be assembled: distinct terms and definitions (the
 *  face-down Match rule, so a prompt never matches two answers), with a term that
 *  breaks into pieces and a definition to show. */
export function usableAssembleCards(cards: readonly StudyCard[]): StudyCard[] {
  const byId = new Map<string, StudyCard>();
  for (const card of cards) if (!byId.has(card.id)) byId.set(card.id, card);
  // A question is shown and its answer built, never the other way round.
  const asked = [...byId.values()]
    .filter((card) => !needsOriginalChoices(card))
    .map((card) => (asksQuestion(card) ? { ...card, term: definitionAnswer(card), definition: card.term } : card));
  return distinctMemoryCards(asked).filter(
    (card) => tokenizeTerm(card.term).length > 0 && card.definition.trim().length > 0
  );
}

/** Whether a round can be dealt: at least ASSEMBLE_MIN_CARDS usable cards. */
export function assembleEligible(cards: readonly StudyCard[]): boolean {
  return usableAssembleCards(cards).length >= ASSEMBLE_MIN_CARDS;
}

/** Decoys per card position: two from the start, then three, then four, so
 *  the bench gets busier as the round goes on. */
export function decoyCountForIndex(index: number): number {
  if (index < 3) return 2;
  if (index < 6) return 3;
  return 4;
}

/** Most pieces on a bench once decoys join it; an answer this long still gets one. */
const BENCH_MAX = 10;

/** A piece of another term, with where it sat there; `own` when that term is one of the card's decoys. */
type DecoyPiece = AssembleToken & { place: Place; own?: boolean };
type Place = 'first' | 'middle' | 'last';

const placeOf = (index: number, length: number): Place => (index === 0 ? 'first' : index === length - 1 ? 'last' : 'middle');
const WORDLIKE: ReadonlySet<AssembleTokenKind> = new Set(['word', 'chunk', 'letter']);
/** How a piece is written: "Ca", "NA" and "ta" each stand out among the others. */
const caseOf = (text: string): 'capital' | 'capitals' | 'small' => (/^\p{Lu}{2,}$/u.test(text) ? 'capitals' : /^\p{Lu}/u.test(text) ? 'capital' : 'small');

/** Another term as decoy pieces, cut the way the answer is: chunks
 *  beside chunks, letters beside letters, whole words beside words. */
function decoyPieces(answer: readonly AssembleToken[], kind: TermKind, other: string, tokens: readonly AssembleToken[]): DecoyPiece[] {
  const placed = (pieces: readonly AssembleToken[]): DecoyPiece[] => pieces.map((piece, i) => ({ ...piece, place: placeOf(i, pieces.length) }));
  const otherKind = classifyTerm(other);
  if ((kind !== 'word' && kind !== 'words') || (otherKind !== 'word' && otherKind !== 'words')) return placed(tokens);
  const words = assembleRevealText(other).match(/\p{L}+/gu) ?? [];
  if (kind === 'words') return otherKind === 'words' ? placed(tokens) : words.map((text) => ({ text, kind: 'word', place: 'middle' }));
  if (answer.every((token) => token.kind === 'letter')) return words.flatMap((word) => placed(Array.from(word, (text) => ({ text, kind: 'letter' as const }))));
  return otherKind === 'word' ? placed(tokens) : words.filter((word) => word.length > 3).flatMap((word) => placed(tokenizeSingleWord(word)));
}

/** Whether a piece of text would be a fair wrong choice: not a copy of an
 *  answer piece, and for words not a stretch the answer itself has at a
 *  piece's edge ("Cat" beside Ca-ta-bo-lism would be right and marked wrong). */
function fairDecoy(answer: readonly AssembleToken[]): (piece: AssembleToken) => boolean {
  const exact = new Set(answer.map((token) => normalizeTokenText(token.text)));
  const fold = (text: string): string => normalizeTokenText(text).toLowerCase();
  const rests = answer.map((_, i) => fold(answer.slice(i).map((token) => token.text).join('')));
  return (piece) => {
    if (exact.has(normalizeTokenText(piece.text))) return false;
    return !WORDLIKE.has(piece.kind) || !rests.some((rest) => rest.startsWith(fold(piece.text)));
  };
}

/** Decoys that could belong: one that opens another term, one that ends
 *  another, then ones from the middle. Each is matched to the answer piece it
 *  competes with by kind, capital and length, so neither a lone capital nor a
 *  lone word ending gives its place away. */
function pickDecoys(
  answer: readonly AssembleToken[],
  others: readonly DecoyPiece[],
  count: number,
  random: () => number
): AssembleToken[] {
  if (count <= 0 || answer.length === 0) return [];
  const kinds = new Set(answer.map((token) => token.kind));
  const fair = fairDecoy(answer);
  const taken = new Set<string>();
  let pool = others.filter(fair);
  const picked: AssembleToken[] = [];
  const places: readonly Place[] = ['first', 'last', 'middle', 'first'];
  for (let i = 0; i < count && pool.length > 0; i += 1) {
    const place = places[i % places.length]!;
    const rival = answer[place === 'first' ? 0 : place === 'last' ? answer.length - 1 : Math.floor(answer.length / 2)]!;
    let best = pool[0]!;
    let bestScore = Infinity;
    for (const piece of pool) {
      const score =
        (kinds.has(piece.kind) ? 0 : 100) +
        // Decoys written for this card beat whatever the other cards hold.
        (piece.own ? 0 : 40) +
        (caseOf(piece.text) === caseOf(rival.text) ? 0 : 20) +
        (piece.place === place ? 0 : 10) +
        Math.abs(piece.text.length - rival.text.length) +
        // Close calls vary from one round to the next.
        random() * 3;
      if (score < bestScore) {
        bestScore = score;
        best = piece;
      }
    }
    const { place: _place, own: _own, ...token } = best;
    picked.push(token);
    taken.add(normalizeTokenText(best.text).toLowerCase());
    pool = pool.filter((piece) => !taken.has(normalizeTokenText(piece.text).toLowerCase()));
  }
  return picked;
}

/** True when the answer pieces sit in answer order (decoys aside) — a
 *  bench dealt already solved is re-shuffled while the seed allows. */
function looksSolved(tiles: readonly AssembleTile[]): boolean {
  const real = tiles.filter((t) => !t.decoy);
  return real.every((tile, i) => tile.answerIndex === i);
}

/** Deal a round: up to `count` usable cards in seeded order, each with its
 *  answer pieces plus the decoys its position earns, shuffled on the
 *  bench. They come from the card's own decoys first, then from every other
 *  usable card in the set. */
export function buildAssembleRound(
  cards: readonly StudyCard[],
  random: () => number,
  count: number = ASSEMBLE_ROUND
): AssembleRoundCard[] {
  const usable = usableAssembleCards(cards);
  const tokensByCard = new Map<string, AssembleToken[]>(usable.map((card) => [card.id, tokenizeTerm(card.term)]));
  const picked = shuffle(usable, random).slice(0, Math.max(0, count));
  return picked.map((card, index) => {
    const answer = tokensByCard.get(card.id) ?? [];
    const kind = classifyTerm(card.term);
    const others = usable
      .filter((other) => other.id !== card.id)
      .flatMap((other) => decoyPieces(answer, kind, other.term, tokensByCard.get(other.id) ?? []));
    const own = (card.decoys ?? []).flatMap((text) => decoyPieces(answer, kind, text, tokenizeTerm(text)).map((piece) => ({ ...piece, own: true })));
    const wanted = Math.min(decoyCountForIndex(index), Math.max(1, BENCH_MAX - answer.length));
    const decoys = pickDecoys(answer, [...own, ...others], wanted, random);
    let tiles: AssembleTile[] = [
      ...answer.map((token, i): AssembleTile => ({ ...token, uid: `${card.id}:a${i}`, decoy: false, answerIndex: i })),
      ...decoys.map((token, i): AssembleTile => ({ ...token, uid: `${card.id}:d${i}`, decoy: true, answerIndex: null }))
    ];
    for (let attempt = 0; attempt < 6 && tiles.length > 1 && looksSolved(tiles); attempt += 1) {
      tiles = shuffle(tiles, random);
    }
    if (tiles.length > 1 && looksSolved(tiles)) tiles = shuffle(tiles, random);
    return { card, answer, tiles };
  });
}

/* ── checking and scoring ───────────────────────────────────────────── */

/** Placed piece texts against the answer, in order. Identical pieces are
 *  interchangeable: only the text in each slot matters, so either "2"
 *  tile (or a decoy copy of one) fills a "2" slot. */
export function isCorrectAssembly(placedTexts: readonly string[], answer: readonly AssembleToken[]): boolean {
  return (
    placedTexts.length === answer.length &&
    placedTexts.every((text, i) => normalizeTokenText(text) === normalizeTokenText(answer[i]!.text))
  );
}

/** Rail slots whose piece is out of place (wrong piece, or a decoy). */
export function wrongPiecePositions(placedTexts: readonly string[], answer: readonly AssembleToken[]): number[] {
  const wrong: number[] = [];
  placedTexts.forEach((text, i) => {
    if (i >= answer.length || normalizeTokenText(text) !== normalizeTokenText(answer[i]!.text)) wrong.push(i);
  });
  return wrong;
}

/** Speed bonus for a first-try assembly: the full bonus for an instant
 *  answer, fading linearly to zero over SPEED_WINDOW_MS. Calm mode and
 *  second tries earn none. Always an integer. */
export function speedBonus(elapsedMs: number, calm: boolean): number {
  if (calm) return 0;
  const fraction = 1 - Math.max(0, elapsedMs) / SPEED_WINDOW_MS;
  return Math.round(SPEED_BONUS_MAX * Math.min(1, Math.max(0, fraction)));
}

/** Points for assembling a card: 100 on the first try, 50 on the second,
 *  plus the speed bonus on a first try outside calm mode. */
export function assemblePoints(firstTry: boolean, elapsedMs: number, calm: boolean): number {
  return (firstTry ? 100 : 50) + (firstTry ? speedBonus(elapsedMs, calm) : 0);
}

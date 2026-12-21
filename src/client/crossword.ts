/**
 * Pure logic for Crossword: which card terms can fit a grid, how clues are
 * masked so they never give the answer away, and a seeded greedy layout
 * that crosses words like a newspaper puzzle. No React, clocks or ambient
 * randomness: the caller injects `random`, so the same cards and seed
 * always build the same grid. Answers are card terms, clues are card
 * definitions, on the client by design (SEC-1: game modes, like Match).
 */

import type { StudyCard } from '../core/facts';

/** Fewest usable terms a round needs. */
export const CROSSWORD_MIN_TERMS = 3;
/** Most words aimed for in one grid. */
export const CROSSWORD_MAX_WORDS = 12;
/** Shortest and longest answer, in letters once separators are removed. */
export const CROSSWORD_MIN_LENGTH = 2;
export const CROSSWORD_MAX_LENGTH = 15;
/** Grid span caps: the layout tries the smaller one first. */
export const CROSSWORD_GRID_LIMIT = 15;
export const CROSSWORD_GRID_WIDE_LIMIT = 17;
/** Candidate terms the layout search considers, so a huge set stays fast. */
export const CROSSWORD_POOL_LIMIT = 40;
/** Layout attempts per grid size before the best one wins. */
export const CROSSWORD_ATTEMPTS = 40;
/** Clue text is clamped to about this many characters, with room to expand. */
export const CLUE_CLAMP_CHARS = 160;

export type SkipReason = 'too-short' | 'too-long' | 'symbols' | 'duplicate' | 'no-clue';

export type CrosswordCandidate = {
  cardId: string;
  /** The term as written (trimmed), accents intact. */
  term: string;
  definition: string;
  /** Letters with spaces, hyphens and apostrophes removed, accents intact. */
  letters: string[];
  /** Per-letter folded forms (see `foldLetter`), for typing and crossing. */
  foldedLetters: string[];
  /** Folded letters joined: the dedupe and clue-masking key. */
  folded: string;
  /** "(5, 4)" style length pattern shown beside the clue. */
  enumeration: string;
};

export type SkippedCard = { cardId: string; term: string; reason: SkipReason };

const LETTER = /\p{L}/u;
const HYPHEN = /[-‐‑–—]/u;
/** Space, hyphen variants and apostrophes: the only non-letters a term may carry. */
const SEPARATOR_CHAR = /[\s\-‐‑–—'’]/u;

/**
 * Fold one letter for comparison: case- and accent-insensitive, so "é"
 * typed as "e" still counts (learners without accent keys are not
 * punished). Greek final sigma folds to sigma.
 */
export function foldLetter(ch: string): string {
  if (ch === 'ς') return 'σ';
  const folded = ch.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
  return folded === '' ? ch.toLowerCase() : folded;
}

/** Fold a whole string letter by letter (see `foldLetter`). NFC first, so a decomposed accent folds with its base letter instead of surviving as its own unit. */
export function foldText(text: string): string {
  return [...text.normalize('NFC')].map(foldLetter).join('');
}

export type TermAnalysis = { letters: string[]; enumeration: string } | { reason: SkipReason };

/**
 * Whether a term can be a crossword answer, and its grid letters plus
 * enumeration. Only letters (any alphabet, via `\p{L}`) with spaces,
 * hyphens and apostrophes between them qualify; digits, symbols and
 * code or formula marks are refused as 'symbols', whatever their length.
 */
export function analyseTerm(term: string): TermAnalysis {
  // NFC once at the boundary: decomposed accents (e + combining mark, the
  // form macOS paste produces) are the same letters as their composed
  // spelling, not symbols, and must not leave an untypeable grid cell.
  const trimmed = term.trim().normalize('NFC');
  if (!trimmed) return { reason: 'symbols' };
  const letters: string[] = [];
  for (const ch of trimmed) {
    if (LETTER.test(ch)) letters.push(ch);
    else if (!SEPARATOR_CHAR.test(ch)) return { reason: 'symbols' };
  }
  if (letters.length < CROSSWORD_MIN_LENGTH) return { reason: 'too-short' };
  if (letters.length > CROSSWORD_MAX_LENGTH) return { reason: 'too-long' };
  // Enumeration chunks split on spaces and hyphens; an apostrophe stays
  // inside its chunk and is not counted ("don't" is one chunk of four).
  const chunks: Array<{ count: number; sepBefore: '-' | ' ' }> = [];
  let count = 0;
  let sepBefore: '-' | ' ' = ' ';
  for (const ch of trimmed) {
    if (HYPHEN.test(ch) || /\s/u.test(ch)) {
      if (count > 0) {
        chunks.push({ count, sepBefore });
        count = 0;
      }
      sepBefore = HYPHEN.test(ch) ? '-' : ' ';
    } else if (LETTER.test(ch)) {
      count += 1;
    }
  }
  if (count > 0) chunks.push({ count, sepBefore });
  if (chunks.length === 0) return { reason: 'symbols' };
  // Plain words, not crossword shorthand: "9 letters", "5 + 4 letters", "6-2-3 letters".
  const enumeration = `${chunks.map((c, i) => (i === 0 ? `${c.count}` : c.sepBefore === '-' ? `-${c.count}` : ` + ${c.count}`)).join('')} ${letters.length === 1 ? 'letter' : 'letters'}`;
  return { letters, enumeration };
}

/**
 * Cards usable as crossword answers: distinct folded answers (two cards
 * whose terms differ only by case, accents or spacing would fight over
 * one grid slot), a usable term and a definition to clue it with.
 * Everything else is reported in `skipped` with its reason, in card order.
 */
export function usableCandidates(cards: readonly StudyCard[]): { candidates: CrosswordCandidate[]; skipped: SkippedCard[] } {
  const candidates: CrosswordCandidate[] = [];
  const skipped: SkippedCard[] = [];
  const seenAnswers = new Set<string>();
  const seenIds = new Set<string>();
  for (const card of cards) {
    if (seenIds.has(card.id)) continue;
    seenIds.add(card.id);
    const analysed = analyseTerm(card.term);
    if ('reason' in analysed) {
      skipped.push({ cardId: card.id, term: card.term, reason: analysed.reason });
      continue;
    }
    if (!card.definition.trim()) {
      skipped.push({ cardId: card.id, term: card.term, reason: 'no-clue' });
      continue;
    }
    const foldedLetters = analysed.letters.map(foldLetter);
    const folded = foldedLetters.join('');
    if (seenAnswers.has(folded)) {
      skipped.push({ cardId: card.id, term: card.term, reason: 'duplicate' });
      continue;
    }
    seenAnswers.add(folded);
    candidates.push({
      cardId: card.id,
      term: card.term.trim().normalize('NFC'),
      definition: card.definition,
      letters: analysed.letters,
      foldedLetters,
      folded,
      enumeration: analysed.enumeration
    });
  }
  return { candidates, skipped };
}

/** Whether these cards can field a Crossword round: at least CROSSWORD_MIN_TERMS usable terms. */
export function crosswordEligible(cards: readonly StudyCard[]): boolean {
  return usableCandidates(cards).candidates.length >= CROSSWORD_MIN_TERMS;
}

const WORD_TOKEN = /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/gu;

/** Irregular plurals a study clue is likely to use (school and college STEM included). */
const IRREGULAR_PLURALS: Readonly<Record<string, readonly string[]>> = {
  child: ['children'],
  foot: ['feet'],
  tooth: ['teeth'],
  goose: ['geese'],
  mouse: ['mice'],
  louse: ['lice'],
  man: ['men'],
  woman: ['women'],
  person: ['people'],
  ox: ['oxen'],
  datum: ['data'],
  medium: ['media'],
  bacterium: ['bacteria'],
  criterion: ['criteria'],
  phenomenon: ['phenomena'],
  mitochondrion: ['mitochondria'],
  nucleus: ['nuclei'],
  fungus: ['fungi'],
  cactus: ['cacti'],
  stimulus: ['stimuli'],
  radius: ['radii'],
  alga: ['algae'],
  larva: ['larvae'],
  vertebra: ['vertebrae'],
  formula: ['formulae'],
  index: ['indices'],
  matrix: ['matrices'],
  vertex: ['vertices'],
  appendix: ['appendices'],
  leaf: ['leaves'],
  life: ['lives'],
  half: ['halves'],
  wolf: ['wolves'],
  knife: ['knives']
};

/** Regular-but-not-+s plurals and listed irregular ones of a folded word (city→cities, analysis→analyses). */
function plurals(base: string): string[] {
  // Own keys only: a term like "constructor" or "toString" must not reach Object.prototype.
  const out = Object.hasOwn(IRREGULAR_PLURALS, base) ? [...IRREGULAR_PLURALS[base]!] : [];
  if (/[^aeiou]y$/.test(base)) out.push(`${base.slice(0, -1)}ies`);
  if (base.endsWith('is') && base.length > 3) out.push(`${base.slice(0, -2)}es`);
  return out;
}

/**
 * The definition with the answer masked as "___" wherever it appears as a
 * whole word or phrase — including its plural and possessive forms
 * ("Cells divide" for cell) — case- and accent-insensitive, spaces and
 * hyphens interchangeable, so a clue like "A cell is the smallest unit"
 * never hands the learner the term. Unrelated longer words ("cellular"
 * for cell) stay. Markdown and math around the word survive.
 */
export function maskClue(definition: string, candidate: CrosswordCandidate): string {
  const foldedWord = (raw: string): string => foldText(raw.replace(/['’]/g, ''));
  // The answer itself, or the answer plus s/es (a possessive's 's folds
  // to the same trailing s once apostrophes are dropped).
  const isAnswerForm = (folded: string, base: string): boolean =>
    folded === base ||
    folded === `${base}s` ||
    folded === `${base}es` ||
    plurals(base).some((plural) => folded === plural || folded === `${plural}s`);
  const termWords = candidate.term
    .split(/[\s\-‐‑–—]+/u)
    .filter(Boolean)
    .map(foldedWord)
    .filter(Boolean);
  const tokens: Array<{ start: number; end: number; folded: string }> = [];
  for (const match of definition.matchAll(WORD_TOKEN)) {
    tokens.push({ start: match.index, end: match.index + match[0].length, folded: foldedWord(match[0]) });
  }
  let result = '';
  let cursor = 0;
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i]!;
    const lastWord = termWords.length - 1;
    const phrase =
      termWords.length > 1 &&
      termWords.every((word, k) => {
        const folded = tokens[i + k]?.folded;
        return folded !== undefined && (k === lastWord ? isAnswerForm(folded, word) : folded === word);
      })
        ? termWords.length
        : 0;
    if (phrase > 0) {
      result += `${definition.slice(cursor, token.start)}___`;
      cursor = tokens[i + phrase - 1]!.end;
      i += phrase;
    } else if (isAnswerForm(token.folded, candidate.folded)) {
      result += `${definition.slice(cursor, token.start)}___`;
      cursor = token.end;
      i += 1;
    } else {
      i += 1;
    }
  }
  return result + definition.slice(cursor);
}

/** Clamp clue source text to about `limit` characters, preferring a word boundary. */
export function clampClueText(text: string, limit: number = CLUE_CLAMP_CHARS): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  let cut = text.slice(0, limit);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > limit * 0.6) cut = cut.slice(0, lastSpace);
  return { text: `${cut.trimEnd()}…`, truncated: true };
}

export type CrosswordDirection = 'across' | 'down';

export type CrosswordEntry = {
  key: string;
  number: number;
  dir: CrosswordDirection;
  cardId: string;
  term: string;
  /** Definition with the answer masked, safe to show while playing. */
  clue: string;
  /** Definition as written, shown on the done screen only. */
  definition: string;
  enumeration: string;
  length: number;
  start: { x: number; y: number };
  cells: Array<{ x: number; y: number }>;
};

export type CrosswordCell = {
  x: number;
  y: number;
  /** Answer letter as first placed, accents intact (the done-screen form). */
  letter: string;
  folded: string;
  number: number | null;
};

export type CrosswordPuzzle = {
  width: number;
  height: number;
  /** Filled cells only, in row-major order. */
  cells: CrosswordCell[];
  /** Numbered entries, in clue order (by number, across before down). */
  entries: CrosswordEntry[];
  /** Usable cards that could not be crossed into this grid. */
  unplaced: Array<{ cardId: string; term: string }>;
  intersections: number;
};

/** "x,y" key for a grid position, the map key `filled` state uses in the component. */
export const posKey = (x: number, y: number): string => `${x},${y}`;

/** Whether every cell of `entry` holds the right letter (folded comparison). */
export function entryIsCorrect(puzzle: CrosswordPuzzle, entry: CrosswordEntry, filledByKey: ReadonlyMap<string, string>): boolean {
  const foldedByKey = new Map(puzzle.cells.map((c) => [posKey(c.x, c.y), c.folded]));
  return entry.cells.every((cell) => {
    const typed = filledByKey.get(posKey(cell.x, cell.y));
    return typed !== undefined && typed !== '' && foldText(typed) === foldedByKey.get(posKey(cell.x, cell.y));
  });
}

/**
 * Round score: 100 per word solved by typing, minus 15 per revealed
 * letter and 5 per Check press, floored at 0, plus a time bonus that
 * decays from 120 over the first two minutes (none in calm mode).
 */
export function timeBonus(elapsedMs: number, calm: boolean): number {
  if (calm || elapsedMs <= 0) return 0;
  return Math.max(0, Math.min(120, 120 - Math.floor(elapsedMs / 1000)));
}

export type CrosswordScoreInput = {
  solved: number;
  revealedLetters: number;
  checks: number;
  elapsedMs: number;
  calm: boolean;
};

export function crosswordScore({ solved, revealedLetters, checks, elapsedMs, calm }: CrosswordScoreInput): number {
  return Math.max(0, solved * 100 - revealedLetters * 15 - checks * 5 + timeBonus(elapsedMs, calm));
}

/* ── Seeded greedy layout ──────────────────────────────────────────── */

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

type PlacedCell = { folded: string; display: string; across: number; down: number };
type Placement = { candidate: CrosswordCandidate; dir: CrosswordDirection; x: number; y: number; crossings: number };
type BoundingBox = { minX: number; maxX: number; minY: number; maxY: number };
type Attempt = {
  placements: Placement[];
  grid: Map<string, PlacedCell>;
  box: BoundingBox;
  intersections: number;
};

const DIRECTIONS: readonly CrosswordDirection[] = ['across', 'down'];

/**
 * Crossings if `candidate` sits at (x, y) in `dir`, or -1 when illegal:
 * a letter mismatch, a collinear overlap, a letter jammed against either
 * end, or a parallel neighbour touching the word's side. The bounding
 * box may not grow past `limit` cells in either dimension.
 */
function tryPlace(
  grid: ReadonlyMap<string, PlacedCell>,
  candidate: CrosswordCandidate,
  dir: CrosswordDirection,
  x: number,
  y: number,
  box: BoundingBox,
  limit: number
): number {
  const dx = dir === 'across' ? 1 : 0;
  const dy = dir === 'down' ? 1 : 0;
  const px = dy;
  const py = dx;
  const length = candidate.foldedLetters.length;
  if (grid.has(posKey(x - dx, y - dy)) || grid.has(posKey(x + dx * length, y + dy * length))) return -1;
  const endX = x + dx * (length - 1);
  const endY = y + dy * (length - 1);
  if (Math.max(box.maxX, x, endX) - Math.min(box.minX, x, endX) + 1 > limit) return -1;
  if (Math.max(box.maxY, y, endY) - Math.min(box.minY, y, endY) + 1 > limit) return -1;
  let crossings = 0;
  for (let i = 0; i < length; i += 1) {
    const cx = x + dx * i;
    const cy = y + dy * i;
    const existing = grid.get(posKey(cx, cy));
    if (existing) {
      if (existing.folded !== candidate.foldedLetters[i]) return -1;
      if (dir === 'across' ? existing.across >= 0 : existing.down >= 0) return -1;
      crossings += 1;
    } else if (grid.has(posKey(cx + px, cy + py)) || grid.has(posKey(cx - px, cy - py))) {
      return -1;
    }
  }
  return crossings;
}

/** Every legal crossing placement of `candidate` against the letters already down. */
function findPlacements(
  grid: ReadonlyMap<string, PlacedCell>,
  candidate: CrosswordCandidate,
  box: BoundingBox,
  limit: number
): Array<{ dir: CrosswordDirection; x: number; y: number; crossings: number }> {
  const out: Array<{ dir: CrosswordDirection; x: number; y: number; crossings: number }> = [];
  const seen = new Set<string>();
  for (const [key, cell] of grid) {
    const comma = key.indexOf(',');
    const cx = Number(key.slice(0, comma));
    const cy = Number(key.slice(comma + 1));
    candidate.foldedLetters.forEach((ch, i) => {
      if (ch !== cell.folded) return;
      for (const dir of DIRECTIONS) {
        const sx = dir === 'across' ? cx - i : cx;
        const sy = dir === 'down' ? cy - i : cy;
        const id = `${dir}:${sx},${sy}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const crossings = tryPlace(grid, candidate, dir, sx, sy, box, limit);
        if (crossings > 0) out.push({ dir, x: sx, y: sy, crossings });
      }
    });
  }
  return out;
}

function applyPlacement(attempt: Attempt, placement: Placement): void {
  const wordIndex = attempt.placements.length;
  const dx = placement.dir === 'across' ? 1 : 0;
  const dy = placement.dir === 'down' ? 1 : 0;
  const { candidate } = placement;
  for (let i = 0; i < candidate.foldedLetters.length; i += 1) {
    const cx = placement.x + dx * i;
    const cy = placement.y + dy * i;
    const key = posKey(cx, cy);
    const existing = attempt.grid.get(key);
    if (existing) {
      if (placement.dir === 'across') existing.across = wordIndex;
      else existing.down = wordIndex;
      // Prefer the accented spelling at a crossing ("café" over "cafe").
      const letter = candidate.letters[i]!;
      if (letter !== foldLetter(letter) && existing.display === foldLetter(existing.display)) existing.display = letter;
    } else {
      attempt.grid.set(key, {
        folded: candidate.foldedLetters[i]!,
        display: candidate.letters[i]!,
        across: placement.dir === 'across' ? wordIndex : -1,
        down: placement.dir === 'down' ? wordIndex : -1
      });
    }
    attempt.box.minX = Math.min(attempt.box.minX, cx);
    attempt.box.maxX = Math.max(attempt.box.maxX, cx);
    attempt.box.minY = Math.min(attempt.box.minY, cy);
    attempt.box.maxY = Math.max(attempt.box.maxY, cy);
  }
  attempt.placements.push(placement);
  attempt.intersections += placement.crossings;
}

/**
 * One greedy pass: the longest word goes across first (ties shuffled by
 * the seed), then each remaining word takes the best legal crossing the
 * seed picks among the most-crossed, most central options. Words with no
 * legal crossing are left for a later attempt.
 */
function buildAttempt(pool: readonly CrosswordCandidate[], random: () => number, limit: number): Attempt {
  const attempt: Attempt = {
    placements: [],
    grid: new Map(),
    box: { minX: 0, maxX: 0, minY: 0, maxY: 0 },
    intersections: 0
  };
  const order = shuffle(pool, random).sort((a, b) => b.foldedLetters.length - a.foldedLetters.length);
  const first = order[0];
  if (!first) return attempt;
  applyPlacement(attempt, { candidate: first, dir: 'across', x: 0, y: 0, crossings: 0 });
  for (const candidate of order.slice(1)) {
    if (attempt.placements.length >= CROSSWORD_MAX_WORDS) break;
    const options = findPlacements(attempt.grid, candidate, attempt.box, limit);
    if (options.length === 0) continue;
    const centreX = (attempt.box.minX + attempt.box.maxX) / 2;
    const centreY = (attempt.box.minY + attempt.box.maxY) / 2;
    const dist = (o: { dir: CrosswordDirection; x: number; y: number }): number => {
      const mx = o.dir === 'across' ? o.x + (candidate.foldedLetters.length - 1) / 2 : o.x;
      const my = o.dir === 'down' ? o.y + (candidate.foldedLetters.length - 1) / 2 : o.y;
      return (mx - centreX) ** 2 + (my - centreY) ** 2;
    };
    options.sort((a, b) => b.crossings - a.crossings || dist(a) - dist(b));
    const top = options.slice(0, 3);
    const chosen = top[Math.floor(random() * top.length)]!;
    applyPlacement(attempt, { candidate, dir: chosen.dir, x: chosen.x, y: chosen.y, crossings: chosen.crossings });
  }
  return attempt;
}

/** Better grid first: more words, then more crossings, then more compact. */
function isBetterAttempt(a: Attempt, b: Attempt): boolean {
  if (a.placements.length !== b.placements.length) return a.placements.length > b.placements.length;
  if (a.intersections !== b.intersections) return a.intersections > b.intersections;
  const area = (t: Attempt): number => (t.box.maxX - t.box.minX + 1) * (t.box.maxY - t.box.minY + 1);
  return area(a) < area(b);
}

/** Trim an attempt into a numbered puzzle at origin (0, 0). */
function toPuzzle(attempt: Attempt, candidates: readonly CrosswordCandidate[]): CrosswordPuzzle {
  const { minX, minY } = attempt.box;
  const width = attempt.box.maxX - minX + 1;
  const height = attempt.box.maxY - minY + 1;
  const startsAcross = new Set<string>();
  const startsDown = new Set<string>();
  for (const p of attempt.placements) {
    (p.dir === 'across' ? startsAcross : startsDown).add(posKey(p.x - minX, p.y - minY));
  }
  const numbers = new Map<string, number>();
  let nextNumber = 1;
  const cellNumber = (x: number, y: number): number | null => {
    const key = posKey(x, y);
    if (!startsAcross.has(key) && !startsDown.has(key)) return null;
    let number = numbers.get(key);
    if (number === undefined) {
      number = nextNumber;
      nextNumber += 1;
      numbers.set(key, number);
    }
    return number;
  };
  const cells: CrosswordCell[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const placed = attempt.grid.get(posKey(x + minX, y + minY));
      if (!placed) continue;
      cells.push({ x, y, letter: placed.display, folded: placed.folded, number: cellNumber(x, y) });
    }
  }
  const entries: CrosswordEntry[] = attempt.placements.map((p) => {
    const sx = p.x - minX;
    const sy = p.y - minY;
    const dx = p.dir === 'across' ? 1 : 0;
    const dy = p.dir === 'down' ? 1 : 0;
    const number = numbers.get(posKey(sx, sy)) ?? 0;
    return {
      key: `${number}-${p.dir}`,
      number,
      dir: p.dir,
      cardId: p.candidate.cardId,
      term: p.candidate.term,
      clue: maskClue(p.candidate.definition, p.candidate),
      definition: p.candidate.definition,
      enumeration: p.candidate.enumeration,
      length: p.candidate.foldedLetters.length,
      start: { x: sx, y: sy },
      cells: p.candidate.foldedLetters.map((_, i) => ({ x: sx + dx * i, y: sy + dy * i }))
    };
  });
  entries.sort((a, b) => a.number - b.number || (a.dir === b.dir ? 0 : a.dir === 'across' ? -1 : 1));
  const placedIds = new Set(attempt.placements.map((p) => p.candidate.cardId));
  return {
    width,
    height,
    cells,
    entries,
    unplaced: candidates.filter((c) => !placedIds.has(c.cardId)).map((c) => ({ cardId: c.cardId, term: c.term })),
    intersections: attempt.intersections
  };
}

/**
 * Build the best grid the seed can find: many greedy attempts at the
 * 15x15 cap, keeping the most words, then crossings, then compactness;
 * a second round at 17x17 only when the smaller grid cannot field a
 * round. Words that never cross are reported in `unplaced`. Returns
 * null only when there are no candidates at all.
 */
export function buildCrossword(candidates: readonly CrosswordCandidate[], random: () => number): CrosswordPuzzle | null {
  if (candidates.length === 0) return null;
  const pool =
    candidates.length > CROSSWORD_POOL_LIMIT ? shuffle(candidates, random).slice(0, CROSSWORD_POOL_LIMIT) : [...candidates];
  const runAttempts = (limit: number): Attempt => {
    let best: Attempt | null = null;
    const target = Math.min(CROSSWORD_MAX_WORDS, pool.length);
    for (let i = 0; i < CROSSWORD_ATTEMPTS; i += 1) {
      const attempt = buildAttempt(pool, random, limit);
      if (!best || isBetterAttempt(attempt, best)) best = attempt;
      if (best.placements.length >= target && i >= 7) break;
    }
    return best!;
  };
  let best = runAttempts(CROSSWORD_GRID_LIMIT);
  if (best.placements.length < CROSSWORD_MIN_TERMS) {
    const wide = runAttempts(CROSSWORD_GRID_WIDE_LIMIT);
    if (isBetterAttempt(wide, best)) best = wide;
  }
  return toPuzzle(best, candidates);
}



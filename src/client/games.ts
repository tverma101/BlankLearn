/**
 * Pure logic for the card games (Arcade, Blocks and Memory): question
 * dealing, arcade scoring, the block board and the memory deal. Keeping
 * this free of React and clocks lets tests inject a seeded `random` and
 * check exact outcomes, the same way Match deals its tiles. Arcade and
 * Blocks show a card's term and ask for its definition side, and Memory
 * deals each card's two sides as tiles, so the pairs are on the client by
 * design (SEC-1: game modes, like Match) and no test/learn answer key is
 * involved.
 */

import type { StudyCard } from '../core/facts';

/** Fewest cards a round needs: one answer plus three distinct distractors. */
export const GAME_MIN_CARDS = 4;
/** Options shown per question. */
export const GAME_OPTIONS = 4;
/** Questions in an arcade round (fewer on a small set). */
export const ARCADE_ROUND = 10;
/** Questions in a blocks game (fewer on a small set). */
export const BLOCKS_ROUND = 20;
/** Milliseconds to answer one arcade question. */
export const ARCADE_TIME_MS = 10_000;

export type GameQuestion = {
  cardId: string;
  /** The term side, shown as the prompt. */
  prompt: string;
  options: Array<{ cardId: string; text: string }>;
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
 * Deal `count` questions over `cards`: a shuffled deck, each card asked once
 * at most and each term shown as a prompt at most once (two cards can share a
 * term with different definitions; asking both would show the same prompt
 * with two different right answers), with the answer plus three distractors
 * whose definition-side texts differ from it and each other (so no option is
 * ambiguous). Cards that cannot offer three distinct distractors are
 * skipped. Returns fewer than GAME_MIN_CARDS questions when the set cannot
 * field a round; callers treat that as "needs at least four cards".
 */
export function buildQuestions(cards: readonly StudyCard[], random: () => number, count: number): GameQuestion[] {
  const byId = new Map<string, StudyCard>();
  for (const card of cards) if (!byId.has(card.id)) byId.set(card.id, card);
  const pool = [...byId.values()];
  const questions: GameQuestion[] = [];
  const prompts = new Set<string>();
  for (const card of shuffle(pool, random).slice(0, count)) {
    if (prompts.has(card.term)) continue;
    const seen = new Set<string>([card.definition]);
    const distractors: StudyCard[] = [];
    for (const other of shuffle(pool, random)) {
      if (other.id === card.id || seen.has(other.definition)) continue;
      seen.add(other.definition);
      distractors.push(other);
      if (distractors.length === GAME_OPTIONS - 1) break;
    }
    if (distractors.length < GAME_OPTIONS - 1) continue;
    prompts.add(card.term);
    const options = shuffle([card, ...distractors], random).map((c) => ({ cardId: c.id, text: c.definition }));
    questions.push({ cardId: card.id, prompt: card.term, options });
  }
  return questions;
}

/**
 * Whether these cards can field a round of either game: at least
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

/** Points for one arcade answer: 100 for right, plus up to 100 for speed. */
export function arcadePoints(correct: boolean, remainingMs: number, timeMs: number): number {
  if (!correct || timeMs <= 0) return 0;
  const fraction = Math.min(1, Math.max(0, remainingMs / timeMs));
  return 100 + Math.round(100 * fraction);
}

/* ── Memory (face-down concentration) ─────────────────────────────── */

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
 * Which cards survive a shared term or definition depends on order, as in
 * Match; the deal shuffles first, so tests seed the random.
 */
export function distinctMemoryCards(cards: readonly StudyCard[]): StudyCard[] {
  const terms = new Set<string>();
  const definitions = new Set<string>();
  return cards.filter((card) => {
    if (terms.has(card.term) || definitions.has(card.definition)) return false;
    terms.add(card.term);
    definitions.add(card.definition);
    return true;
  });
}

/** Whether these cards can field a Memory deal: at least MEMORY_MIN_PAIRS usable pairs. */
export function memoryEligible(cards: readonly StudyCard[]): boolean {
  return distinctMemoryCards(cards).length >= MEMORY_MIN_PAIRS;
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

/* ── Blocks board ────────────────────────────────────────────────────── */

export const BOARD_COLS = 8;
export const BOARD_ROWS = 10;

/** One tetromino: cells as [x, y] offsets from its top-left, y growing down. */
export type Piece = { cells: ReadonlyArray<readonly [number, number]>; width: number; height: number; tone: number };

const piece = (rows: string[], tone: number): Piece => {
  const cells: Array<readonly [number, number]> = [];
  rows.forEach((row, y) => {
    [...row].forEach((ch, x) => {
      if (ch === '#') cells.push([x, y] as const);
    });
  });
  return { cells, width: Math.max(...rows.map((r) => r.length)), height: rows.length, tone };
};

/** The seven tetrominoes. `tone` picks a colour class in CSS. */
export const PIECES: Piece[] = [
  piece(['####'], 0),
  piece(['##', '##'], 1),
  piece(['.#.', '###'], 2),
  piece(['#..', '###'], 3),
  piece(['..#', '###'], 4),
  piece(['.##', '##.'], 5),
  piece(['##.', '.##'], 6)
];

/** The piece a correct answer earns next. */
export function nextPiece(random: () => number): Piece {
  return PIECES[Math.floor(random() * PIECES.length)] ?? PIECES[0]!;
}

/** Board cells: rows top to bottom, each the tone of the piece that filled it, or null. */
export type Board = Array<Array<number | null>>;

export const emptyBoard = (): Board => Array.from({ length: BOARD_ROWS }, () => Array<number | null>(BOARD_COLS).fill(null));

/** Points for clearing lines at once: single, double, triple, four. */
export const LINE_SCORES = [0, 100, 300, 500, 800] as const;

const fits = (board: Board, pieceShape: Piece, col: number, row: number): boolean =>
  pieceShape.cells.every(([x, y]) => {
    const cx = col + x;
    const cy = row + y;
    return cx >= 0 && cx < BOARD_COLS && cy >= 0 && cy < BOARD_ROWS && board[cy]![cx] === null;
  });

/** The row `pieceShape` dropped in `col` (left edge, clamped) lands on, or -1 when it no longer fits. */
export function landingRow(board: Board, pieceShape: Piece, col: number): number {
  const left = Math.max(0, Math.min(col, BOARD_COLS - pieceShape.width));
  for (let row = BOARD_ROWS - pieceShape.height; row >= 0; row -= 1) {
    if (fits(board, pieceShape, left, row)) return row;
  }
  return -1;
}

/**
 * Drop `pieceShape` in `col` (its left edge, clamped to the board). The piece
 * falls to the lowest free placement. Returns the new board plus cleared
 * lines, or `placed: false` when the piece no longer fits — the game is over.
 */
export function dropPiece(
  board: Board,
  pieceShape: Piece,
  col: number
): { board: Board; placed: boolean; cleared: number; row: number; col: number; placedCells: ReadonlyArray<readonly [number, number]> } {
  const left = Math.max(0, Math.min(col, BOARD_COLS - pieceShape.width));
  const row = landingRow(board, pieceShape, left);
  if (row < 0) return { board, placed: false, cleared: 0, row: -1, col: left, placedCells: [] };
  const next = board.map((r) => [...r]);
  for (const [x, y] of pieceShape.cells) next[row + y]![left + x] = pieceShape.tone;
  const { board: clearedBoard, cleared, clearedRows } = clearLines(next);
  const clearedRowSet = new Set(clearedRows);
  // Coordinates are post-clear coordinates: cells in a cleared row are gone,
  // and cells above it fall by the number of cleared rows below them.
  const placedCells = pieceShape.cells.flatMap(([x, y]) => {
    const boardY = row + y;
    if (clearedRowSet.has(boardY)) return [];
    const fall = clearedRows.filter((clearedY) => clearedY > boardY).length;
    return [[left + x, boardY + fall] as const];
  });
  return { board: clearedBoard, placed: true, cleared, row, col: left, placedCells };
}

/** Remove full rows and let everything above fall. */
export function clearLines(board: Board): { board: Board; cleared: number; clearedRows: number[] } {
  const clearedRows = board.flatMap((row, y) => (row.every((cell) => cell !== null) ? [y] : []));
  const kept = board.filter((row) => row.some((cell) => cell === null));
  const cleared = board.length - kept.length;
  while (kept.length < BOARD_ROWS) kept.unshift(Array<number | null>(BOARD_COLS).fill(null));
  return { board: kept, cleared, clearedRows };
}

/** Filled cells, for tests and the board's summary text. */
export const filledCells = (board: Board): number => board.flat().filter((cell) => cell !== null).length;

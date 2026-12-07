import type { GenerationOptions } from './types.js';

/** Per-block automatic caps used when the caller does not supply one. */
export const DEFAULT_MAX_BLANKS_PER_BLOCK: Readonly<Record<string, number>> = {
  heading: 1,
  paragraph: 3,
  'list-item': 2,
  blockquote: 2,
  'table-cell': 1,
  'code-block': 0,
  other: 2,
};

/**
 * A pasted note can be one enormous paragraph. The paragraph cap applies to
 * each virtual chunk so a long block cannot collapse the whole exercise.
 * Explicit `maxBlanksPerBlock` remains a cap for the real block.
 */
export const PARAGRAPH_CAP_CHUNK_WORDS = 60;

export type BlockCapPolicy = {
  /** Count blanks for this range's block or paragraph chunk. */
  keyFor(blockId: string, rangeEnd: number): string;
  /** Maximum blanks allowed in that block or chunk. */
  capFor(blockId: string): number;
};

/**
 * The single owner of per-block cap semantics. The selector applies the cap
 * while accepting candidates; final selection applies the same cap while
 * refilling. Both must resolve `maxBlanksPerBlock`, block type, and paragraph
 * chunking identically, so neither may carry its own copy.
 */
export function createBlockCapPolicy(args: {
  maxPerBlock: number | null;
  blockTypeOf: (blockId: string) => string | undefined;
  tokenStartsOf: (blockId: string) => readonly number[] | undefined;
}): BlockCapPolicy {
  const { maxPerBlock, blockTypeOf, tokenStartsOf } = args;
  return {
    keyFor(blockId: string, rangeEnd: number): string {
      if (maxPerBlock !== null) return blockId;
      if (blockTypeOf(blockId) !== 'paragraph') return blockId;
      const starts = tokenStartsOf(blockId);
      if (!starts || starts.length === 0) return blockId;
      // Number of tokens before this range ends; each chunk gets the
      // paragraph cap independently. Using the end keeps a phrase that
      // crosses a chunk boundary in one chunk instead of splitting the term.
      let lo = 0;
      let hi = starts.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((starts[mid] as number) < rangeEnd) lo = mid + 1;
        else hi = mid;
      }
      return `${blockId}#${Math.floor(lo / PARAGRAPH_CAP_CHUNK_WORDS)}`;
    },
    capFor(blockId: string): number {
      return (
        maxPerBlock ??
        DEFAULT_MAX_BLANKS_PER_BLOCK[blockTypeOf(blockId) ?? 'other'] ??
        2
      );
    },
  };
}

/**
 * Share of the safe, distinct terms a difficulty may blank. The word-based
 * target is an aspirational density; on a real guide the unique complete
 * terms are far fewer than that target, so the difficulty ramp is applied to
 * the pool that actually survived proof, answer visibility, caps and spacing.
 * At 0 two-fifths of the pool is enough for an easy quiz; 100 uses all of it.
 */
export function difficultyPoolShare(slider: number): number {
  const clamped = Math.min(100, Math.max(0, slider));
  return 0.4 + 0.6 * (clamped / 100);
}

/**
 * How many of the available safe terms one difficulty may keep. Always keeps
 * at least one blank when any are available, and never invents candidates.
 */
export function difficultyKeepCount(available: number, slider: number): number {
  if (available <= 0) return 0;
  const share = difficultyPoolShare(slider);
  return Math.max(1, Math.min(available, Math.ceil(available * share)));
}

export const DEFAULT_MIN_TOKEN_GAP = 2;

/** Each blank should test a different term unless the caller opts in. */
export function allowsRepeatedAnswers(options?: GenerationOptions): boolean {
  return options?.allowRepeatAnswers === true;
}

/**
 * Read a caller-supplied whole-number option. Invalid values are absent; valid
 * values are floored and clamped to zero so selection and pruning agree.
 */
export function readCounterOption(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return Math.max(0, Math.floor(raw));
}

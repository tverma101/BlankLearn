import type { ParsedTextNode } from './internal.js';
import type { Candidate, GenerationOptions } from './types.js';
import { COMMON_CLAUSE_VERBS } from './illustrative.js';

/** A bare infinitive is a predicate, not a content noun: `… to continue`,
 * `… can divide`. The candidate extractor can accept it after `to` because a
 * preposition also introduces nouns (`to school`), so selection applies the
 * closed verb lexicon in the positions where a bare verb is the only reading. */
export function isBareInfinitive(candidate: Candidate, source: string): boolean {
  if (candidate.kind !== 'word') return false;
  if (!COMMON_CLAUSE_VERBS.has(candidate.normalizedSurface.trim().toLowerCase())) return false;
  const before = source.slice(Math.max(0, candidate.range.start - 16), candidate.range.start);
  return /(?:^|[^\p{L}\p{N}_])(?:to|can|could|may|might|must|shall|should|will|would)\s+$/u.test(
    before,
  );
}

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

export type BlockToken = { start: number; end: number };
export type BlockTokenIndex = ReadonlyMap<string, readonly BlockToken[]>;

const BLOCK_TOKEN_RE = /[\p{L}\p{N}]+(?:['’ʼ-][\p{L}\p{N}]+)*/gu;

/** The one owner of block tokenization. Both the selector and final selection
 * consume this index so token-gap checks and paragraph chunking agree. */
export function buildBlockTokenIndex(
  textNodes: readonly ParsedTextNode[],
): BlockTokenIndex {
  const byBlock = new Map<string, BlockToken[]>();
  for (const node of [...textNodes].sort((a, b) => a.range.start - b.range.start)) {
    const tokens = byBlock.get(node.blockId) ?? [];
    for (const match of node.text.matchAll(BLOCK_TOKEN_RE)) {
      const start = node.range.start + (match.index ?? 0);
      tokens.push({ start, end: start + match[0].length });
    }
    byBlock.set(node.blockId, tokens);
  }
  return byBlock;
}

export type BlockCapPolicy = {
  /** Caller-supplied whole-block cap, or null when defaults/chunking apply. */
  readonly maxPerBlock: number | null;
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
  tokensOf: (blockId: string) => readonly { start: number }[] | undefined;
}): BlockCapPolicy {
  const { maxPerBlock, blockTypeOf, tokensOf } = args;
  return {
    maxPerBlock,
    keyFor(blockId: string, rangeEnd: number): string {
      if (maxPerBlock !== null) return blockId;
      if (blockTypeOf(blockId) !== 'paragraph') return blockId;
      const tokens = tokensOf(blockId);
      if (!tokens || tokens.length === 0) return blockId;
      // Number of tokens before this range ends; each chunk gets the
      // paragraph cap independently. Using the end keeps a phrase that
      // crosses a chunk boundary in one chunk instead of splitting the term.
      let lo = 0;
      let hi = tokens.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((tokens[mid] as { start: number }).start < rangeEnd) lo = mid + 1;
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

/**
 * A direct-object seed and the subject term it defines are the two answer
 * sides of one definition sentence. When they are separated by a single
 * visible token, that token is the predicate itself (`The preterite tense
 * describes completed actions`), so testing both does not reveal either
 * answer. Ordinary candidates keep the default gap; this relaxation applies
 * only to object seeds in the late selection pass.
 */
export const OBJECT_SEED_MIN_TOKEN_GAP = 1;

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

import type { ParsedDocument, ParsedTextNode } from './internal.js';
import type { Candidate, CandidateKind, DifficultyLevel, GenerationOptions } from './types.js';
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

const PROSE_BLOCK_TYPES = new Set<string>(['paragraph', 'list-item', 'blockquote']);

export type DuplicateBlockIndex = {
  /** Whitespace-normalized source text of one block, or null when unknown. */
  textOf: (blockId: string) => string | null;
  /** Texts that occur in exactly two prose blocks. */
  repeated: ReadonlySet<string>;
};

/**
 * One pasted pair of identical prose blocks is duplicate content, not two
 * facts. Automatic selection may repeat an answer across the pair so both
 * copies are hidden; the normal one-answer rule still applies everywhere else.
 * Larger runs are boilerplate, not a duplicated paragraph: allowing repeats
 * there would select the same filler hundreds of times.
 */
export function duplicateProseBlockIndex(
  parsed: ParsedDocument,
  source: string,
): DuplicateBlockIndex {
  const cache = new Map<string, string | null>();
  const blockById = new Map(parsed.blocks.map((block) => [block.blockId, block]));
  const textOf = (blockId: string): string | null => {
    const cached = cache.get(blockId);
    if (cached !== undefined) return cached;
    const block = blockById.get(blockId);
    const text =
      block === undefined
        ? null
        : source.slice(block.range.start, block.range.end).replace(/\s+/gu, ' ').trim();
    cache.set(blockId, text);
    return text;
  };
  const counts = new Map<string, number>();
  for (const block of parsed.blocks) {
    if (!PROSE_BLOCK_TYPES.has(block.type)) continue;
    const text = textOf(block.blockId);
    if (!text) continue;
    const count = (counts.get(text) ?? 0) + 1;
    counts.set(text, count);
  }
  return {
    textOf,
    repeated: new Set([...counts].filter(([, count]) => count === 2).map(([text]) => text)),
  };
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

const BLOCK_TOKEN_RE = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’ʼ-][\p{L}\p{M}\p{N}]+)*/gu;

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
 * Whether a candidate kind may be blanked automatically at a named level
 * (ENG-7). Levels add kinds in order: Gentle takes single key terms (words
 * and one-token chemistry formulas), plus complete card-subject seed phrases
 * in final selection because those are the note's own top key terms. Focused
 * adds ordinary multiword terms, Demanding adds numbers and quantities, and
 * Expert adds math expressions. Manual includes bypass this gate; they are
 * explicit learner intent.
 */
export function kindAllowedAtLevel(level: DifficultyLevel, kind: CandidateKind): boolean {
  switch (kind) {
    case 'word':
    case 'chemistry':
    case 'explicit':
      return true;
    case 'phrase':
      return level !== 'gentle';
    case 'number':
    case 'unit':
      return level === 'demanding' || level === 'expert';
    case 'math':
      return level === 'expert';
  }
}

/**
 * Share of the safe, distinct terms a difficulty may blank. The word-based
 * target is an aspirational density; on a real guide the unique complete
 * terms are far fewer than that target, so the difficulty ramp is applied to
 * the pool that actually survived proof, answer visibility, caps and spacing.
 * The share is anchored per named level (ENG-7) and interpolates inside a
 * band: Gentle keeps roughly the top third to half of the safe pool, each
 * higher level keeps more, and Expert at slider 100 uses all of it. Anchors
 * are spaced so that on a small guide (six to ten safe terms) the top of one
 * level still differs from the representative settings of the next.
 */
const POOL_SHARE_ANCHORS: ReadonlyArray<readonly [slider: number, share: number]> = [
  [0, 0.35],
  [24, 0.5],
  [25, 0.66],
  [44, 0.66],
  [45, 0.80],
  [74, 0.84],
  [75, 0.92],
  [100, 1],
];

export function difficultyPoolShare(slider: number): number {
  const clamped = Math.min(100, Math.max(0, slider));
  for (let i = 1; i < POOL_SHARE_ANCHORS.length; i += 1) {
    const [hiSlider, hiShare] = POOL_SHARE_ANCHORS[i] as readonly [number, number];
    if (clamped <= hiSlider) {
      const [loSlider, loShare] = POOL_SHARE_ANCHORS[i - 1] as readonly [number, number];
      if (hiSlider === loSlider) return hiShare;
      const t = (clamped - loSlider) / (hiSlider - loSlider);
      return loShare + (hiShare - loShare) * t;
    }
  }
  return 1;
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

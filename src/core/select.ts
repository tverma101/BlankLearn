import type {
  Candidate,
  ClozeWarning,
  GenerationInput,
  SourceRange,
} from './types.js';
import type { CandidateExtraction, ParsedDocument, SelectionResult } from './internal.js';
import { IntervalSet, buildRangeIndex } from './ranges.js';
import { MAX_BLANKS_PER_GENERATION } from './constants.js';
import { resolveDifficulty } from './difficulty.js';
import { isFillOnlySeed } from './candidate-utils.js';
import {
  DEFAULT_MIN_TOKEN_GAP,
  allowsRepeatedAnswers,
  buildBlockTokenIndex,
  createBlockCapPolicy,
  duplicateProseBlockIndex,
  isBareInfinitive,
  kindAllowedAtLevel,
  readCounterOption,
} from './selection-policy.js';

function scoreOf(c: Candidate): number {
  return typeof c.score === 'number' && Number.isFinite(c.score) ? c.score : 0;
}

function normKey(c: Candidate): string {
  return (c.normalizedSurface || c.surface.toLowerCase()).trim().toLowerCase();
}

function readingOrder(a: Candidate, b: Candidate): number {
  return (
    a.range.start - b.range.start ||
    b.range.end - a.range.end ||
    a.range.end - b.range.end ||
    (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0)
  );
}

function qualityOrder(a: Candidate, b: Candidate): number {
  return (
    scoreOf(b) - scoreOf(a) ||
    a.range.start - b.range.start ||
    b.range.end - a.range.end ||
    (a.candidateId < b.candidateId ? -1 : a.candidateId > b.candidateId ? 1 : 0)
  );
}

/**
 * Deterministically select blanks from an extraction.
 *
 * - Candidates must be eligible, meet the resolved minimum
 *   score, lie wholly inside one prose text node (math candidates excepted),
 *   respect phrase-length / math gates, per-block caps, minimum token gap
 *   within a block, never overlap illustrative/example spans, and (when
 *   `allowRepeatAnswers === false`) unique answers.
 * - Ordering is score descending, then reading order (start ascending,
 *   longer span first, candidateId ascending). Quality wins over quota:
 *   the density target is a maximum, never a reason to blank weak terms.
 */
export function selectCandidates(
  extraction: CandidateExtraction,
  parsed: ParsedDocument,
  input: GenerationInput,
): SelectionResult {
  const options = input.options ?? {};
  const resolved = resolveDifficulty(input.difficulty ?? 50, options);
  const warnings: ClozeWarning[] = [];
  const source = parsed.sourceMarkdown;

  const blocksById = new Map(parsed.blocks.map((b) => [b.blockId, b]));
  const protectedSpans = parsed.protectedSpans;
  const textNodes = parsed.textNodes;
  const protectedIndex = buildRangeIndex(protectedSpans.map((span) => span.range));
  const nonMathProtectedIndex = buildRangeIndex(
    protectedSpans
      .filter((span) => span.kind !== 'inline-math' && span.kind !== 'display-math')
      .map((span) => span.range),
  );
  const mathSpanIndex = buildRangeIndex(
    protectedSpans
      .filter((span) => span.kind === 'inline-math' || span.kind === 'display-math')
      .map((span) => span.range),
  );
  const textNodeIndex = buildRangeIndex(textNodes.map((node) => node.range));
  const illustrativeIndex = buildRangeIndex(
    (parsed.illustrativeSpans ?? []).map((span) => span.range),
  );

  const maxPerBlockOption = readCounterOption(options.maxBlanksPerBlock);
  const minGap = readCounterOption(options.minTokenGapWithinBlock) ?? DEFAULT_MIN_TOKEN_GAP;
  // Each blank should test a different term by default. Callers can opt in
  // to repeated surfaces with `allowRepeatAnswers: true`.
  const allowRepeatAnswers = allowsRepeatedAnswers(options);

  // Identical prose blocks are duplicate content, not two facts. A term that
  // repeats only because its paragraph was pasted twice must still be blanked
  // in every copy; otherwise the default repeat rule erases the exercise (and
  // leaving one copy visible would leak the answer).
  const { textOf: proseBlockText, repeated: repeatedBlockTexts } = duplicateProseBlockIndex(
    parsed,
    source,
  );

  let targetSpecified = false;
  let rawTarget: number | null = null;
  let target: number;
  if (typeof options.targetBlankCount === 'number' && Number.isFinite(options.targetBlankCount)) {
    targetSpecified = true;
    rawTarget = options.targetBlankCount;
    target = readCounterOption(rawTarget) ?? 0;
  } else {
    target = Math.round((parsed.wordCount * resolved.blanksPer100Words) / 100);
  }
  const requestedTarget = target;
  target = Math.min(target, MAX_BLANKS_PER_GENERATION);
  if (target < requestedTarget) {
    warnings.push({
      code: 'TARGET_CLAMPED',
      message: `Blank count capped at ${MAX_BLANKS_PER_GENERATION} for a single exercise.`,
    });
  }

  // One token index serves both token-gap checks and paragraph chunking.
  const blockTokens = buildBlockTokenIndex(textNodes);
  const blockCaps = createBlockCapPolicy({
    maxPerBlock: maxPerBlockOption,
    blockTypeOf: (blockId) => blocksById.get(blockId)?.type,
    tokensOf: (blockId) => blockTokens.get(blockId),
  });
  function tokensBetween(blockId: string, fromEnd: number, toStart: number): number {
    const arr = blockTokens.get(blockId);
    if (!arr || toStart <= fromEnd) return 0;
    // First token whose start is at or after fromEnd.
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((arr[mid] as { start: number; end: number }).start < fromEnd) lo = mid + 1;
      else hi = mid;
    }
    let count = 0;
    for (let i = lo; i < arr.length; i += 1) {
      const token = arr[i] as { start: number; end: number };
      if (token.start >= toStart) break;
      if (token.end <= toStart) count += 1;
    }
    return count;
  }

  function overlapsProtected(c: Candidate): boolean {
    if (c.kind === 'math') {
      // A math candidate may coincide with its own math span; overlap with
      // any non-math span or a different math span is unsafe.
      if (nonMathProtectedIndex.overlaps(c.range.start, c.range.end)) return true;
      return mathSpanIndex.overlapsOther(
        c.range.start,
        c.range.end,
        c.range.start,
        c.range.end,
      );
    }
    return protectedIndex.overlaps(c.range.start, c.range.end);
  }

  function withinSingleTextNode(c: Candidate): boolean {
    return textNodeIndex.contains(c.range.start, c.range.end);
  }

  function surfaceOk(c: Candidate): boolean {
    return (
      c.range.start >= 0 &&
      c.range.end <= source.length &&
      c.range.end > c.range.start &&
      source.slice(c.range.start, c.range.end) === c.surface
    );
  }

  function phraseLengthOk(c: Candidate): boolean {
    if (c.kind !== 'phrase') return true;
    const words = c.surface.trim().split(/\s+/).filter(Boolean).length;
    return words >= 2 && words <= resolved.phraseMaxWords;
  }

  function structuralOk(c: Candidate): boolean {
    if (!surfaceOk(c)) return false;
    if (overlapsProtected(c)) return false;
    if (c.kind === 'math') return true;
    return withinSingleTextNode(c);
  }

  // ---- Automatic pool -----------------------------------------------------
  const allCandidates = extraction.candidates ?? [];
  // A single word inside an eligible multiword term is a truncation, not a
  // separate blank ("junctions" inside "Tight junctions").
  const phraseByStart = new Map<string, number>();
  const phraseByEnd = new Map<string, number>();
  for (const candidate of allCandidates) {
    if (!candidate.eligible || candidate.kind !== 'phrase') continue;
    const startKey = `${candidate.blockId}:${candidate.range.start}`;
    phraseByStart.set(
      startKey,
      Math.max(phraseByStart.get(startKey) ?? 0, candidate.range.end),
    );
    const endKey = `${candidate.blockId}:${candidate.range.end}`;
    const previousStart = phraseByEnd.get(endKey);
    phraseByEnd.set(
      endKey,
      previousStart === undefined
        ? candidate.range.start
        : Math.min(previousStart, candidate.range.start),
    );
  }
  const isContainedByPhrase = (candidate: Candidate): boolean => {
    if (candidate.kind !== 'word') return false;
    const startKey = `${candidate.blockId}:${candidate.range.start}`;
    if ((phraseByStart.get(startKey) ?? 0) > candidate.range.end) return true;
    const endKey = `${candidate.blockId}:${candidate.range.end}`;
    const phraseStart = phraseByEnd.get(endKey);
    return phraseStart !== undefined && phraseStart < candidate.range.start;
  };

  const pool = allCandidates.filter((c) => {
    // Fill-only seeds are offered by final selection after normal selection
    // and backfill, so they never displace a normal blank.
    if (isFillOnlySeed(c)) return false;
    if (!c.eligible) return false;
    if (isBareInfinitive(c, source)) return false;
    if (scoreOf(c) < resolved.minCandidateScore) return false;
    if (isContainedByPhrase(c)) return false;
    if (!phraseLengthOk(c)) return false;
    if (c.kind === 'math' && !resolved.includeMathExpressions) return false;
    // ENG-7 kind tiers: numbers/quantities are Demanding+ (math handled
    // above because an explicit option may enable it below Expert).
    if (c.kind !== 'math' && !kindAllowedAtLevel(resolved.level, c.kind)) return false;
    // Defense in depth: even if a caller supplies stale eligibility flags,
    // automatic selection never blanks illustrative content.
    if (illustrativeIndex.overlaps(c.range.start, c.range.end)) return false;
    return structuralOk(c);
  });
  pool.sort(qualityOrder);

  // ---- Greedy acceptance ----------------------------------------------------
  const accepted: Candidate[] = [];
  const usedAnswers = new Set<string>();
  const firstAnswerBlock = new Map<string, { blockId: string; text: string | null }>();
  const acceptedIndex = new IntervalSet();
  const acceptedByBlock = new Map<string, SourceRange[]>();
  const acceptedCountByBlock = new Map<string, number>();

  function insertAcceptedRange(blockId: string, range: { start: number; end: number }): void {
    const list = acceptedByBlock.get(blockId) ?? [];
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((list[mid] as { start: number }).start < range.start) lo = mid + 1;
      else hi = mid;
    }
    list.splice(lo, 0, { start: range.start, end: range.end });
    acceptedByBlock.set(blockId, list);
  }

  function violatesGap(blockId: string, range: { start: number; end: number }): boolean {
    if (minGap <= 0) return false;
    const list = acceptedByBlock.get(blockId);
    if (!list || list.length === 0) return false;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((list[mid] as { start: number }).start < range.start) lo = mid + 1;
      else hi = mid;
    }
    const previous = list[lo - 1];
    const next = list[lo];
    if (previous && tokensBetween(blockId, previous.end, range.start) < minGap) return true;
    if (next && tokensBetween(blockId, range.end, next.start) < minGap) return true;
    return false;
  }

  function tryAccept(c: Candidate): boolean {
    if (acceptedIndex.overlaps(c.range.start, c.range.end)) return false;
    const cap = blockCaps.capFor(c.blockId);
    const capKey = blockCaps.keyFor(c.blockId, c.range.end);
    if ((acceptedCountByBlock.get(capKey) ?? 0) >= cap) return false;
    const answerKey = normKey(c);
    if (!allowRepeatAnswers && usedAnswers.has(answerKey)) {
      const first = firstAnswerBlock.get(answerKey);
      const text = proseBlockText(c.blockId);
      if (
        first === undefined ||
        first.blockId === c.blockId ||
        text === null ||
        text !== first.text ||
        !repeatedBlockTexts.has(text)
      ) {
        return false;
      }
    }
    if (violatesGap(c.blockId, c.range)) return false;
    accepted.push(c);
    acceptedIndex.add(c.range.start, c.range.end);
    insertAcceptedRange(c.blockId, c.range);
    acceptedCountByBlock.set(capKey, (acceptedCountByBlock.get(capKey) ?? 0) + 1);
    usedAnswers.add(answerKey);
    if (!firstAnswerBlock.has(answerKey)) {
      firstAnswerBlock.set(answerKey, { blockId: c.blockId, text: proseBlockText(c.blockId) });
    }
    return true;
  }

  for (const c of pool) {
    if (accepted.length >= target) break;
    tryAccept(c);
  }

  // ---- Warnings -------------------------------------------------------------
  if (targetSpecified && ((rawTarget !== null && rawTarget < 0) || (target > 0 && accepted.length < target))) {
    warnings.push({
      code: 'TARGET_CLAMPED',
      message: `Requested ${Math.max(0, target)} blank(s) but only ${accepted.length} candidate(s) passed quality, spacing, and density constraints.`,
    });
  }
  const eligibleBlocks = new Set(allCandidates.filter((c) => c.eligible).map((c) => c.blockId));
  const acceptedBlocks = new Set(accepted.map((c) => c.blockId));
  const candidateStatsByBlock = new Map<string, { total: number; illustrative: number }>();
  for (const candidate of allCandidates) {
    const key = typeof candidate.blockId === 'string' ? candidate.blockId : '';
    const stats = candidateStatsByBlock.get(key) ?? { total: 0, illustrative: 0 };
    stats.total += 1;
    if ((candidate.ineligibleReasons ?? []).includes('illustrative-example')) {
      stats.illustrative += 1;
    }
    candidateStatsByBlock.set(key, stats);
  }
  for (const block of parsed.blocks) {
    if (
      block.type !== 'paragraph' &&
      block.type !== 'heading' &&
      block.type !== 'list-item' &&
      block.type !== 'blockquote' &&
      block.type !== 'table-cell'
    ) {
      continue;
    }
    const words = blockTokens.get(block.blockId)?.length ?? 0;
    if (words < 5 || eligibleBlocks.has(block.blockId) || acceptedBlocks.has(block.blockId)) {
      continue;
    }
    // Blocks that are examples by design are intentionally skipped; warning
    // that they produced no blanks would be misleading noise.
    const stats = candidateStatsByBlock.get(block.blockId);
    if (stats && stats.total > 0 && stats.total === stats.illustrative) continue;
    warnings.push({
      code: 'NO_CANDIDATES_IN_BLOCK',
      message: 'No eligible cloze candidates were found in this block.',
      range: { start: block.range.start, end: block.range.end },
    });
  }

  const selected = [...accepted].sort(readingOrder);
  return { selected, warnings, target };
}

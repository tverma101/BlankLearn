import type {
  Candidate,
  CandidateSelector,
  ClozeWarning,
  DifficultyResolution,
  GenerationInput,
  GenerationOptions,
  HintLevel,
} from './types.js';
import type { BlockType, CandidateExtraction, ParsedDocument, SelectionResult } from './internal.js';

/**
 * Resolve a 0..100 difficulty slider into deterministic engine parameters:
 *
 * | slider      | blanks/100w | phrase max | math      | hints           | min score |
 * |-------------|-------------|------------|-----------|-----------------|-----------|
 * | 0           | 4           | 1          | off       | first-and-length| 10.0      |
 * | 33          | 10          | 2          | off       | first-and-length|  8.0      |
 * | 50          | 13          | 3          | off       | length          |  7.0      |
 * | 66          | 16          | 3          | on        | length          |  6.0      |
 * | 100         | 22          | 4          | on        | none            |  4.0      |
 *
 * Higher difficulty = more blanks, longer phrases, math included, fewer
 * hints, and a *lower* minimum candidate score (weaker terms are blanked).
 * Explicit options win over the slider: `includeMathExpressions`,
 * a concrete `hintLevel`, and `allowPhrases: false` (forces single words).
 * Non-finite difficulty defaults to 50. This is a transparent heuristic,
 * not a psychometric claim.
 */
export function resolveDifficulty(difficulty: number, options?: GenerationOptions): DifficultyResolution {
  const raw = typeof difficulty === 'number' && Number.isFinite(difficulty) ? difficulty : 50;
  const slider = Math.min(100, Math.max(0, Math.round(raw)));
  const blanksPer100Words = Math.round(4 + slider * 0.18);
  let phraseMaxWords = slider < 25 ? 1 : slider < 50 ? 2 : slider < 75 ? 3 : 4;
  if (options?.allowPhrases === false) phraseMaxWords = 1;
  const includeMathExpressions =
    typeof options?.includeMathExpressions === 'boolean' ? options.includeMathExpressions : slider >= 60;
  let hintLevel: HintLevel;
  if (options?.hintLevel && options.hintLevel !== 'auto') {
    hintLevel = options.hintLevel;
  } else {
    hintLevel = slider <= 33 ? 'first-and-length' : slider <= 66 ? 'length' : 'none';
  }
  const minCandidateScore = Math.round((10 - slider * 0.06) * 10) / 10;
  return { slider, blanksPer100Words, phraseMaxWords, includeMathExpressions, hintLevel, minCandidateScore };
}

const DEFAULT_MAX_BLANKS_PER_BLOCK: Record<string, number> = {
  heading: 1,
  paragraph: 3,
  'list-item': 2,
  blockquote: 2,
  'table-cell': 1,
  'code-block': 0,
  other: 2,
};

function scoreOf(c: Candidate): number {
  return typeof c.score === 'number' && Number.isFinite(c.score) ? c.score : 0;
}

function normKey(c: Candidate): string {
  return (c.normalizedSurface || c.surface.toLowerCase()).trim().toLowerCase();
}

function overlaps(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function selectorMatches(candidate: Candidate, sel: CandidateSelector): boolean {
  if ('candidateId' in sel) return candidate.candidateId === sel.candidateId;
  if ('range' in sel) {
    return candidate.range.start >= sel.range.start && candidate.range.end <= sel.range.end;
  }
  const norm = sel.text.trim().toLowerCase();
  if (candidate.surface !== sel.text && candidate.normalizedSurface !== norm) return false;
  return sel.occurrence === undefined || candidate.occurrence === sel.occurrence;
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
 * - Forced manual overrides (by id/text/range) are accepted first, subject
 *   only to structural safety (no protected-span overlap except a math
 *   candidate's own span, no candidate overlap, exact source surface).
 * - Automatic candidates must be eligible, meet the resolved minimum
 *   score, lie wholly inside one prose text node (math candidates excepted),
 *   respect phrase-length / math gates, per-block caps, minimum token gap
 *   within a block, and (when `allowRepeatAnswers === false`) unique answers.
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

  const maxPerBlockOption =
    typeof options.maxBlanksPerBlock === 'number' && Number.isFinite(options.maxBlanksPerBlock)
      ? Math.max(0, Math.round(options.maxBlanksPerBlock))
      : null;
  const minGap =
    typeof options.minTokenGapWithinBlock === 'number' && Number.isFinite(options.minTokenGapWithinBlock)
      ? Math.max(0, Math.round(options.minTokenGapWithinBlock))
      : 2;
  const allowRepeatAnswers = options.allowRepeatAnswers !== false;

  let targetSpecified = false;
  let rawTarget: number | null = null;
  let target: number;
  if (typeof options.targetBlankCount === 'number' && Number.isFinite(options.targetBlankCount)) {
    targetSpecified = true;
    rawTarget = options.targetBlankCount;
    target = Math.max(0, Math.round(rawTarget));
  } else {
    target = Math.round((parsed.wordCount * resolved.blanksPer100Words) / 100);
  }

  // Word-token ranges per block, for token-gap checks.
  const blockTokens = new Map<string, Array<{ start: number; end: number }>>();
  const gapTokenRe = /[\p{L}\p{N}]+(?:['’ʼ-][\p{L}\p{N}]+)*/gu;
  for (const node of [...textNodes].sort((a, b) => a.range.start - b.range.start)) {
    const arr = blockTokens.get(node.blockId) ?? [];
    for (const m of node.text.matchAll(gapTokenRe)) {
      const start = node.range.start + (m.index ?? 0);
      arr.push({ start, end: start + m[0].length });
    }
    blockTokens.set(node.blockId, arr);
  }
  function tokensBetween(blockId: string, fromEnd: number, toStart: number): number {
    const arr = blockTokens.get(blockId);
    if (!arr || toStart <= fromEnd) return 0;
    let count = 0;
    for (const t of arr) {
      if (t.start >= fromEnd && t.end <= toStart) count += 1;
    }
    return count;
  }

  function overlapsProtected(c: Candidate): boolean {
    return protectedSpans.some((s) => {
      if (c.kind === 'math' && (s.kind === 'inline-math' || s.kind === 'display-math')) {
        // A math candidate may coincide with its own math span; overlap with
        // any *other* span (including a different math span) is unsafe.
        if (s.range.start === c.range.start && s.range.end === c.range.end) return false;
      }
      return overlaps(c.range.start, c.range.end, s.range.start, s.range.end);
    });
  }

  function withinSingleTextNode(c: Candidate): boolean {
    return textNodes.some(
      (n) => c.range.start >= n.range.start && c.range.end <= n.range.end,
    );
  }

  function withinMathSpan(c: Candidate): boolean {
    return protectedSpans.some(
      (s) =>
        (s.kind === 'inline-math' || s.kind === 'display-math') &&
        c.range.start >= s.range.start &&
        c.range.end <= s.range.end,
    );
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

  function structuralOk(c: Candidate, forced: boolean): boolean {
    if (!surfaceOk(c)) return false;
    if (overlapsProtected(c)) return false;
    if (c.kind === 'math') return true;
    if (withinSingleTextNode(c)) return true;
    return forced && withinMathSpan(c);
  }

  // ---- Manual overrides ---------------------------------------------------
  const allCandidates = extraction.candidates ?? [];
  const excludedIds = new Set<string>();
  let overrideApplied = false;
  if (input.overrides?.exclude?.length) {
    for (const sel of input.overrides.exclude) {
      for (const c of allCandidates) {
        if (selectorMatches(c, sel)) excludedIds.add(c.candidateId);
      }
    }
    if (excludedIds.size > 0) overrideApplied = true;
  }

  const forced: Candidate[] = [];
  const forcedIds = new Set<string>();
  function addForced(c: Candidate): void {
    if (forcedIds.has(c.candidateId) || excludedIds.has(c.candidateId)) return;
    if (!structuralOk(c, true)) return;
    forced.push(c);
    forcedIds.add(c.candidateId);
  }

  if (input.overrides?.include?.length) {
    for (const sel of input.overrides.include) {
      const matches = allCandidates.filter((c) => selectorMatches(c, sel)).sort(readingOrder);
      if (matches.length > 0) {
        const chosen = 'text' in sel && sel.occurrence === undefined ? matches.slice(0, 1) : matches;
        for (const c of chosen) addForced(c);
        if (chosen.some((c) => forcedIds.has(c.candidateId))) overrideApplied = true;
        continue;
      }
      // No extracted candidate matched: synthesize an explicit candidate if safe.
      let range: { start: number; end: number } | null = null;
      let occurrence = 0;
      if ('range' in sel) {
        range = sel.range;
      } else if ('text' in sel && sel.text !== '') {
        occurrence = sel.occurrence ?? 0;
        const hits: Array<{ start: number; end: number }> = [];
        for (const node of textNodes) {
          let from = 0;
          for (;;) {
            const idx = node.text.indexOf(sel.text, from);
            if (idx < 0) break;
            hits.push({ start: node.range.start + idx, end: node.range.start + idx + sel.text.length });
            from = idx + Math.max(1, sel.text.length);
          }
        }
        hits.sort((a, b) => a.start - b.start);
        range = hits[occurrence] ?? null;
      }
      if (!range || range.end <= range.start || range.start < 0 || range.end > source.length) continue;
      const surface = source.slice(range.start, range.end);
      const node = textNodes.find((n) => range !== null && range.start >= n.range.start && range.end <= n.range.end);
      const span = protectedSpans.find(
        (s) =>
          (s.kind === 'inline-math' || s.kind === 'display-math') &&
          range !== null &&
          range.start >= s.range.start &&
          range.end <= s.range.end,
      );
      const blockId =
        node?.blockId ??
        span?.blockId ??
        parsed.blocks.find((b) => range !== null && range.start >= b.range.start && range.start < b.range.end)?.blockId ??
        parsed.blocks[0]?.blockId ??
        '';
      const explicit: Candidate = {
        candidateId: `explicit-${range.start}-${range.end}`,
        surface,
        normalizedSurface: surface.trim().toLowerCase(),
        kind: 'explicit',
        range: { start: range.start, end: range.end },
        blockId,
        score: 1000,
        reasons: ['manual-override'],
        eligible: true,
        ineligibleReasons: [],
        occurrence,
      };
      const before = forced.length;
      addForced(explicit);
      if (forced.length > before) overrideApplied = true;
    }
  }
  if (overrideApplied) {
    warnings.push({ code: 'MANUAL_OVERRIDE_APPLIED', message: 'Manual overrides were applied during selection.' });
  }

  // ---- Automatic pool -----------------------------------------------------
  const pool = allCandidates.filter((c) => {
    if (excludedIds.has(c.candidateId) || forcedIds.has(c.candidateId)) return false;
    if (!c.eligible) return false;
    if (scoreOf(c) < resolved.minCandidateScore) return false;
    if (!phraseLengthOk(c)) return false;
    if (c.kind === 'math' && !resolved.includeMathExpressions) return false;
    return structuralOk(c, false);
  });
  pool.sort(qualityOrder);
  forced.sort(qualityOrder);

  // ---- Greedy acceptance ----------------------------------------------------
  const accepted: Candidate[] = [];
  const usedAnswers = new Set<string>();

  function tryAccept(c: Candidate, isForced: boolean): boolean {
    if (accepted.some((a) => overlaps(a.range.start, a.range.end, c.range.start, c.range.end))) return false;
    const block: BlockType | undefined = blocksById.get(c.blockId)?.type;
    if (!isForced) {
      const cap = maxPerBlockOption ?? DEFAULT_MAX_BLANKS_PER_BLOCK[block ?? 'other'] ?? 2;
      const inBlock = accepted.filter((a) => a.blockId === c.blockId).length;
      if (inBlock >= cap) return false;
      if (!allowRepeatAnswers && usedAnswers.has(normKey(c))) return false;
      if (minGap > 0) {
        for (const a of accepted) {
          if (a.blockId !== c.blockId) continue;
          const gap =
            c.range.start >= a.range.end
              ? tokensBetween(c.blockId, a.range.end, c.range.start)
              : tokensBetween(c.blockId, c.range.end, a.range.start);
          if (gap < minGap) return false;
        }
      }
    }
    accepted.push(c);
    usedAnswers.add(normKey(c));
    return true;
  }

  for (const c of forced) tryAccept(c, true);
  for (const c of pool) {
    if (accepted.length >= target) break;
    tryAccept(c, false);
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
    if (words >= 5 && !eligibleBlocks.has(block.blockId) && !acceptedBlocks.has(block.blockId)) {
      warnings.push({
        code: 'NO_CANDIDATES_IN_BLOCK',
        message: 'No eligible cloze candidates were found in this block.',
        range: { start: block.range.start, end: block.range.end },
      });
    }
  }

  const selected = [...accepted].sort(readingOrder);
  return { selected, warnings };
}

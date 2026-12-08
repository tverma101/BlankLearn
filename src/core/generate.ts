import { ALGORITHM_VERSION, MAX_SOURCE_BYTES } from './constants.js';
import { STOPWORDS, extractCandidates, tokenizeNode } from './candidates.js';
import { candidateIdOf, isRecord, stableCandidateId } from './candidate-utils.js';
import { computeExerciseId } from './hash.js';
import { resolveDifficulty } from './difficulty.js';
import { extractFactTermRanges } from './facts.js';
import { parseMarkdownDocument } from './markdown.js';
import { normalizeAnswer } from './normalize.js';
import { buildRangeIndex } from './ranges.js';
import {
  isBareFunctionWordSurface,
  isClausePredicateAt,
  isProvenNounPhrase,
  isProvenNounWord,
  type TermToken,
} from './term-proof.js';
import { selectCandidates } from './select.js';
import { resolveOverrides } from './overrides.js';
import { validateOverrides, overrideRefusal } from './override-validation.js';
import { buildFinalSelection } from './final-selection.js';
import {
  canonicalOptions,
  normalizeGenerationRequest,
  sanitizeParsed,
  sourceByteLength,
  roughWordCount,
} from './request.js';
import { buildInternalBlanks, replaceAnswerRanges } from './output.js';
import {
  finalizeWarnings,
  pushAdjacencyWarnings,
  pushSanitizedWarnings,
} from './warnings.js';
import type { ParsedDocument } from './internal.js';
import type {
  Candidate,
  ClozeWarning,
  EngineResult,
  GenerateResponse,
  GenerationInput,
  InternalBlank,
} from './types.js';

/**
 * Orchestrate deterministic cloze generation:
 * parse -> extract -> resolve manual overrides -> select -> enforce
 * target/constraints -> replace answer ranges with `⟦BL000001⟧` placeholders.
 *
 * Determinism: identical canonical input (same source, clamped
 * difficulty, options, normalization, overrides, algorithm version)
 * always yields identical blanks and `exerciseId`, regardless of object
 * key order or `undefined` vs absent optional fields. No wall clock,
 * randomness, or locale-dependent ordering is used.
 *
 * Manual overrides: selectors may use `candidateId`, `text` (+ optional
 * 0-based `occurrence` among matching occurrences in document order;
 * an include without `occurrence` forces the first match, an exclude
 * without `occurrence` removes every match), or a source `range`. A
 * range include with no exact candidate match creates an explicit
 * candidate when the range lies inside a single prose text node and
 * avoids every protected span. Includes win over auto-selection,
 * overlap, target caps, per-block caps, and repeat suppression (but
 * never over protected spans or excludes). Automatic blanking leaves
 * illustrative example/sample spans and section headings intact; a manual
 * include is the explicit opt-in for targeting one. Warning messages never
 * embed candidate/answer text, so the public response cannot leak answers.
 *
 * Failure handling: parser/extractor/selector failures degrade to a
 * valid exercise with fewer or no blanks plus an
 * `UNSUPPORTED_MARKDOWN_SKIPPED` warning, instead of throwing. Unsafe or
 * unresolvable manual overrides are the exception: the public engine throws
 * `OverrideRefusalError` carrying the documented problem code, so include
 * safety has exactly one owner (this module) and cannot be bypassed by
 * calling the engine directly.
 */
export type GenerateInternalsOptions = {
  /**
   * Validate include/exclude selectors with the core override contract before
   * resolving them. Public engine entry points enable this; the internal
   * function defaults to off for the synthetic generation tests that bypass
   * Markdown extraction.
   */
  validateOverrides?: boolean;
  /** Include fact-card terms as high-value candidates. Internal on/off hook
   * for tests and same-host cost measurements; public generation enables it. */
  factCandidates?: boolean;
};

/**
 * Fact-card terms are the notes' own answer side: the subject the card mode
 * already asks about. Seeding them into cloze selection lets both modes share
 * one definition of what is worth testing, and covers compound or hyphenated
 * terms the noun-phrase prover deliberately rejects. The ranges come from the
 * parsed document the generator already holds, so this adds no second parse.
 */
function buildFactCandidates(parsed: ParsedDocument, phraseMaxWords: number): Candidate[] {
  const source = parsed.sourceMarkdown;
  const protectedIndex = buildRangeIndex(parsed.protectedSpans.map((span) => span.range));
  const illustrativeIndex = buildRangeIndex(parsed.illustrativeSpans.map((span) => span.range));
  const skippedBlocks = new Set(
    parsed.blocks
      .filter((block) => block.type === 'heading' || block.isTableHeader === true)
      .map((block) => block.blockId),
  );
  const tokensByNode = new Map<ParsedDocument['textNodes'][number], TermToken[]>();
  const tokensFor = (node: ParsedDocument['textNodes'][number]): TermToken[] => {
    let tokens = tokensByNode.get(node);
    if (tokens === undefined) {
      tokens = tokenizeNode(node);
      tokensByNode.set(node, tokens);
    }
    return tokens;
  };
  const isCompleteSubject = (
    node: ParsedDocument['textNodes'][number],
    range: { start: number; end: number },
  ): boolean => {
    const tokens = tokensFor(node);
    const from = tokens.findIndex((token) => token.start === range.start);
    const to = tokens.findIndex((token) => token.end === range.end);
    if (from < 0 || to < from || to >= tokens.length) return false;
    // A card term that contains its own predicate is a clause, not a term.
    for (let index = from + 1; index <= to; index += 1) {
      if (isClausePredicateAt(tokens, index)) return false;
    }
    const next = tokens[to + 1];
    // A subject card is complete only when its predicate follows it. A card
    // term before another content word is a truncated or clause-shaped
    // window (`Mitochondrial outer membrane` before `pores`), not a term.
    if (next !== undefined) {
      if (isClausePredicateAt(tokens, to + 1)) {
        // A plural-looking word followed by another predicate is the head of
        // the next subject (`… membrane pores regulate …`), so this term is a
        // truncated prefix rather than the sentence subject.
        if (isClausePredicateAt(tokens, to + 2)) return false;
        return true;
      }
      if (next.cls === 'word' && !STOPWORDS.has(next.normalized)) return false;
    }
    // A bold key term inside a sentence may be an object instead, so accept
    // the ordinary noun-phrase proof at a phrase boundary.
    return (
      isProvenNounPhrase(source, node, tokens, from, to) ||
      (from === to && isProvenNounWord(source, node, tokens, from))
    );
  };
  const out: Candidate[] = [];
  for (const range of extractFactTermRanges(parsed)) {
    if (range.start < 0 || range.end > source.length || range.end <= range.start) continue;
    const surface = source.slice(range.start, range.end);
    if (surface.trim() !== surface || isBareFunctionWordSurface(surface)) continue;
    // The difficulty's phrase cap is a product setting, not a fallback. The
    // final-selection refill does not re-check it, so enforce it here too.
    if (phraseMaxWords < 2 && surface.includes(' ')) continue;
    const node = parsed.textNodes.find(
      (candidate) =>
        candidate.range.start <= range.start && range.end <= candidate.range.end,
    );
    if (!node || skippedBlocks.has(node.blockId)) continue;
    if (protectedIndex.overlaps(range.start, range.end)) continue;
    if (illustrativeIndex.overlaps(range.start, range.end)) continue;
    if (!isCompleteSubject(node, range)) continue;
    const normalizedSurface = normalizeAnswer(surface);
    if (!normalizedSurface) continue;
    out.push({
      candidateId: `fact-${range.start}-${range.end}`,
      surface,
      normalizedSurface,
      kind: /\s/u.test(surface) ? 'phrase' : 'word',
      range,
      blockId: node.blockId,
      score: 12,
      reasons: ['fact-term'],
      eligible: true,
      ineligibleReasons: [],
      occurrence: 0,
    });
  }
  return out;
}

export function generateClozeInternal(
  input: GenerationInput,
  internals: GenerateInternalsOptions = {},
): EngineResult {
  const warnings: ClozeWarning[] = [];
  const request = normalizeGenerationRequest(input, warnings);
  const { source, explicitTarget, generationInput } = request;
  const { options, normalization, overrides } = generationInput;

  const difficulty = resolveDifficulty(request.difficultyValue, options);
  const exerciseId = computeExerciseId({
    algorithmVersion: ALGORITHM_VERSION,
    sourceMarkdown: source,
    difficulty: request.difficultyValue,
    options: canonicalOptions(options),
    normalization: normalization ?? null,
    overrides: overrides ?? null,
  });

  // Oversize guard: the server rejects >100 KiB before reaching the engine,
  // but direct core callers must not be able to trigger minutes of parsing.
  // Fail closed with the source intact and no blanks.
  if (sourceByteLength(source) > MAX_SOURCE_BYTES) {
    warnings.push({
      code: 'SOURCE_TOO_LARGE',
      message: `Source exceeds the ${Math.floor(MAX_SOURCE_BYTES / 1024)} KiB engine limit; returning the source without blanks.`,
    });
    return {
      exerciseId,
      algorithmVersion: ALGORITHM_VERSION,
      difficulty,
      clozeMarkdown: source,
      blanks: [],
      warnings: finalizeWarnings(warnings),
      stats: {
        wordCount: 0,
        candidateCount: 0,
        selectedCount: 0,
        protectedSpanCount: 0,
      },
    };
  }

  // ---- Parse ---------------------------------------------------------
  let parsed: ParsedDocument | null = null;
  try {
    parsed = sanitizeParsed(parseMarkdownDocument(source), source);
  } catch {
    warnings.push({
      code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
      message: 'Markdown parsing failed; returning the source without blanks.',
    });
  }

  if (!parsed) {
    return {
      exerciseId,
      algorithmVersion: ALGORITHM_VERSION,
      difficulty,
      clozeMarkdown: source,
      blanks: [],
      warnings: finalizeWarnings(warnings),
      stats: {
        wordCount: roughWordCount(source),
        candidateCount: 0,
        selectedCount: 0,
        protectedSpanCount: 0,
      },
    };
  }
  pushSanitizedWarnings(warnings, parsed.warnings);

  // ---- Extract --------------------------------------------------------
  let extractionCandidates: Candidate[] = [];
  try {
    const extraction = extractCandidates(parsed, generationInput);
    extractionCandidates = extraction.candidates.filter(isRecord) as Candidate[];
    pushSanitizedWarnings(warnings, extraction.warnings);
  } catch {
    warnings.push({
      code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
      message: 'Candidate extraction failed; continuing with manual overrides only.',
    });
  }

  // Remap extractor candidate ids to stable content hashes at this
  // boundary (matching analyzeCandidates). Original ids are kept as
  // aliases so override selectors using either form resolve.
  const originalToRemappedIds = new Map<string, string>();
  extractionCandidates = extractionCandidates.map((candidate) => {
    const remapped = stableCandidateId(candidate);
    if (typeof candidate.candidateId === 'string' && candidate.candidateId.length > 0) {
      originalToRemappedIds.set(candidate.candidateId, remapped);
    }
    return { ...candidate, candidateId: remapped };
  });

  // ---- Validate manual overrides -------------------------------------
  // The engine is the single owner of include safety: a fragment, a shadowed
  // phrase head, a function-word-only phrase, a tail/interior slice of a
  // longer nominal run, or a non-token-aligned range refuses the request here
  // with a documented problem code. The HTTP layer only maps that code.
  let effectiveOverrides = overrides;
  if (internals.validateOverrides) {
    const validation = validateOverrides({
      source,
      parsed,
      candidates: extractionCandidates,
      protectedSpans: parsed.protectedSpans,
      overrides,
      normalization,
      candidateIdAliases: originalToRemappedIds,
    });
    const refusal = validation.refusals[0];
    if (refusal) {
      throw overrideRefusal(refusal);
    }
    effectiveOverrides = validation.overrides;
  }

  // ---- Resolve manual overrides --------------------------------------
  const resolved = resolveOverrides({
    source,
    parsed,
    candidates: extractionCandidates,
    overrides: effectiveOverrides,
    normalization,
    warnings,
    candidateIdAliases: originalToRemappedIds,
  });

  // ---- Select ----------------------------------------------------------
  // Overrides are already resolved above; stripping them here keeps one
  // owner for selector intent and avoids applying the same include twice.
  // Fact seeds join only after override resolution, so a manual include keeps
  // the extractor's exact candidate behaviour.
  const factCandidates =
    internals.factCandidates === false
      ? []
      : buildFactCandidates(parsed, difficulty.phraseMaxWords);
  const extractionForSelect = [
    ...extractionCandidates.filter(
      (candidate) => !resolved.excludedIds.has(candidateIdOf(candidate, source)),
    ),
    ...factCandidates,
  ];
  let selectedCandidates: Candidate[] = [];
  let selectWarnedTargetClamped = false;
  let selectionTarget = explicitTarget ?? 0;
  try {
    const selection = selectCandidates(
      { candidates: extractionForSelect, warnings: [] },
      parsed,
      { ...generationInput, overrides: undefined },
    );
    selectedCandidates = selection.selected.filter(isRecord) as Candidate[];
    selectionTarget = selection.target;
    selectWarnedTargetClamped = selection.warnings.some(
      (warning) => warning.code === 'TARGET_CLAMPED',
    );
    pushSanitizedWarnings(warnings, selection.warnings);
  } catch {
    warnings.push({
      code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
      message: 'Candidate selection failed; falling back to eligible candidates.',
    });
    selectedCandidates = extractionCandidates.filter((c) => c.eligible === true);
  }

  // ---- Enforce constraints and build the final blank set -------------
  const finalSelection = buildFinalSelection({
    source,
    parsed,
    selectedCandidates,
    forced: resolved.forced,
    forcedRangeKeys: resolved.forcedRangeKeys,
    excludedIds: resolved.excludedIds,
    excludedRanges: resolved.excludedRanges,
    explicitTarget,
    target: selectionTarget,
    difficulty: request.difficultyValue,
    backfillCandidates: extractionForSelect.filter((candidate) =>
      !candidate.reasons.includes('fact-term'),
    ),
    lateCandidates: extractionForSelect.filter((candidate) =>
      candidate.reasons.includes('fact-term'),
    ),
    backfillMinScore: difficulty.minCandidateScore - 1.25,
    options,
    normalization,
    warnings,
  });

  if (
    explicitTarget !== null &&
    explicitTarget > finalSelection.length &&
    !selectWarnedTargetClamped
  ) {
    warnings.push({
      code: 'TARGET_CLAMPED',
      message: `Target blank count clamped to ${finalSelection.length} available candidates.`,
    });
  }
  if (finalSelection.length === 0 && explicitTarget !== 0) {
    warnings.push({
      code: 'NO_USABLE_BLANKS',
      message:
        'No usable blank could be produced from this source; candidates were absent, excluded, or their answers remain visible in preserved text.',
    });
  }

  pushAdjacencyWarnings(warnings, source, finalSelection, options);

  const hintLevel = difficulty.hintLevel;
  const blanks: InternalBlank[] = buildInternalBlanks({
    source,
    finalSelection,
    forcedRangeKeys: resolved.forcedRangeKeys,
    forcedAliases: resolved.forcedAliases,
    normalization,
    hintLevel,
  });
  const clozeMarkdown = replaceAnswerRanges(source, blanks);

  return {
    exerciseId,
    algorithmVersion: ALGORITHM_VERSION,
    difficulty,
    clozeMarkdown,
    blanks,
    warnings: finalizeWarnings(warnings),
    stats: {
      wordCount: parsed.wordCount,
      candidateCount: extractionCandidates.length,
      selectedCount: blanks.length,
      protectedSpanCount: parsed.protectedSpans.length,
    },
  };
}

/**
 * Public generation response. Strips all answer data: blanks carry only
 * metadata (id, candidate id, block, range, display length, hint), and
 * warning messages never contain answer text.
 */
export function generateCloze(input: GenerationInput): GenerateResponse {
  const internal = generateClozeInternal(input, { validateOverrides: true });
  return {
    exerciseId: internal.exerciseId,
    algorithmVersion: internal.algorithmVersion,
    difficulty: { ...internal.difficulty },
    clozeMarkdown: internal.clozeMarkdown,
    blanks: internal.blanks.map(toPublicBlank),
    warnings: internal.warnings.map((warning) => ({
      code: warning.code,
      message: warning.message,
      ...(warning.range ? { range: { ...warning.range } } : {}),
    })),
    stats: { ...internal.stats },
  };
}

function toPublicBlank(blank: InternalBlank): GenerateResponse['blanks'][number] {
  return {
    blankId: blank.blankId,
    candidateId: blank.candidateId,
    blockId: blank.blockId,
    range: { ...blank.range },
    displayLength: blank.displayLength,
    hint: { ...blank.hint },
  };
}

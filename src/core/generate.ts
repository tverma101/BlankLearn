import { ALGORITHM_VERSION, MAX_SOURCE_BYTES } from './constants.js';
import { extractCandidates } from './candidates.js';
import {
  candidateIdOf,
  isFillOnlySeed,
  isRecord,
  stableCandidateId,
} from './candidate-utils.js';
import { computeExerciseId } from './hash.js';
import { resolveDifficulty } from './difficulty.js';
import { extractFactTermRanges } from './facts.js';
import { buildFactSeeds } from './fact-seeds.js';
import { buildObjectSeeds } from './object-seeds.js';
import { buildNarrativeRangeIndex } from './narrative.js';
import { rangeKeyOf } from './ranges.js';
import { parseMarkdownDocument } from './markdown.js';
import { selectCandidates } from './select.js';
import { resolveOverrides } from './overrides.js';
import { validateOverrides, overrideRefusal } from './override-validation.js';
import { buildFinalSelection } from './final-selection.js';
import { isBareInfinitive } from './selection-policy.js';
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
      failFast: true,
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
  const seeds =
    internals.factCandidates === false
      ? {
          factCandidates: [] as Candidate[],
          objectCandidates: [] as Candidate[],
          shadowedRangeKeys: new Set<string>(),
        }
      : (() => {
          const termRanges = extractFactTermRanges(parsed);
          const factSeeds = buildFactSeeds(
            parsed,
            // Gentle keeps extractor phrases single-word, but a multiword card
            // subject is still one of the note's top key terms. Seed those
            // complete card terms; final selection admits only that seed kind
            // at Gentle. An explicit no-phrases caller still means single words.
            options?.allowPhrases === false ? 1 : 4,
            extractionCandidates,
            termRanges,
          );
          // Object promotion is a companion to the card owner: with no
          // valid card seeds there is no study-term evidence to extend, and
          // scanning a non-study document for object positions is pure cost.
          const objectSeeds =
            difficulty.phraseMaxWords < 2 || factSeeds.length === 0
              ? { candidates: [] as Candidate[], shadowedRangeKeys: new Set<string>() }
              : buildObjectSeeds(
                  parsed,
                  difficulty.phraseMaxWords,
                  extractionCandidates,
                  termRanges,
                );
          return {
            factCandidates: factSeeds,
            objectCandidates: objectSeeds.candidates,
            shadowedRangeKeys: objectSeeds.shadowedRangeKeys,
          };
        })();
  // Narrative sentences are not cloze content. Final selection owns the
  // filter because it runs after the difficulty ramp: removing a narrative
  // blank from the settled set and refilling that slot preserves the ramp's
  // real blanks instead of shrinking the whole quiz with the filler.
  const narrativeIndex = buildNarrativeRangeIndex(parsed);
  const extractionForSelect = [
    ...extractionCandidates.filter(
      (candidate) =>
        !resolved.excludedIds.has(candidateIdOf(candidate, source)) &&
        !seeds.shadowedRangeKeys.has(rangeKeyOf(candidate.range)) &&
        !isBareInfinitive(candidate, source),
    ),
    ...seeds.factCandidates,
    ...seeds.objectCandidates,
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
    difficultyLevel: difficulty.level,
    includeMathExpressions: difficulty.includeMathExpressions,
    backfillCandidates: extractionForSelect.filter((candidate) => !isFillOnlySeed(candidate)),
    lateCandidates: seeds.factCandidates,
    objectCandidates: seeds.objectCandidates,
    backfillMinScore: difficulty.minCandidateScore - 1.25,
    options,
    normalization,
    warnings,
    narrativeIndex,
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

import { ALGORITHM_VERSION } from './constants.js';
import { extractCandidates } from './candidates.js';
import { candidateIdFor, computeExerciseId } from './hash.js';
import { parseMarkdownDocument } from './markdown.js';
import { normalizeAnswer } from './normalize.js';
import { resolveDifficulty, selectCandidates } from './select.js';
import type { ParsedDocument } from './internal.js';
import type {
  BlankHint,
  BlankMetadata,
  Candidate,
  CandidateSelector,
  ClozeWarning,
  DifficultyResolution,
  EngineResult,
  GenerateResponse,
  GenerationInput,
  GenerationOptions,
  HintLevel,
  InternalBlank,
  NormalizationProfile,
  ProtectedSpan,
  SourceRange,
} from './types.js';

/** Placeholder token for the 1-based blank number, e.g. `⟦BL000001⟧`. */
export function placeholderFor(index: number): string {
  const n = Number.isFinite(index) && index >= 1 ? Math.floor(index) : 1;
  return `⟦BL${String(n).padStart(6, '0')}⟧`;
}

/** Alias for {@link placeholderFor}. */
export function formatPlaceholder(index: number): string {
  return placeholderFor(index);
}

const MAX_OVERRIDES_PER_LIST = 1000;
const MAX_WARNINGS = 500;
/** Priority score for synthetic explicit candidates built from a range override. */
const EXPLICIT_SCORE = 1_000_000_000;

type PreparedCandidate = {
  candidate: Candidate;
  range: SourceRange;
  blockId: string;
  candidateId: string;
  /** Key for repeat-answer detection: normalized surface, lowercased. */
  normalizedKey: string;
};

/**
 * Orchestrate deterministic cloze generation:
 * parse -> extract -> resolve manual overrides -> select -> enforce
 * target/constraints -> replace answer ranges right-to-left with
 * `⟦BL000001⟧`-style placeholders.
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
 * never over protected spans or excludes). Warning messages never embed
 * candidate/answer text, so the public response cannot leak answers.
 *
 * Failure handling: parser/extractor/selector failures degrade to a
 * valid exercise with fewer or no blanks plus an
 * `UNSUPPORTED_MARKDOWN_SKIPPED` warning, instead of throwing.
 */
export function generateClozeInternal(input: GenerationInput): EngineResult {
  const warnings: ClozeWarning[] = [];
  const source = safeSourceMarkdown(input);
  const rawInput = isRecord(input) ? (input as unknown as Record<string, unknown>) : {};
  const options = isRecord(rawInput['options'])
    ? (rawInput['options'] as GenerationOptions)
    : undefined;
  const normalization = isRecord(rawInput['normalization'])
    ? (rawInput['normalization'] as NormalizationProfile)
    : undefined;
  const overrides = isRecord(rawInput['overrides'])
    ? (rawInput['overrides'] as GenerationInput['overrides'])
    : undefined;

  const difficultyValue = clampDifficultyValue(rawInput['difficulty'], warnings);
  const explicitTarget = normalizeTargetBlankCount(options?.targetBlankCount, warnings);
  const exerciseId = computeExerciseIdSafely({
    algorithmVersion: ALGORITHM_VERSION,
    sourceMarkdown: source,
    locale: typeof rawInput['locale'] === 'string' ? rawInput['locale'] : null,
    difficulty: difficultyValue,
    options: canonicalOptions(options),
    normalization: normalization ?? null,
    overrides: overrides ?? null,
  });

  const generationInput: GenerationInput = {
    sourceMarkdown: source,
    difficulty: difficultyValue,
    ...(typeof rawInput['locale'] === 'string' ? { locale: rawInput['locale'] } : {}),
    ...(options ? { options } : {}),
    ...(normalization ? { normalization } : {}),
    ...(overrides ? { overrides } : {}),
  };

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

  const difficulty = resolveDifficultySafely(difficultyValue, options, warnings);

  if (!parsed) {
    return {
      exerciseId,
      algorithmVersion: ALGORITHM_VERSION,
      difficulty,
      clozeMarkdown: source,
      blanks: [],
      warnings: finalWarnings(warnings),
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
    if (Array.isArray(extraction?.candidates)) {
      extractionCandidates = extraction.candidates.filter(isRecord) as Candidate[];
    }
    pushSanitizedWarnings(warnings, extraction?.warnings);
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

  // ---- Resolve manual overrides --------------------------------------
  const resolved = resolveOverrides({
    source,
    parsed,
    candidates: extractionCandidates,
    overrides,
    normalization,
    warnings,
    candidateIdAliases: originalToRemappedIds,
  });

  // ---- Select ----------------------------------------------------------
  const extractionForSelect = [
    ...extractionCandidates.filter(
      (candidate) => !resolved.excludedIds.has(candidateIdOf(candidate, source))
    ),
    ...resolved.syntheticCandidates,
  ];
  let selectedCandidates: Candidate[] = [];
  let selectWarnedTargetClamped = false;
  const selectNoCandidateRanges = new Set<string>();
  try {
    const selection = selectCandidates(
      { candidates: extractionForSelect, warnings: [] },
      parsed,
      generationInput
    );
    if (Array.isArray(selection)) {
      selectedCandidates = selection.filter(isRecord) as Candidate[];
    } else {
      if (Array.isArray(selection?.selected)) {
        selectedCandidates = selection.selected.filter(isRecord) as Candidate[];
      }
      if (Array.isArray(selection?.warnings)) {
        selectWarnedTargetClamped = selection.warnings.some(
          (warning) => isRecord(warning) && warning['code'] === 'TARGET_CLAMPED'
        );
        for (const warning of selection.warnings) {
          if (
            isRecord(warning) &&
            warning['code'] === 'NO_CANDIDATES_IN_BLOCK' &&
            isRecord(warning['range'])
          ) {
            const range = warning['range'] as { start?: unknown; end?: unknown };
            if (typeof range.start === 'number' && typeof range.end === 'number') {
              selectNoCandidateRanges.add(`${range.start}:${range.end}`);
            }
          }
        }
        // The selector emits one summary MANUAL_OVERRIDE_APPLIED warning;
        // override resolution above already emitted per-override warnings.
        const selectionWarnings = overrides
          ? selection.warnings.filter(
              (warning) => !(isRecord(warning) && warning['code'] === 'MANUAL_OVERRIDE_APPLIED')
            )
          : selection.warnings;
        pushSanitizedWarnings(warnings, selectionWarnings);
      }
    }
  } catch {
    warnings.push({
      code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
      message: 'Candidate selection failed; falling back to eligible candidates.',
    });
    selectedCandidates = extractionCandidates.filter((c) => c?.eligible === true);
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
    options,
    normalization,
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

  pushAdjacencyWarnings(warnings, source, finalSelection, options);
  pushNoCandidateBlockWarnings(warnings, parsed, extractionCandidates, selectNoCandidateRanges);

  const hintLevel = effectiveHintLevel(options?.hintLevel, difficulty);
  const blanks = buildInternalBlanks({
    source,
    finalSelection,
    forcedRangeKeys: resolved.forcedRangeKeys,
    forcedAliases: resolved.forcedAliases,
    normalization,
    hintLevel,
  });
  const clozeMarkdown = replaceRightToLeft(source, blanks);

  return {
    exerciseId,
    algorithmVersion: ALGORITHM_VERSION,
    difficulty,
    clozeMarkdown,
    blanks,
    warnings: finalWarnings(warnings),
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
  const internal = generateClozeInternal(input);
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

function toPublicBlank(blank: InternalBlank): BlankMetadata {
  return {
    blankId: blank.blankId,
    candidateId: blank.candidateId,
    blockId: blank.blockId,
    range: { ...blank.range },
    displayLength: blank.displayLength,
    hint: { ...blank.hint },
  };
}

/* ------------------------------------------------------------------ */
/* Final selection                                                     */
/* ------------------------------------------------------------------ */

function buildFinalSelection(args: {
  source: string;
  parsed: ParsedDocument;
  selectedCandidates: Candidate[];
  forced: Candidate[];
  forcedRangeKeys: Set<string>;
  excludedIds: Set<string>;
  excludedRanges: SourceRange[];
  explicitTarget: number | null;
  options?: GenerationOptions;
  normalization?: NormalizationProfile;
}): PreparedCandidate[] {
  const { source, parsed } = args;
  const maxPerBlock = normalizeIntOption(args.options?.maxBlanksPerBlock, 0);
  const minGap = normalizeIntOption(args.options?.minTokenGapWithinBlock, 0);
  // Matches selectCandidates: repeats are allowed unless explicitly refused.
  const allowRepeats = args.options?.allowRepeatAnswers !== false;

  const isExcluded = (candidate: Candidate): boolean => {
    if (args.excludedIds.has(candidateIdOf(candidate, source))) return true;
    const range = validRange(candidate?.range, source.length);
    return (
      range !== null &&
      args.excludedRanges.some((excluded) => rangesOverlap(range, excluded))
    );
  };

  const prepare = (candidate: Candidate): PreparedCandidate | null => {
    if (!isRecord(candidate) || isExcluded(candidate)) return null;
    const range = validRange(candidate.range, source.length);
    if (!range) return null;
    const answerish = source.slice(range.start, range.end);
    const surface = typeof candidate.surface === 'string' ? candidate.surface : answerish;
    if (answerish.trim().length === 0 && surface.trim().length === 0) return null;
    if (!isFeasibleAgainstProtected(candidate, range, parsed.protectedSpans)) return null;
    const normalized = localNormalizeSurface(answerish || surface, args.normalization);
    return {
      candidate,
      range,
      blockId: typeof candidate.blockId === 'string' && candidate.blockId ? candidate.blockId : 'unknown',
      candidateId: candidateIdOf(candidate, source),
      normalizedKey: normalized.toLowerCase(),
    };
  };

  const final: PreparedCandidate[] = [];
  const blockCounts = new Map<string, number>();
  const usedNormalized = new Set<string>();

  const overlapsFinal = (range: SourceRange): boolean =>
    final.some((entry) => rangesOverlap(range, entry.range));

  const addToFinal = (prepared: PreparedCandidate): void => {
    final.push(prepared);
    blockCounts.set(prepared.blockId, (blockCounts.get(prepared.blockId) ?? 0) + 1);
    usedNormalized.add(prepared.normalizedKey);
  };

  const consideredAuto = (prepared: PreparedCandidate): boolean => {
    if (overlapsFinal(prepared.range)) return false;
    if (maxPerBlock !== null && (blockCounts.get(prepared.blockId) ?? 0) >= maxPerBlock) return false;
    if (!allowRepeats && usedNormalized.has(prepared.normalizedKey)) return false;
    if (minGap !== null && violatesMinGap(source, prepared, final, minGap)) return false;
    if (args.explicitTarget !== null && final.length >= args.explicitTarget) return false;
    addToFinal(prepared);
    return true;
  };

  // Forced includes first, in document order. They are exempt from the
  // target/per-block/repeat/min-gap constraints, but not from overlap
  // with an earlier forced blank, feasibility, or excludes.
  const forcedPrepared = args.forced
    .map(prepare)
    .filter((entry): entry is PreparedCandidate => entry !== null)
    .sort(comparePreparedDocOrder);
  const seenForcedRanges = new Set<string>();
  for (const prepared of forcedPrepared) {
    const key = rangeKey(prepared.range);
    if (seenForcedRanges.has(key) || overlapsFinal(prepared.range)) continue;
    seenForcedRanges.add(key);
    addToFinal(prepared);
  }

  // Auto-selected candidates next, best score first. The selector is
  // authoritative for quality/density/spacing: orchestration only caps
  // at an explicit target and never resurrects candidates it rejected.
  const autoPool = dedupePrepared(
    args.selectedCandidates.map(prepare).filter((e): e is PreparedCandidate => e !== null)
  ).sort(comparePreparedScore);
  for (const prepared of autoPool) consideredAuto(prepared);

  return final;
}

function dedupePrepared(entries: PreparedCandidate[]): PreparedCandidate[] {
  const seenRanges = new Set<string>();
  const seenIds = new Set<string>();
  const result: PreparedCandidate[] = [];
  for (const entry of entries) {
    const rk = rangeKey(entry.range);
    if (seenRanges.has(rk) || seenIds.has(entry.candidateId)) continue;
    seenRanges.add(rk);
    seenIds.add(entry.candidateId);
    result.push(entry);
  }
  return result;
}

function comparePreparedDocOrder(a: PreparedCandidate, b: PreparedCandidate): number {
  return (
    a.range.start - b.range.start ||
    a.range.end - b.range.end ||
    compareStrings(a.candidateId, b.candidateId)
  );
}

function comparePreparedScore(a: PreparedCandidate, b: PreparedCandidate): number {
  const scoreA = typeof a.candidate.score === 'number' && Number.isFinite(a.candidate.score) ? a.candidate.score : 0;
  const scoreB = typeof b.candidate.score === 'number' && Number.isFinite(b.candidate.score) ? b.candidate.score : 0;
  return scoreB - scoreA || comparePreparedDocOrder(a, b);
}

function violatesMinGap(
  source: string,
  prepared: PreparedCandidate,
  final: PreparedCandidate[],
  minGap: number
): boolean {
  for (const entry of final) {
    if (entry.blockId !== prepared.blockId) continue;
    const gap =
      entry.range.end <= prepared.range.start
        ? wordsBetween(source, entry.range, prepared.range)
        : prepared.range.end <= entry.range.start
          ? wordsBetween(source, prepared.range, entry.range)
          : -1;
    if (gap >= 0 && gap < minGap) return true;
  }
  return false;
}

function wordsBetween(source: string, left: SourceRange, right: SourceRange): number {
  const gap = source.slice(left.end, right.start);
  return gap.match(/\S+/g)?.length ?? 0;
}

/* ------------------------------------------------------------------ */
/* Manual overrides                                                    */
/* ------------------------------------------------------------------ */

type ResolvedOverrides = {
  forced: Candidate[];
  syntheticCandidates: Candidate[];
  forcedRangeKeys: Set<string>;
  forcedAliases: Map<string, string[]>;
  excludedIds: Set<string>;
  excludedRanges: SourceRange[];
};

function resolveOverrides(args: {
  source: string;
  parsed: ParsedDocument;
  candidates: Candidate[];
  overrides?: GenerationInput['overrides'];
  normalization?: NormalizationProfile;
  warnings: ClozeWarning[];
  candidateIdAliases?: Map<string, string>;
}): ResolvedOverrides {
  const { source, parsed, candidates, normalization, warnings } = args;
  const excludedIds = new Set<string>();
  const excludedRanges: SourceRange[] = [];
  const forced: Candidate[] = [];
  const syntheticCandidates: Candidate[] = [];
  const forcedRangeKeys = new Set<string>();
  const forcedAliases = new Map<string, string[]>();

  const recordAliases = (candidate: Candidate, selector: CandidateSelector): void => {
    const accepted = (selector as { acceptedAnswers?: unknown }).acceptedAnswers;
    if (!Array.isArray(accepted)) return;
    const aliases = accepted.filter(
      (entry): entry is string => typeof entry === 'string' && entry.length > 0
    );
    if (aliases.length === 0) return;
    for (const key of [candidateIdOf(candidate, source), rangeKeyOfCandidate(candidate, source)]) {
      if (!key) continue;
      const existing = forcedAliases.get(key) ?? [];
      forcedAliases.set(key, [...existing, ...aliases]);
    }
  };

  const addForced = (candidate: Candidate, synthetic: boolean): void => {
    const range = validRange(candidate.range, source.length);
    if (!range) return;
    const key = rangeKey(range);
    if (!forcedRangeKeys.has(key)) {
      forcedRangeKeys.add(key);
      forced.push(candidate);
      if (synthetic) syntheticCandidates.push(candidate);
    }
  };

  // Excludes first so they win every conflict.
  for (const selector of takeSelectors(args.overrides?.exclude)) {
    const rangeSelector = rangeOfSelector(selector, source.length);
    if (rangeSelector) {
      excludedRanges.push(rangeSelector);
      for (const candidate of candidates) {
        const range = validRange(candidate?.range, source.length);
        if (range && rangesOverlap(range, rangeSelector)) {
          excludedIds.add(candidateIdOf(candidate, source));
        }
      }
      warnings.push({
        code: 'MANUAL_OVERRIDE_APPLIED',
        message: 'Manual exclude override applied.',
        range: rangeSelector,
      });
      continue;
    }
    const matches = findSelectorMatches(selector, candidates, normalization, args.candidateIdAliases);
    if (matches.length === 0) {
      warnings.push({
        code: 'MANUAL_OVERRIDE_APPLIED',
        message: 'Manual exclude override did not match any candidate; ignored.',
      });
      continue;
    }
    for (const match of matches) excludedIds.add(candidateIdOf(match, source));
    warnings.push({
      code: 'MANUAL_OVERRIDE_APPLIED',
      message: 'Manual exclude override applied.',
      range: validRange(matches[0]?.range, source.length) ?? undefined,
    });
  }

  for (const selector of takeSelectors(args.overrides?.include)) {
    const rangeSelector = rangeOfSelector(selector, source.length);
    if (rangeSelector) {
      const exact = candidates.find((candidate) => {
        const range = validRange(candidate?.range, source.length);
        return range !== null && range.start === rangeSelector.start && range.end === rangeSelector.end;
      });
      if (exact) {
        addForced(exact, false);
        recordAliases(exact, selector);
        warnings.push({
          code: 'MANUAL_OVERRIDE_APPLIED',
          message: 'Manual include override applied.',
          range: rangeSelector,
        });
        continue;
      }
      const explicit = buildExplicitCandidate(rangeSelector, args);
      if (explicit) {
        addForced(explicit, true);
        recordAliases(explicit, selector);
        warnings.push({
          code: 'MANUAL_OVERRIDE_APPLIED',
          message: 'Manual include override applied.',
          range: rangeSelector,
        });
      } else {
        warnings.push({
          code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
          message: 'Manual include override covered a protected or unsupported span; ignored.',
          range: rangeSelector,
        });
      }
      continue;
    }
    const matches = findSelectorMatches(selector, candidates, normalization, args.candidateIdAliases);
    const match = matches[0];
    if (!match) {
      // No extracted candidate matched: synthesize an explicit candidate
      // from the nth occurrence of the selector text in prose text nodes,
      // mirroring the selector's own fallback.
      const textSelector = selector as { text?: unknown; occurrence?: unknown };
      let synthesized = false;
      if (typeof textSelector.text === 'string' && textSelector.text.length > 0) {
        const occurrence =
          typeof textSelector.occurrence === 'number' && Number.isFinite(textSelector.occurrence)
            ? Math.floor(textSelector.occurrence)
            : 0;
        const hits: SourceRange[] = [];
        for (const node of parsed.textNodes) {
          let from = 0;
          for (;;) {
            const idx = node.text.indexOf(textSelector.text, from);
            if (idx < 0) break;
            hits.push({
              start: node.range.start + idx,
              end: node.range.start + idx + textSelector.text.length,
            });
            from = idx + Math.max(1, textSelector.text.length);
          }
        }
        hits.sort((a, b) => a.start - b.start);
        const hit = occurrence >= 0 ? hits[occurrence] : undefined;
        if (hit) {
          const explicit = buildExplicitCandidate(hit, {
            source,
            parsed,
            candidates,
            normalization,
          });
          if (explicit) {
            addForced(explicit, true);
            recordAliases(explicit, selector);
            warnings.push({
              code: 'MANUAL_OVERRIDE_APPLIED',
              message: 'Manual include override applied.',
              range: hit,
            });
            synthesized = true;
          }
        }
      }
      if (!synthesized) {
        warnings.push({
          code: 'MANUAL_OVERRIDE_APPLIED',
          message: 'Manual include override did not match any candidate; ignored.',
        });
      }
      continue;
    }
    addForced(match, false);
    recordAliases(match, selector);
    warnings.push({
      code: 'MANUAL_OVERRIDE_APPLIED',
      message: 'Manual include override applied.',
      range: validRange(match.range, source.length) ?? undefined,
    });
  }

  return { forced, syntheticCandidates, forcedRangeKeys, forcedAliases, excludedIds, excludedRanges };
}

/** Stable content-hash candidate id; see analyze.ts `withStableCandidateId`. */
function stableCandidateId(candidate: Candidate): string {
  return candidateIdFor({
    algorithmVersion: ALGORITHM_VERSION,
    surface: candidate?.surface ?? null,
    normalizedSurface: candidate?.normalizedSurface ?? null,
    kind: candidate?.kind ?? null,
    range: candidate?.range ?? null,
    blockId: candidate?.blockId ?? null,
    occurrence: candidate?.occurrence ?? null,
  });
}

function takeSelectors(selectors: unknown): CandidateSelector[] {
  if (!Array.isArray(selectors)) return [];
  return selectors.slice(0, MAX_OVERRIDES_PER_LIST).filter(isRecord) as CandidateSelector[];
}

function rangeOfSelector(selector: CandidateSelector, sourceLength: number): SourceRange | null {
  const range = (selector as { range?: unknown }).range;
  if (!isRecord(range)) return null;
  // A range selector is identified by the presence of a range-shaped field;
  // candidateId/text selectors never carry one in the typed contract.
  return validRange(range as SourceRange, sourceLength);
}

function findSelectorMatches(
  selector: CandidateSelector,
  candidates: Candidate[],
  normalization: NormalizationProfile | undefined,
  candidateIdAliases?: Map<string, string>
): Candidate[] {
  const byId = (selector as { candidateId?: unknown }).candidateId;
  if (typeof byId === 'string') {
    const targetId = candidateIdAliases?.get(byId) ?? byId;
    const found = candidates.find(
      (candidate) => candidate?.candidateId === targetId || candidate?.candidateId === byId
    );
    return found ? [found] : [];
  }
  const text = (selector as { text?: unknown }).text;
  if (typeof text !== 'string') return [];
  const normalizedText = localNormalizeSurface(text, normalization);
  const matches = candidates
    .filter((candidate) => {
      if (!isRecord(candidate)) return false;
      if (candidate.surface === text) return true;
      const normalizedSurface =
        typeof candidate.normalizedSurface === 'string' && candidate.normalizedSurface.length > 0
          ? candidate.normalizedSurface
          : null;
      if (normalizedSurface !== null && normalizedSurface === normalizedText) return true;
      return localNormalizeSurface(candidate.surface ?? '', normalization) === normalizedText;
    })
    .sort((a, b) => (a.range?.start ?? 0) - (b.range?.start ?? 0));
  const occurrence = (selector as { occurrence?: unknown }).occurrence;
  if (typeof occurrence === 'number' && Number.isFinite(occurrence)) {
    const index = Math.floor(occurrence);
    const picked = index >= 0 ? matches[index] : undefined;
    return picked ? [picked] : [];
  }
  return matches;
}

function buildExplicitCandidate(
  range: SourceRange,
  args: {
    source: string;
    parsed: ParsedDocument;
    candidates: Candidate[];
    normalization?: NormalizationProfile;
  }
): Candidate | null {
  const { source, parsed } = args;
  const surface = source.slice(range.start, range.end);
  if (surface.trim().length === 0) return null;
  if (parsed.protectedSpans.some((span) => rangesOverlap(range, span.range))) return null;
  const node = parsed.textNodes.find(
    (entry) => range.start >= entry.range.start && range.end <= entry.range.end
  );
  if (!node) return null;
  const blockId =
    node.blockId ??
    parsed.blocks.find((block) => range.start >= block.range.start && range.end <= block.range.end)
      ?.blockId ??
    'explicit';
  const normalizedSurface = localNormalizeSurface(surface, args.normalization);
  const occurrence = args.candidates.filter(
    (candidate) =>
      (candidate.range?.start ?? Number.POSITIVE_INFINITY) < range.start &&
      (candidate.normalizedSurface === normalizedSurface ||
        localNormalizeSurface(candidate.surface ?? '', args.normalization) === normalizedSurface)
  ).length;
  return {
    candidateId: candidateIdFor({
      algorithmVersion: ALGORITHM_VERSION,
      kind: 'explicit',
      surface,
      range,
      blockId,
      occurrence,
    }),
    surface,
    normalizedSurface,
    kind: 'explicit',
    range: { ...range },
    blockId,
    score: EXPLICIT_SCORE,
    reasons: ['manual-override'],
    eligible: true,
    ineligibleReasons: [],
    occurrence,
  };
}

/* ------------------------------------------------------------------ */
/* Blank construction and replacement                                  */
/* ------------------------------------------------------------------ */

function reservedPlaceholderNumbers(source: string): Set<number> {
  const reserved = new Set<number>();
  for (const match of source.matchAll(/⟦BL(\d{6})⟧/g)) {
    const n = Number.parseInt(match[1] ?? '', 10);
    if (Number.isFinite(n)) reserved.add(n);
  }
  return reserved;
}

function allocatePlaceholderNumbers(count: number, source: string): number[] {
  const reserved = reservedPlaceholderNumbers(source);
  const allocated: number[] = [];
  let next = 1;
  while (allocated.length < count) {
    if (!reserved.has(next)) allocated.push(next);
    next += 1;
  }
  return allocated;
}

function buildInternalBlanks(args: {
  source: string;
  finalSelection: PreparedCandidate[];
  forcedRangeKeys: Set<string>;
  forcedAliases: Map<string, string[]>;
  normalization?: NormalizationProfile;
  hintLevel: HintLevel;
}): InternalBlank[] {
  const sorted = [...args.finalSelection].sort(comparePreparedDocOrder);
  const placeholderNumbers = allocatePlaceholderNumbers(sorted.length, args.source);
  return sorted.map((prepared, index) => {
    const placeholderNumber = placeholderNumbers[index] ?? index + 1;
    const slice = args.source.slice(prepared.range.start, prepared.range.end);
    const surface = typeof prepared.candidate.surface === 'string' ? prepared.candidate.surface : slice;
    const answer = slice.length > 0 ? slice : surface;
    // Recomputed under the generation profile (grading does the same from
    // the raw answer) rather than trusting the candidate's normalized form.
    const normalizedAnswer = localNormalizeSurface(answer, args.normalization);
    const aliases = [
      ...(args.forcedAliases.get(prepared.candidateId) ?? []),
      ...(args.forcedAliases.get(rangeKey(prepared.range)) ?? []),
    ];
    const acceptedAnswers = dedupeStrings([answer, ...aliases]);
    const isForced = args.forcedRangeKeys.has(rangeKey(prepared.range));
    const length = codePointLength(answer);
    const hint: BlankHint = { length };
    if (args.hintLevel === 'first-and-length' && length > 1) {
      const first = firstCodePoint(answer);
      if (first) hint.firstLetter = first;
    }
    return {
      blankId: `BL${String(placeholderNumber).padStart(6, '0')}`,
      candidateId: prepared.candidateId,
      blockId: prepared.blockId,
      range: { ...prepared.range },
      displayLength: length,
      hint,
      answer,
      normalizedAnswer,
      acceptedAnswers,
      score: typeof prepared.candidate.score === 'number' ? prepared.candidate.score : 0,
      kind: prepared.candidate.kind ?? 'explicit',
      source: isForced ? 'override' : 'auto',
    };
  });
}

function replaceRightToLeft(source: string, blanks: InternalBlank[]): string {
  let result = source;
  const descending = [...blanks].sort((a, b) => b.range.start - a.range.start);
  for (const blank of descending) {
    const placeholder = placeholderFor(blankIndexOf(blank));
    result =
      result.slice(0, blank.range.start) + placeholder + result.slice(blank.range.end);
  }
  return result;
}

function blankIndexOf(blank: InternalBlank): number {
  const digits = blank.blankId.match(/BL(\d{6})$/)?.[1];
  return digits ? Number.parseInt(digits, 10) : 1;
}

/* ------------------------------------------------------------------ */
/* Warnings from final shape                                           */
/* ------------------------------------------------------------------ */

function pushAdjacencyWarnings(
  warnings: ClozeWarning[],
  source: string,
  finalSelection: PreparedCandidate[],
  options?: GenerationOptions
): void {
  const minGap = normalizeIntOption(options?.minTokenGapWithinBlock, 0);
  const threshold = minGap ?? 1;
  const sorted = [...finalSelection].sort(comparePreparedDocOrder);
  for (let i = 1; i < sorted.length; i += 1) {
    const previous = sorted[i - 1]!;
    const current = sorted[i]!;
    if (previous.blockId !== current.blockId) continue;
    if (wordsBetween(source, previous.range, current.range) < threshold) {
      warnings.push({
        code: 'ADJACENT_BLANKS',
        message: 'Adjacent blanks are close together.',
        range: { start: previous.range.end, end: current.range.start },
      });
    }
  }
}

function pushNoCandidateBlockWarnings(
  warnings: ClozeWarning[],
  parsed: ParsedDocument,
  candidates: Candidate[],
  suppressedRanges: Set<string>
): void {
  const candidatesByBlock = new Map<string, number>();
  for (const candidate of candidates) {
    if (typeof candidate?.blockId === 'string') {
      candidatesByBlock.set(candidate.blockId, (candidatesByBlock.get(candidate.blockId) ?? 0) + 1);
    }
  }
  const wordsByBlock = new Map<string, number>();
  for (const node of parsed.textNodes) {
    wordsByBlock.set(
      node.blockId,
      (wordsByBlock.get(node.blockId) ?? 0) + (node.text.match(/\S+/g)?.length ?? 0)
    );
  }
  for (const block of parsed.blocks) {
    if (block.type === 'code-block') continue;
    // Same >=5-word threshold as the selector, and never duplicate a
    // warning the selector already emitted for this exact block range.
    if ((wordsByBlock.get(block.blockId) ?? 0) < 5) continue;
    if (suppressedRanges.has(rangeKey(block.range))) continue;
    if ((candidatesByBlock.get(block.blockId) ?? 0) > 0) continue;
    warnings.push({
      code: 'NO_CANDIDATES_IN_BLOCK',
      message: 'No candidates found in block.',
      range: { ...block.range },
    });
  }
}

/* ------------------------------------------------------------------ */
/* Difficulty, options, and input sanitation                           */
/* ------------------------------------------------------------------ */

function resolveDifficultySafely(
  slider: number,
  options: GenerationOptions | undefined,
  warnings: ClozeWarning[]
): DifficultyResolution {
  try {
    const resolved = resolveDifficulty(slider, options) as Partial<DifficultyResolution> | null;
    if (isRecord(resolved)) {
      const fallback = fallbackDifficultyResolution(slider);
      return {
        slider: finiteNumber(resolved.slider, fallback.slider),
        blanksPer100Words: finiteNumber(resolved.blanksPer100Words, fallback.blanksPer100Words),
        phraseMaxWords: finiteNumber(resolved.phraseMaxWords, fallback.phraseMaxWords),
        includeMathExpressions:
          typeof resolved.includeMathExpressions === 'boolean'
            ? resolved.includeMathExpressions
            : fallback.includeMathExpressions,
        hintLevel: isHintLevel(resolved.hintLevel) ? resolved.hintLevel : fallback.hintLevel,
        minCandidateScore: finiteNumber(resolved.minCandidateScore, fallback.minCandidateScore),
      };
    }
  } catch {
    warnings.push({
      code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
      message: 'Difficulty resolution failed; using default settings.',
    });
  }
  return fallbackDifficultyResolution(slider);
}

function fallbackDifficultyResolution(slider: number): DifficultyResolution {
  return {
    slider,
    blanksPer100Words: Math.round(2 + (slider / 100) * 18),
    phraseMaxWords: slider < 33 ? 1 : slider < 66 ? 2 : 3,
    includeMathExpressions: slider >= 50,
    hintLevel: slider < 25 ? 'none' : slider < 75 ? 'length' : 'first-and-length',
    minCandidateScore: 0,
  };
}

function effectiveHintLevel(
  option: GenerationOptions['hintLevel'],
  resolution: DifficultyResolution
): HintLevel {
  if (option && option !== 'auto' && isHintLevel(option)) return option;
  return resolution.hintLevel;
}

function isHintLevel(value: unknown): value is HintLevel {
  return value === 'none' || value === 'length' || value === 'first-and-length';
}

function clampDifficultyValue(raw: unknown, warnings: ClozeWarning[]): number {
  if (raw === undefined) return 50;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    warnings.push({
      code: 'TARGET_CLAMPED',
      message: 'Difficulty was invalid and has been defaulted to 50.',
    });
    return 50;
  }
  const rounded = Math.round(raw);
  if (rounded < 0) {
    warnings.push({ code: 'TARGET_CLAMPED', message: 'Difficulty clamped to 0.' });
    return 0;
  }
  if (rounded > 100) {
    warnings.push({ code: 'TARGET_CLAMPED', message: 'Difficulty clamped to 100.' });
    return 100;
  }
  return rounded;
}

function normalizeTargetBlankCount(raw: unknown, warnings: ClozeWarning[]): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    warnings.push({
      code: 'TARGET_CLAMPED',
      message: 'Target blank count was invalid and has been ignored.',
    });
    return null;
  }
  const floored = Math.floor(raw);
  if (floored < 0) {
    warnings.push({ code: 'TARGET_CLAMPED', message: 'Target blank count clamped to 0.' });
    return 0;
  }
  return floored;
}

function normalizeIntOption(raw: unknown, minimum: number): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const floored = Math.floor(raw);
  return floored >= minimum ? floored : null;
}

function canonicalOptions(options: GenerationOptions | undefined): Record<string, unknown> {
  return {
    targetBlankCount: options?.targetBlankCount ?? null,
    maxBlanksPerBlock: options?.maxBlanksPerBlock ?? null,
    minTokenGapWithinBlock: options?.minTokenGapWithinBlock ?? null,
    allowPhrases: options?.allowPhrases ?? null,
    includeMathExpressions: options?.includeMathExpressions ?? null,
    allowRepeatAnswers: options?.allowRepeatAnswers ?? null,
    hintLevel: options?.hintLevel ?? null,
    shuffle: options?.shuffle ?? null,
    seed: options?.seed ?? null,
  };
}

function computeExerciseIdSafely(payload: Record<string, unknown>): string {
  try {
    return computeExerciseId(payload);
  } catch {
    return computeExerciseId({
      algorithmVersion: ALGORITHM_VERSION,
      sourceMarkdown: String(payload['sourceMarkdown'] ?? ''),
      difficulty: payload['difficulty'] ?? null,
    });
  }
}

function sanitizeParsed(parsed: unknown, source: string): ParsedDocument {
  const record = isRecord(parsed) ? parsed : {};
  const blocks = Array.isArray(record['blocks']) ? (record['blocks'] as ParsedDocument['blocks']) : [];
  const textNodes = Array.isArray(record['textNodes'])
    ? (record['textNodes'] as ParsedDocument['textNodes'])
    : [];
  const protectedSpans = Array.isArray(record['protectedSpans'])
    ? (record['protectedSpans'] as ProtectedSpan[])
    : [];
  const illustrativeSpans = Array.isArray(record['illustrativeSpans'])
    ? (record['illustrativeSpans'] as ParsedDocument['illustrativeSpans'])
    : [];
  const wordCount =
    typeof record['wordCount'] === 'number' && Number.isFinite(record['wordCount'])
      ? (record['wordCount'] as number)
      : textNodes.reduce((sum, node) => sum + (node.text?.match(/\S+/g)?.length ?? 0), 0);
  return {
    sourceMarkdown: source,
    blocks: blocks.filter(isRecord),
    textNodes: textNodes.filter(isRecord),
    protectedSpans: protectedSpans.filter(isRecord),
    illustrativeSpans: illustrativeSpans.filter(isRecord),
    warnings: Array.isArray(record['warnings'])
      ? (record['warnings'] as ClozeWarning[])
      : [],
    wordCount,
  };
}

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function safeSourceMarkdown(input: unknown): string {
  if (!isRecord(input)) return '';
  const raw: unknown = input['sourceMarkdown'];
  if (typeof raw === 'string') return raw;
  if (raw === null || raw === undefined) return '';
  try {
    return String(raw);
  } catch {
    return '';
  }
}

function isFeasibleAgainstProtected(
  candidate: Candidate,
  range: SourceRange,
  protectedSpans: ProtectedSpan[]
): boolean {
  for (const span of protectedSpans) {
    if (!isRecord(span) || !isRecord(span.range)) continue;
    if (!rangesOverlap(range, span.range)) continue;
    const isMathSpan = span.kind === 'inline-math' || span.kind === 'display-math';
    if (candidate.kind === 'math' && isMathSpan) continue;
    return false;
  }
  return true;
}

function validRange(raw: unknown, sourceLength: number): SourceRange | null {
  if (!isRecord(raw)) return null;
  const { start, end } = raw as { start?: unknown; end?: unknown };
  if (typeof start !== 'number' || typeof end !== 'number') return null;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const s = Math.floor(start);
  const e = Math.floor(end);
  if (s < 0 || e > sourceLength || s >= e) return null;
  return { start: s, end: e };
}

function rangesOverlap(a: SourceRange, b: SourceRange): boolean {
  return a.start < b.end && b.start < a.end;
}

function rangeKey(range: SourceRange): string {
  return `${range.start}:${range.end}`;
}

function rangeKeyOfCandidate(candidate: Candidate, source: string): string | null {
  const range = validRange(candidate?.range, source.length);
  return range ? rangeKey(range) : null;
}

function candidateIdOf(candidate: Candidate, source: string): string {
  if (typeof candidate?.candidateId === 'string' && candidate.candidateId.length > 0) {
    return candidate.candidateId;
  }
  return candidateIdFor({
    algorithmVersion: ALGORITHM_VERSION,
    surface: candidate?.surface ?? null,
    range: candidate?.range ?? null,
    blockId: candidate?.blockId ?? null,
    kind: candidate?.kind ?? null,
    occurrence: candidate?.occurrence ?? null,
    sourceLength: source.length,
  });
}

function localNormalizeSurface(text: string, profile?: NormalizationProfile): string {
  try {
    return normalizeAnswer(text, profile);
  } catch {
    let out = text.trim().replace(/\s+/g, ' ');
    if (profile?.stripDiacritics) {
      out = out.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    }
    if (profile?.caseFold !== false) out = out.toLowerCase();
    if (profile?.stripTrailingPunctuation) {
      out = out.replace(/[.,;:!?]+$/, '');
    }
    return out;
  }
}

function codePointLength(text: string): number {
  return [...text].length;
}

function firstCodePoint(text: string): string | undefined {
  for (const ch of text) return ch;
  return undefined;
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function roughWordCount(source: string): number {
  try {
    return source.match(/\S+/g)?.length ?? 0;
  } catch {
    return 0;
  }
}

function pushSanitizedWarnings(target: ClozeWarning[], incoming: unknown): void {
  if (!Array.isArray(incoming)) return;
  for (const warning of incoming) {
    if (!isRecord(warning)) continue;
    const { code, message, range } = warning as ClozeWarning;
    if (typeof code !== 'string' || typeof message !== 'string') continue;
    const clean: ClozeWarning = { code, message };
    if (isRecord(range) && typeof range.start === 'number' && typeof range.end === 'number') {
      clean.range = { start: range.start, end: range.end };
    }
    target.push(clean);
  }
}

function finalWarnings(warnings: ClozeWarning[]): ClozeWarning[] {
  const seen = new Set<string>();
  const result: ClozeWarning[] = [];
  for (const warning of warnings) {
    const key = `${warning.code}|${warning.message}|${warning.range?.start ?? ''}|${warning.range?.end ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(warning);
    if (result.length >= MAX_WARNINGS) break;
  }
  return result;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

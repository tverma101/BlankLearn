import type { ParsedDocument, PreparedCandidate } from './internal.js';
import type {
  Candidate,
  ClozeWarning,
  GenerationOptions,
  NormalizationProfile,
  SourceRange,
} from './types.js';
import {
  candidateIdOf,
  comparePreparedDocOrder,
  isRecord,
  normalizeSurface,
} from './candidate-utils.js';
import { createAnswerVisibility } from './leaks.js';
import {
  IntervalSet,
  buildRangeIndex,
  rangeKeyOf,
  validSourceRange,
  type RangeIndex,
} from './ranges.js';
import {
  DEFAULT_MIN_TOKEN_GAP,
  OBJECT_SEED_MIN_TOKEN_GAP,
  allowsRepeatedAnswers,
  buildBlockTokenIndex,
  createBlockCapPolicy,
  difficultyKeepCount,
  duplicateProseBlockIndex,
  readCounterOption,
} from './selection-policy.js';

/**
 * Apply final safety constraints to the selector's output. The selector owns
 * quality and density; this stage owns forced candidates, explicit targets,
 * supplied caps, the answer-visibility invariant, and the final difficulty
 * ramp. Automatic answer groups with a visible occurrence are pruned to a
 * fixed point; reselecting here would reintroduce candidates the selector
 * rejected. The ramp runs last because only then is the safe pool known.
 */
export function buildFinalSelection(args: {
  source: string;
  parsed: ParsedDocument;
  selectedCandidates: Candidate[];
  forced: Candidate[];
  forcedRangeKeys: Set<string>;
  excludedIds: Set<string>;
  excludedRanges: SourceRange[];
  explicitTarget: number | null;
  /** Density target resolved by the selector; refill never exceeds it. */
  target: number;
  /** Slider used to ramp the safe-term pool after constraints settle. */
  difficulty: number;
  /** Eligible complete terms the selector did not choose. */
  backfillCandidates?: Candidate[];
  /** Lowest score a refill candidate may have; keeps quality above quota. */
  backfillMinScore?: number;
  /** Card terms offered after ordinary refill cannot reach target. */
  lateCandidates?: Candidate[];
  /** Object/complement terms offered after the difficulty ramp. */
  objectCandidates?: Candidate[];
  /** Sentences that carry narrative, not subject-matter, content. Automatic
   * blanks inside them are removed after the ramp and their slots are refilled
   * from non-narrative terms; manual includes are never overridden. */
  narrativeIndex?: RangeIndex;
  options?: GenerationOptions;
  normalization?: NormalizationProfile;
  warnings?: ClozeWarning[];
}): PreparedCandidate[] {
  const { source, parsed } = args;
  const minGap = readCounterOption(args.options?.minTokenGapWithinBlock);
  // The selector already enforced the default gap. Refill must apply it too,
  // while an injected/legacy selected list keeps its historical exemptions.
  const refillMinGap = minGap ?? DEFAULT_MIN_TOKEN_GAP;
  // An object seed is the direct object of the predicate that follows its
  // sentence's subject term. One visible word between the two is that
  // predicate (`tense describes actions`), not a clue to either answer, so
  // both sides of a definition can be tested. Two or more words remain a
  // genuine adjacency risk and keep the configured gap.
  const objectSeedMinGap = Math.min(refillMinGap, OBJECT_SEED_MIN_TOKEN_GAP);
  const allowRepeats = allowsRepeatedAnswers(args.options);
  const { textOf: proseBlockText, repeated: repeatedBlockTexts } = duplicateProseBlockIndex(
    parsed,
    source,
  );
  const excludedRangeIndex = buildRangeIndex(args.excludedRanges);
  const protectedIndex = buildRangeIndex(parsed.protectedSpans.map((span) => span.range));
  const nonMathProtectedIndex = buildRangeIndex(
    parsed.protectedSpans
      .filter((span) => span.kind !== 'inline-math' && span.kind !== 'display-math')
      .map((span) => span.range),
  );
  const mathSpanIndex = buildRangeIndex(
    parsed.protectedSpans
      .filter((span) => span.kind === 'inline-math' || span.kind === 'display-math')
      .map((span) => span.range),
  );
  const illustrativeIndex = buildRangeIndex(
    (parsed.illustrativeSpans ?? []).map((span) => span.range),
  );
  const tableHeaderBlockIds = new Set(
    parsed.blocks
      .filter((block) => block.type === 'table-cell' && block.isTableHeader)
      .map((block) => block.blockId),
  );
  const blockTypeById = new Map(parsed.blocks.map((block) => [block.blockId, block.type]));
  const blockTokens = buildBlockTokenIndex(parsed.textNodes);

  const blockCaps = createBlockCapPolicy({
    maxPerBlock: readCounterOption(args.options?.maxBlanksPerBlock),
    blockTypeOf: (blockId) => blockTypeById.get(blockId),
    tokensOf: (blockId) => blockTokens.get(blockId),
  });

  const isExcluded = (candidate: Candidate): boolean => {
    if (args.excludedIds.has(candidateIdOf(candidate, source))) return true;
    const range = validSourceRange(candidate?.range, source);
    return range !== null && excludedRangeIndex.overlaps(range.start, range.end);
  };

  const prepare = (candidate: Candidate): PreparedCandidate | null => {
    if (!isRecord(candidate) || isExcluded(candidate)) return null;
    const range = validSourceRange(candidate.range, source);
    if (!range) return null;
    const answerish = source.slice(range.start, range.end);
    const surface = typeof candidate.surface === 'string' ? candidate.surface : answerish;
    if (answerish.trim().length === 0 && surface.trim().length === 0) return null;
    // Defense in depth: no path, including a forced include, may blank
    // illustrative content or a structural table header. Override
    // resolution reports the rejection.
    if (illustrativeIndex.overlaps(range.start, range.end)) return null;
    if (typeof candidate.blockId === 'string' && tableHeaderBlockIds.has(candidate.blockId)) {
      return null;
    }
    if (candidate.kind === 'math') {
      if (nonMathProtectedIndex.overlaps(range.start, range.end)) return null;
      if (mathSpanIndex.overlapsOther(range.start, range.end, range.start, range.end)) return null;
    } else if (protectedIndex.overlaps(range.start, range.end)) {
      return null;
    }
    const normalized = normalizeSurface(answerish || surface, args.normalization);
    return {
      candidate,
      range,
      blockId: typeof candidate.blockId === 'string' && candidate.blockId ? candidate.blockId : 'unknown',
      candidateId: candidateIdOf(candidate, source),
      normalizedKey: normalized.toLowerCase(),
      forced: false,
    };
  };

  let final: PreparedCandidate[] = [];
  let finalIndex = new IntervalSet();
  let finalByBlock = new Map<string, SourceRange[]>();
  let capCounts = new Map<string, number>();
  let usedNormalized = new Set<string>();
  const firstAnswerBlock = new Map<string, { blockId: string; text: string | null }>();

  const recordAnswerBlock = (prepared: PreparedCandidate): void => {
    if (firstAnswerBlock.has(prepared.normalizedKey)) return;
    firstAnswerBlock.set(prepared.normalizedKey, {
      blockId: prepared.blockId,
      text: proseBlockText(prepared.blockId),
    });
  };

  /** Duplicate paragraphs may repeat an answer so every copy is hidden; the
   * normal one-answer rule still applies everywhere else. */
  const repeatAnswerAllowed = (prepared: PreparedCandidate): boolean => {
    if (allowRepeats) return true;
    if (!usedNormalized.has(prepared.normalizedKey)) return true;
    const first = firstAnswerBlock.get(prepared.normalizedKey);
    const text = proseBlockText(prepared.blockId);
    return (
      first !== undefined &&
      first.blockId !== prepared.blockId &&
      text !== null &&
      text === first.text &&
      repeatedBlockTexts.has(text)
    );
  };

  const insertBlockRange = (blockId: string, range: SourceRange): void => {
    const list = finalByBlock.get(blockId) ?? [];
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((list[mid] as SourceRange).start < range.start) lo = mid + 1;
      else hi = mid;
    }
    list.splice(lo, 0, { start: range.start, end: range.end });
    finalByBlock.set(blockId, list);
  };

  const addToFinal = (prepared: PreparedCandidate, forced = false): void => {
    prepared.forced = forced;
    final.push(prepared);
    finalIndex.add(prepared.range.start, prepared.range.end);
    insertBlockRange(prepared.blockId, prepared.range);
    const capKey = blockCaps.keyFor(prepared.blockId, prepared.range.end);
    capCounts.set(capKey, (capCounts.get(capKey) ?? 0) + 1);
    usedNormalized.add(prepared.normalizedKey);
    recordAnswerBlock(prepared);
  };

  const resetFinal = (entries: readonly PreparedCandidate[]): void => {
    final = [];
    finalIndex = new IntervalSet();
    finalByBlock = new Map<string, SourceRange[]>();
    capCounts = new Map<string, number>();
    usedNormalized = new Set<string>();
    firstAnswerBlock.clear();
    for (const entry of entries) {
      final.push(entry);
      finalIndex.add(entry.range.start, entry.range.end);
      insertBlockRange(entry.blockId, entry.range);
      const capKey = blockCaps.keyFor(entry.blockId, entry.range.end);
      capCounts.set(capKey, (capCounts.get(capKey) ?? 0) + 1);
      usedNormalized.add(entry.normalizedKey);
      recordAnswerBlock(entry);
    }
  };

  const violatesGap = (
    prepared: PreparedCandidate,
    gap: number | null = minGap,
  ): boolean => {
    if (gap === null || gap <= 0) return false;
    const list = finalByBlock.get(prepared.blockId);
    if (!list || list.length === 0) return false;
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((list[mid] as SourceRange).start < prepared.range.start) lo = mid + 1;
      else hi = mid;
    }
    const previous = list[lo - 1];
    const next = list[lo];
    if (previous && wordsBetween(source, previous, prepared.range) < gap) return true;
    if (next && wordsBetween(source, prepared.range, next) < gap) return true;
    return false;
  };

  const consideredAuto = (prepared: PreparedCandidate): boolean => {
    if (finalIndex.overlaps(prepared.range.start, prepared.range.end)) return false;
    // The selector already applied the explicit cap to its pool. Re-checking
    // it here must use the same policy, including its resolved cap value.
    if (blockCaps.maxPerBlock !== null) {
      const capKey = blockCaps.keyFor(prepared.blockId, prepared.range.end);
      if ((capCounts.get(capKey) ?? 0) >= blockCaps.capFor(prepared.blockId)) return false;
    }
    if (!repeatAnswerAllowed(prepared)) return false;
    if (violatesGap(prepared)) return false;
    if (args.explicitTarget !== null && final.length >= args.explicitTarget) return false;
    addToFinal(prepared, false);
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
    const key = rangeKeyOf(prepared.range);
    if (
      seenForcedRanges.has(key) ||
      finalIndex.overlaps(prepared.range.start, prepared.range.end)
    ) {
      continue;
    }
    seenForcedRanges.add(key);
    addToFinal(prepared, true);
  }

  // Auto-selected candidates next, best score first. The selector is
  // authoritative for quality/density/spacing: orchestration only caps at an
  // explicit target and never resurrects candidates it rejected.
  const autoPool = dedupePrepared(
    args.selectedCandidates.map(prepare).filter((e): e is PreparedCandidate => e !== null),
  ).sort(comparePreparedScore);
  for (const prepared of autoPool) consideredAuto(prepared);

  // A blank is not a question if the answer is still readable elsewhere in
  // the preserved output. Prune every automatic answer group with a visible
  // occurrence, then refill from complete terms the selector left behind. A
  // refill candidate must pass the same block, spacing, and repeat rules and
  // must not itself answer itself; otherwise it is skipped rather than
  // silently reintroducing a visible answer.
  const visibility = createAnswerVisibility(source);
  const visibilityEntries = (entries: readonly PreparedCandidate[]) =>
    entries.map((entry) => ({
      key: entry.normalizedKey,
      surface: source.slice(entry.range.start, entry.range.end),
      range: entry.range,
    }));
  if (final.length > 0) {
    // Removing one leaked blank can expose a duplicate that another removed
    // blank used to cover, so iterate to a fixed point. Each pass removes at
    // least one entry, which bounds the loop by the initial selection size.
    while (final.length > 0) {
      const leaked = visibility.leakedKeys(visibilityEntries(final));
      if (leaked.size === 0) break;
      const next = final.filter((entry) => {
        if (!leaked.has(entry.normalizedKey)) return true;
        if (entry.forced) {
          if (args.warnings) {
            // The include was provisionally applied during selector
            // resolution, but it is being removed here. Do not leave the
            // contradictory "applied" warning in the response.
            for (let i = args.warnings.length - 1; i >= 0; i -= 1) {
              const warning = args.warnings[i];
              if (
                warning?.code === 'MANUAL_OVERRIDE_APPLIED' &&
                warning.range?.start === entry.range.start &&
                warning.range.end === entry.range.end
              ) {
                args.warnings.splice(i, 1);
              }
            }
          }
          args.warnings?.push({
            code: 'ANSWER_VISIBLE',
            message:
              'Manual include override was rejected because its answer is still visible elsewhere in the preserved text.',
            range: entry.range,
          });
        }
        return false;
      });
      if (next.length === final.length) break;
      resetFinal(next);
    }
  }

  const backfillFloor =
    typeof args.backfillMinScore === 'number' && Number.isFinite(args.backfillMinScore)
      ? args.backfillMinScore
      : 0;
  const backfillPool = dedupePrepared(
    (args.backfillCandidates ?? [])
      .filter((candidate) => {
        if (!isRecord(candidate) || candidate.eligible !== true) return false;
        const score =
          typeof candidate.score === 'number' && Number.isFinite(candidate.score)
            ? candidate.score
            : 0;
        if (score < backfillFloor) return false;
        return true;
      })
      .map(prepare)
      .filter((entry): entry is PreparedCandidate => entry !== null),
  ).sort(comparePreparedScore);
  // A shorter term inside a complete phrase is a truncation, not an alternate
  // answer ("concentration" leaving "low" visible inside "low concentration").
  // Track the longest phrase at each boundary and skip contained candidates.
  const phraseByStart = new Map<string, number>();
  const phraseByEnd = new Map<string, number>();
  for (const entry of backfillPool) {
    if (entry.candidate.kind !== 'phrase') continue;
    const startKey = `${entry.blockId}:${entry.range.start}`;
    phraseByStart.set(startKey, Math.max(phraseByStart.get(startKey) ?? 0, entry.range.end));
    const endKey = `${entry.blockId}:${entry.range.end}`;
    const previousStart = phraseByEnd.get(endKey);
    phraseByEnd.set(
      endKey,
      previousStart === undefined ? entry.range.start : Math.min(previousStart, entry.range.start),
    );
  }
  const isTruncatedSubterm = (prepared: PreparedCandidate): boolean => {
    const startKey = `${prepared.blockId}:${prepared.range.start}`;
    if ((phraseByStart.get(startKey) ?? 0) > prepared.range.end) return true;
    const endKey = `${prepared.blockId}:${prepared.range.end}`;
    const phraseStart = phraseByEnd.get(endKey);
    return phraseStart !== undefined && phraseStart < prepared.range.start;
  };

  const tryRefill = (
    prepared: PreparedCandidate,
    gap: number,
    skipTruncated: boolean,
  ): boolean => {
    if (final.length >= args.target) return false;
    if (skipTruncated && isTruncatedSubterm(prepared)) return false;
    if (finalIndex.overlaps(prepared.range.start, prepared.range.end)) return false;
    // A rejected manual include stays rejected; refill must not resurrect
    // an override that already produced an ANSWER_VISIBLE warning.
    if (args.forcedRangeKeys.has(rangeKeyOf(prepared.range))) return false;
    if (!repeatAnswerAllowed(prepared)) return false;
    const capKey = blockCaps.keyFor(prepared.blockId, prepared.range.end);
    if ((capCounts.get(capKey) ?? 0) >= blockCaps.capFor(prepared.blockId)) return false;
    if (violatesGap(prepared, gap)) return false;
    if (
      visibility
        .leakedKeys([
          ...visibilityEntries(final),
          {
            key: prepared.normalizedKey,
            surface: source.slice(prepared.range.start, prepared.range.end),
            range: prepared.range,
          },
        ])
        .has(prepared.normalizedKey)
    ) {
      return false;
    }
    addToFinal(prepared, false);
    return true;
  };

  // Card terms carry the extractor's own study evidence. They are the answer
  // side of a definition the guide already asks about, so one visible predicate
  // between them and an existing blank is a definition relation, not a
  // closeness leak. This is the same one-token rule object seeds already use:
  // `A catalyst lowers activation energy` and `the electron transport chain
  // pumps protons` are definition sentences whose two sides may both be tested.
  //
  // Compound and hyphenated card terms outrank generic refill: they are
  // exactly the answer side the extractor often scores below threshold
  // (`sorted array`, `stationary point`, `Estates-General`), while refill
  // is sub-threshold prose. A one-word card subject (`writer`) is only the
  // sentence subject, so it keeps the old last-resort order below, but it is
  // still card evidence and takes the definition gap when it is used.
  //
  // Pools are materialized on first use. A quiz that already met its target
  // and selected no narrative blank must not pay to prepare every late and
  // object candidate, which on a 100 KiB source is most of a second pass.
  const isCompoundCardTerm = (candidate: Candidate): boolean =>
    candidate.kind === 'phrase' || /[-/]/u.test(candidate.surface);
  let latePool: { priority: PreparedCandidate[]; deferred: PreparedCandidate[] } | null = null;
  const late = () =>
    (latePool ??= (() => {
      const pool = dedupePrepared(
        (args.lateCandidates ?? [])
          .filter((candidate) => isRecord(candidate) && candidate.eligible === true)
          .map(prepare)
          .filter((entry): entry is PreparedCandidate => entry !== null),
      ).sort(comparePreparedScore);
      return {
        priority: pool.filter((entry) => isCompoundCardTerm(entry.candidate)),
        deferred: pool.filter((entry) => !isCompoundCardTerm(entry.candidate)),
      };
    })());

  if (args.target > 0 && final.length < args.target) {
    for (const prepared of late().priority) {
      if (final.length >= args.target) break;
      tryRefill(prepared, objectSeedMinGap, false);
    }
    for (const prepared of backfillPool) {
      if (final.length >= args.target) break;
      tryRefill(prepared, refillMinGap, true);
    }
    for (const prepared of late().deferred) {
      if (final.length >= args.target) break;
      tryRefill(prepared, objectSeedMinGap, false);
    }
  }

  // Object/complement seeds are prepared before the ramp so the refill cap
  // below can count them; the ramp itself measures only the selected pool.
  let objectPoolCache: PreparedCandidate[] | null = null;
  const objectPool = () =>
    (objectPoolCache ??= dedupePrepared(
      (args.objectCandidates ?? [])
        .filter((candidate) => isRecord(candidate) && candidate.eligible === true)
        .map(prepare)
        .filter((entry): entry is PreparedCandidate => entry !== null),
    ).sort(comparePreparedScore));

  // The word-density target is aspirational on a normal note: proof, answer
  // visibility, caps and spacing leave far fewer safe distinct terms than
  // blanks-per-100-words asks for. Ramp the final count against that safe
  // pool so difficulty actually changes the quiz size. A caller-supplied
  // target is an instruction, not a heuristic; an override include is
  // explicit intent. Both opt out of the automatic ramp entirely.
  let result = final;
  let rampKeepTotal: number | null = null;
  if (args.explicitTarget === null && !final.some((entry) => entry.forced)) {
    rampKeepTotal = difficultyKeepCount(final.length, args.difficulty);
    if (rampKeepTotal < final.length) {
      const keepRanges = new Set(
        [...final]
          .sort(comparePreparedScore)
          .slice(0, rampKeepTotal)
          .map((entry) => rangeKeyOf(entry.range)),
      );
      result = final.filter((entry) => keepRanges.has(rangeKeyOf(entry.range)));
    }
  }

  // Object/complement seeds run after the difficulty ramp. They never
  // displace a selected or backfilled blank, and they see the caps and
  // spacing the ramp actually kept — not a slot that a lower-scored backfill
  // is about to lose. A seed is a complete answer from its owner, so the
  // subterm guard does not apply; spacing, caps, repeats and visibility do.
  // The refill stops at the ramp total: without the cap it tops the quiz
  // back up to the density target at every difficulty and the ramp has no
  // visible effect. Seeds still fill any gap the ramp leaves below that cap.
  const refillCap =
    rampKeepTotal === null
      ? args.target
      : Math.min(args.target, rampKeepTotal + objectPool().length);
  if (args.target > 0 && result.length < refillCap && objectPool().length > 0) {
    resetFinal(result);
    for (const prepared of objectPool()) {
      if (final.length >= refillCap) break;
      tryRefill(prepared, objectSeedMinGap, false);
    }
    result = final;
  }

  // Narrative prose is not a question. Remove automatic narrative blanks
  // after the ramp and object pass have settled the quiz, then refill those
  // exact slots from non-narrative terms. A manual include stays
  // user-controlled. Filtering after the ramp preserves the real blanks the
  // ramp kept instead of shrinking the whole exercise with the filler.
  const narrativeIndex = args.narrativeIndex;
  if (narrativeIndex !== undefined) {
    const settledCount = result.length;
    const narrativeFree = (entry: PreparedCandidate): boolean =>
      !narrativeIndex.overlaps(entry.range.start, entry.range.end);
    const withoutNarrative = result.filter((entry) => entry.forced || narrativeFree(entry));
    if (withoutNarrative.length < result.length) {
      resetFinal(withoutNarrative);
      for (const prepared of late().priority.filter(narrativeFree)) {
        if (final.length >= settledCount) break;
        tryRefill(prepared, objectSeedMinGap, false);
      }
      for (const prepared of backfillPool.filter(narrativeFree)) {
        if (final.length >= settledCount) break;
        tryRefill(prepared, refillMinGap, true);
      }
      for (const prepared of late().deferred.filter(narrativeFree)) {
        if (final.length >= settledCount) break;
        tryRefill(prepared, objectSeedMinGap, false);
      }
      for (const prepared of objectPool().filter(narrativeFree)) {
        if (final.length >= settledCount) break;
        tryRefill(prepared, objectSeedMinGap, false);
      }
      result = final;
    }
  }
  return result;
}

function comparePreparedScore(a: PreparedCandidate, b: PreparedCandidate): number {
  const scoreA =
    typeof a.candidate.score === 'number' && Number.isFinite(a.candidate.score)
      ? a.candidate.score
      : 0;
  const scoreB =
    typeof b.candidate.score === 'number' && Number.isFinite(b.candidate.score)
      ? b.candidate.score
      : 0;
  return scoreB - scoreA || comparePreparedDocOrder(a, b);
}

function dedupePrepared(entries: PreparedCandidate[]): PreparedCandidate[] {
  const seenRanges = new Set<string>();
  const seenIds = new Set<string>();
  const result: PreparedCandidate[] = [];
  for (const entry of entries) {
    const rk = rangeKeyOf(entry.range);
    if (seenRanges.has(rk) || seenIds.has(entry.candidateId)) continue;
    seenRanges.add(rk);
    seenIds.add(entry.candidateId);
    result.push(entry);
  }
  return result;
}

function wordsBetween(source: string, left: SourceRange, right: SourceRange): number {
  const gap = source.slice(left.end, right.start);
  return gap.match(/\S+/g)?.length ?? 0;
}

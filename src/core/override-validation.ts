import { isRecord, normalizeSurface } from './candidate-utils.js';
import { parseMarkdownDocument } from './markdown.js';
import {
  buildTextNodeLookup,
  contentWordRunAt,
  isFragmentRange,
  isSingleWordSurface,
  rangeIsClauseSubject,
  tokenizeSourceWords,
  type SourceWordToken,
  type TextNodeLookup,
} from './overrides.js';
import {
  buildRangeIndex,
  rangeKeyOf,
  rangeSplitsGraphemeCluster,
  validSourceRange,
  type RangeIndex,
} from './ranges.js';
import {
  enumerateNominalRuns,
  isBareFunctionWord,
  isClausePredicateAt,
  isModifierToken,
  isStopword,
  isSupportingDeterminer,
  isThirdPersonLike,
} from './term-proof.js';
import type { ParsedDocument, ParsedTextNode } from './internal.js';
import type {
  Candidate,
  CandidateSelector,
  ManualOverrides,
  NormalizationProfile,
  ProtectedSpan,
  SourceRange,
} from './types.js';

export type OverrideRefusalCode =
  | 'OVERRIDE_FRAGMENT'
  | 'OVERRIDE_NOT_FOUND'
  | 'PROTECTED_OVERRIDE'
  | 'OVERRIDE_CONFLICT';

export type OverrideRefusal = {
  code: OverrideRefusalCode;
  detail: string;
  selector?: CandidateSelector;
};

export type OverrideValidation = {
  /** Valid, canonicalized selectors. Invalid selectors are omitted. */
  overrides: ManualOverrides | undefined;
  refusals: OverrideRefusal[];
};

/**
 * Thrown by the public engine when a manual override is unsafe or
 * unresolvable. `code` is the documented problem code the HTTP layer maps
 * straight to its status, so callers cannot bypass the rule by calling the
 * engine instead of the server.
 */
export class OverrideRefusalError extends Error {
  readonly code: OverrideRefusalCode;

  constructor(code: OverrideRefusalCode, detail: string) {
    super(detail);
    this.name = 'OverrideRefusalError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export function overrideRefusal(refusal: OverrideRefusal): OverrideRefusalError {
  return new OverrideRefusalError(
    refusal.code,
    refusal.detail || 'Manual override was rejected.',
  );
}

/** Locate the nth (0-based) occurrence of `text` in `source`, without scanning past it. */
function nthSourceOccurrence(source: string, text: string, occurrence: number): SourceRange | null {
  if (text.length === 0 || occurrence < 0) return null;
  let from = 0;
  let seen = 0;
  for (;;) {
    const idx = source.indexOf(text, from);
    if (idx < 0) return null;
    if (seen === occurrence) return { start: idx, end: idx + text.length };
    seen += 1;
    from = idx + Math.max(1, text.length);
  }
}

function isSingleWordText(text: string): boolean {
  return text.trim().split(/\s+/).length === 1;
}

/** A plural agent noun (`transporters`) can close a compound term even when
 * the finite-verb proof sees a following base predicate. */
function hasAgentNounStem(word: string): boolean {
  return word.endsWith('s') && !word.endsWith('ss') && /(?:er|or)$/u.test(word.slice(0, -1));
}

function describeSelector(selector: CandidateSelector): string {
  if ('candidateId' in selector) {
    return `candidateId "${selector.candidateId}"`;
  }
  if ('text' in selector) {
    return selector.occurrence !== undefined
      ? `text "${selector.text}" occurrence ${selector.occurrence}`
      : `text "${selector.text}"`;
  }
  return `range ${selector.range.start}-${selector.range.end}`;
}

/** Rewrite an include to a candidateId without losing accepted answers. */
function canonicalIncludeSelector(
  selector: CandidateSelector,
  candidateId: string,
): CandidateSelector & { acceptedAnswers?: string[] } {
  const accepted = (selector as { acceptedAnswers?: unknown }).acceptedAnswers;
  return {
    candidateId,
    ...(Array.isArray(accepted) ? { acceptedAnswers: accepted as string[] } : {}),
  };
}

function isPhraseShadowCandidate(candidate: Candidate): boolean {
  return (
    Array.isArray(candidate.ineligibleReasons) &&
    candidate.ineligibleReasons.includes('phrase-shadow')
  );
}

function selectorKey(selector: CandidateSelector): string {
  if ('candidateId' in selector) {
    return `candidateId:${selector.candidateId}`;
  }
  if ('text' in selector) {
    return `text:${selector.text}#${selector.occurrence ?? ''}`;
  }
  return `range:${selector.range.start}-${selector.range.end}`;
}

/**
 * Validate manual override selectors against analyzed candidates.
 *
 * This is the engine's single owner of include safety. It is pure: invalid
 * selectors are omitted from `overrides` and reported in `refusals`. The
 * public engine throws the first refusal (see `overrideRefusal`) so direct
 * callers cannot bypass the rule; the HTTP layer only maps the thrown code.
 */
export function validateOverrides(args: {
  source: string;
  overrides?: ManualOverrides;
  candidates: Candidate[];
  protectedSpans?: ProtectedSpan[];
  normalization?: NormalizationProfile;
  parsed?: ParsedDocument;
  candidateIdAliases?: Map<string, string>;
  /**
   * Stop at the first refusal instead of evaluating every selector. The
   * public engine and the HTTP analyze route throw only the first refusal,
   * so collecting the rest is wasted synchronous work (1000 selectors are
   * allowed). Default false keeps collect-all for callers that need it.
   */
  failFast?: boolean;
}): OverrideValidation {
  const { source, overrides, normalization, candidateIdAliases, failFast = false } = args;
  const includeSelectors = Array.isArray(overrides?.include)
    ? (overrides.include.filter(isRecord) as Array<
        CandidateSelector & { acceptedAnswers?: string[] }
      >)
    : [];
  const excludeSelectors = Array.isArray(overrides?.exclude)
    ? (overrides.exclude.filter(isRecord) as CandidateSelector[])
    : [];
  if (includeSelectors.length === 0 && excludeSelectors.length === 0) {
    return { overrides, refusals: [] };
  }

  const candidates = Array.isArray(args.candidates) ? args.candidates : [];
  let parsed = args.parsed;
  if (!parsed) {
    try {
      parsed = parseMarkdownDocument(source);
    } catch {
      // Unparseable source: validate against the caller's spans with no
      // prose structure, so range selectors refuse as protected instead of
      // crashing the request.
      parsed = {
        sourceMarkdown: source,
        blocks: [],
        textNodes: [],
        protectedSpans: args.protectedSpans ?? [],
        illustrativeSpans: [],
        warnings: [],
        wordCount: 0,
      };
    }
  }
  const protectedSpans = args.protectedSpans ?? parsed.protectedSpans;
  const illustrativeSpans = includeSelectors.some((selector) => 'text' in selector)
    ? parsed.illustrativeSpans
    : [];

  // Precomputed indices keep validation O((S + C) log N) even with 1,000
  // selectors on a 100 KiB source.
  const protectedIndex: RangeIndex = buildRangeIndex(protectedSpans.map((span) => span.range));
  const nonMathProtectedIndex: RangeIndex = buildRangeIndex(
    protectedSpans
      .filter((span) => span.kind !== 'inline-math' && span.kind !== 'display-math')
      .map((span) => span.range),
  );
  const illustrativeIndex: RangeIndex = buildRangeIndex(illustrativeSpans.map((span) => span.range));
  const candidateOverlapsProtectedSpan = (candidate: Candidate): boolean =>
    (candidate.kind === 'math' ? nonMathProtectedIndex : protectedIndex).overlaps(
      candidate.range.start,
      candidate.range.end,
    );

  const nodeLookup: TextNodeLookup = buildTextNodeLookup(parsed.textNodes);
  let cachedSourceTokens: SourceWordToken[] | null = null;
  const getSourceTokens = (): SourceWordToken[] => {
    if (!cachedSourceTokens) cachedSourceTokens = tokenizeSourceWords(source);
    return cachedSourceTokens;
  };
  const nominalRunCache = new Map<ParsedTextNode, SourceRange[]>();
  const nominalRunAt = (range: SourceRange): SourceRange | null => {
    const node = nodeLookup.findContaining(range);
    if (!node) return null;
    let runs = nominalRunCache.get(node);
    if (!runs) {
      const toks = nodeLookup.tokensFor(node);
      runs = [];
      for (const window of enumerateNominalRuns(node, toks)) {
        const first = toks[window.from];
        const last = toks[window.to];
        if (first && last) runs.push({ start: first.start, end: last.end });
      }
      nominalRunCache.set(node, runs);
    }
    for (const run of runs) {
      if (range.start >= run.start && range.end <= run.end) {
        return { start: run.start, end: run.end };
      }
    }
    return null;
  };

  const rangeIsTokenAligned = (range: SourceRange): boolean => {
    const node = nodeLookup.findContaining(range);
    if (!node) return false;
    const tokens = nodeLookup
      .tokensFor(node)
      .filter((tok) => tok.end > range.start && tok.start < range.end);
    if (tokens.length > 0) {
      const first = tokens[0];
      const last = tokens[tokens.length - 1];
      if (first?.start !== range.start) return false;
      // A token may end before its trailing combining mark (NFD `Cafe` + U+0301),
      // so a range ending exactly at the token still splits that grapheme.
      if (last?.end === range.end) return !rangeSplitsGraphemeCluster(source, range);
      // A whole visible word may carry trailing combining marks the tokenizer
      // keeps outside the token (NFD `Cafe` + U+0301). Only a pure mark tail at
      // a grapheme boundary completes the token; spaces or punctuation do not.
      const tail = source.slice(last.end, range.end);
      return /^\p{M}+$/u.test(tail) && !rangeSplitsGraphemeCluster(source, range);
    }
    const surface = source.slice(range.start, range.end);
    if (surface !== surface.trim()) return false;
    return /[\p{L}\p{N}\p{S}]/u.test(surface);
  };

  const rangeHasPredicate = (range: SourceRange): boolean => {
    const node = nodeLookup.findContaining(range);
    if (!node) return false;
    const toks = nodeLookup.tokensFor(node);
    const inside: Array<{ tok: (typeof toks)[number]; index: number }> = [];
    for (let index = 0; index < toks.length; index += 1) {
      const tok = toks[index]!;
      if (tok.start >= range.start && tok.end <= range.end) inside.push({ tok, index });
    }
    const first = inside[0];
    const second = inside[1];
    const last = inside[inside.length - 1];
    // A sentence-initial imperative plus its determiner/object or an adverb
    // (`Open the`, `Open together`) is a clause, not a term. Noun phrases
    // that begin a sentence (`Protein quality control`, `Membrane
    // trafficking`) do not match this shape.
    if (first?.tok.sentenceStart) {
      if (second && isSupportingDeterminer(toks, second.index)) return true;
      if (inside.length > 1 && last && isStopword(last.tok)) return true;
    }
    for (const { tok, index } of inside) {
      if (last && tok === last.tok && hasAgentNounStem(tok.normalized)) {
        continue;
      }
      if (isClausePredicateAt(toks, index)) return true;
    }
    return false;
  };

  const candidateById = new Map<string, Candidate>();
  const candidateByRangeKey = new Map<string, Candidate>();
  const eligibleByStart = new Map<number, Candidate[]>();
  for (const candidate of candidates) {
    if (!candidateById.has(candidate.candidateId)) {
      candidateById.set(candidate.candidateId, candidate);
    }
    const key = rangeKeyOf(candidate.range);
    if (!candidateByRangeKey.has(key)) {
      candidateByRangeKey.set(key, candidate);
    }
    if (
      candidate.eligible &&
      !candidateOverlapsProtectedSpan(candidate) &&
      !illustrativeIndex.overlaps(candidate.range.start, candidate.range.end)
    ) {
      const list = eligibleByStart.get(candidate.range.start);
      if (list) list.push(candidate);
      else eligibleByStart.set(candidate.range.start, [candidate]);
    }
  }

  let surfaceIndex: {
    byExact: Map<string, Candidate[]>;
    byNorm: Map<string, Candidate[]>;
    cache: Map<string, Candidate[]>;
  } | null = null;
  const ensureSurfaceIndex = () => {
    if (surfaceIndex) return surfaceIndex;
    const byExact = new Map<string, Candidate[]>();
    const byNorm = new Map<string, Candidate[]>();
    const push = (map: Map<string, Candidate[]>, key: string, candidate: Candidate) => {
      const list = map.get(key);
      if (list) list.push(candidate);
      else map.set(key, [candidate]);
    };
    for (const candidate of candidates) {
      push(byExact, candidate.surface, candidate);
      const declaredNorm = candidate.normalizedSurface.length > 0 ? candidate.normalizedSurface : null;
      const computedNorm = normalizeSurface(candidate.surface, normalization);
      if (declaredNorm !== null) push(byNorm, declaredNorm, candidate);
      if (computedNorm !== declaredNorm) push(byNorm, computedNorm, candidate);
    }
    surfaceIndex = { byExact, byNorm, cache: new Map() };
    return surfaceIndex;
  };

  const selectorMatches = (selector: CandidateSelector): Candidate[] | null => {
    if ('range' in selector) return null;
    if ('candidateId' in selector) {
      const targetId = candidateIdAliases?.get(selector.candidateId) ?? selector.candidateId;
      const found = candidateById.get(targetId) ?? candidateById.get(selector.candidateId);
      return found ? [found] : [];
    }
    const index = ensureSurfaceIndex();
    let cached = index.cache.get(selector.text);
    if (!cached) {
      const normalizedText = normalizeSurface(selector.text, normalization);
      const exact = index.byExact.get(selector.text);
      const norm = index.byNorm.get(normalizedText);
      const merged = new Set<Candidate>();
      if (exact) for (const candidate of exact) merged.add(candidate);
      if (norm) for (const candidate of norm) merged.add(candidate);
      cached = [...merged].sort(
        (a, b) => a.range.start - b.range.start || a.range.end - b.range.end,
      );
      index.cache.set(selector.text, cached);
    }
    return cached;
  };

  const refusals: OverrideRefusal[] = [];
  const validIncludes: Array<CandidateSelector & { acceptedAnswers?: string[] }> = [];
  const validExcludes: CandidateSelector[] = [];

  const fragmentError = (selector: CandidateSelector): OverrideRefusalError =>
    new OverrideRefusalError(
      'OVERRIDE_FRAGMENT',
      `Manual include selector is part of a longer phrase: ${describeSelector(selector)}. Include the complete term or a range.`,
    );

  const nonNominalError = (selector: CandidateSelector): OverrideRefusalError =>
    new OverrideRefusalError(
      'OVERRIDE_FRAGMENT',
      `Manual include selector is not a complete noun phrase: ${describeSelector(selector)}. Include a complete term or a range.`,
    );

  const outsideSourceError = (selector: CandidateSelector): OverrideRefusalError =>
    new OverrideRefusalError(
      'OVERRIDE_NOT_FOUND',
      `Manual override range is outside the source: ${describeSelector(selector)}.`,
    );

  /** Validate a range against the source and Markdown structure. */
  const requireProseRange = (range: SourceRange, selector: CandidateSelector): void => {
    if (!nodeLookup.findContaining(range)) {
      throw new OverrideRefusalError(
        'PROTECTED_OVERRIDE',
        `Manual override range crosses Markdown structure and cannot be blanked: ${describeSelector(selector)}.`,
      );
    }
    if (!rangeIsTokenAligned(range)) {
      throw nonNominalError(selector);
    }
    if (rangeHasPredicate(range)) {
      throw nonNominalError(selector);
    }
  };

  /** A function word, or a phrase made only of function words, is never a
   * complete answer. This runs only after whole-term upgrades, so
   * `part of the universe` stays includable while `of`, `during` and `of the`
   * do not. */
  const isFunctionWordRange = (range: SourceRange): boolean => {
    const node = nodeLookup.findContaining(range);
    if (!node) return false;
    const covered = nodeLookup
      .tokensFor(node)
      .filter((tok) => tok.end > range.start && tok.start < range.end);
    return covered.length > 0 && covered.every((tok) => isBareFunctionWord(tok));
  };

  /** One include-safety rule for every selector form. */
  const rejectUnsafeInclude = (range: SourceRange, selector: CandidateSelector): void => {
    // A symbol span may be blanked whole, but never as one code point of a
    // ZWJ sequence or half of a flag: that renders a partial glyph in the
    // exercise. Word-bearing ranges are covered by token alignment instead.
    const surface = source.slice(range.start, range.end);
    if (!/[\p{L}\p{N}]/u.test(surface) && rangeSplitsGraphemeCluster(source, range)) {
      throw nonNominalError(selector);
    }
    if (rangeHasPredicate(range)) {
      throw nonNominalError(selector);
    }
    if (isFunctionWordRange(range)) {
      throw nonNominalError(selector);
    }
    if (!isSingleWordSurface(source.slice(range.start, range.end))) {
      return;
    }
    const run = nominalRunAt(range);
    if (run && (run.start < range.start || run.end > range.end)) {
      throw fragmentError(selector);
    }
    if (
      isFragmentRange(source, range, getSourceTokens()) &&
      !rangeIsClauseSubject(parsed, source, range, nodeLookup)
    ) {
      throw fragmentError(selector);
    }
  };

  /** A selector inside a nominal run must be upgraded to the complete run when
   * that whole term is an eligible candidate, or rejected. It must never be
   * silently emitted as a prefix, tail or interior slice. */
  const nodeWordTokensCache = new Map<ParsedTextNode, SourceWordToken[]>();
  const upgradedFragment = (range: SourceRange, selector: CandidateSelector): string | null => {
    const run = nominalRunAt(range);
    const contentNode = nodeLookup.findContaining(range);
    let contentRun: SourceRange | null = null;
    if (contentNode) {
      let nodeWordTokens = nodeWordTokensCache.get(contentNode);
      if (!nodeWordTokens) {
        nodeWordTokens = tokenizeSourceWords(contentNode.text);
        nodeWordTokensCache.set(contentNode, nodeWordTokens);
      }
      contentRun = contentWordRunAt(
        contentNode.text,
        {
          start: range.start - contentNode.range.start,
          end: range.end - contentNode.range.start,
        },
        nodeWordTokens,
      );
    }
    const contentStart = contentRun ? contentNode!.range.start + contentRun.start : null;
    if (!run) {
      if (contentStart !== null && contentStart < range.start) {
        throw fragmentError(selector);
      }
      return null;
    }
    // One-word fragments keep the dedicated reject path above; upgrading a
    // bare head to a multiword term would change the user's explicit intent.
    if (isSingleWordText(source.slice(range.start, range.end))) {
      return null;
    }
    const runEligible = eligibleByStart.get(run.start) ?? [];
    const full = runEligible.find((candidate) => candidate.range.end === run.end);
    // A strict prefix whose run stops before a third-person-looking head is
    // ambiguous with a longer compound (`Sodium dependent glucose |
    // transporters`). Upgrade to a longer blankable term when one exists;
    // otherwise refuse the prefix.
    if (full && range.start === run.start && range.end < run.end) {
      const node = nodeLookup.findContaining(run);
      if (node) {
        const toks = nodeLookup.tokensFor(node);
        const firstIndex = toks.findIndex((tok) => tok.start === run.start);
        const determinerLed =
          firstIndex > 0 &&
          /^\s+$/.test(source.slice(toks[firstIndex - 1]?.end ?? run.start, run.start)) &&
          isSupportingDeterminer(toks, firstIndex - 1);
        const lastIndex = toks.findIndex((tok) => tok.end === run.end);
        const afterRun = lastIndex >= 0 ? toks[lastIndex + 1] : undefined;
        const adjacent =
          afterRun !== undefined && /^\s+$/.test(source.slice(run.end, afterRun.start));
        if (adjacent && !determinerLed && isThirdPersonLike(afterRun)) {
          const extended = runEligible
            .filter((candidate) => candidate.range.end > run.end)
            .sort((a, b) => a.range.end - b.range.end)[0];
          if (extended) {
            return extended.candidateId;
          }
          throw fragmentError(selector);
        }
      }
    }
    if (full) {
      // Only a selector that starts the run is a prefix. A selector that
      // starts later is the tail or an interior slice of this term; never
      // widen the user's include into a different phrase.
      if (range.start === run.start) {
        return full.candidateId;
      }
      throw fragmentError(selector);
    }
    // A tail or interior slice of a longer run cannot become a term by
    // verbatim include. Only a prefix may still resolve as an uncatalogued
    // phrase such as `protein quality control`. Reject this before looking
    // for a containing candidate: a tail is not a valid selector merely
    // because some longer term exists elsewhere in the run.
    const leftEdge = contentStart === null ? run.start : Math.min(run.start, contentStart);
    if (range.start > leftEdge) {
      throw fragmentError(selector);
    }
    // A proven term can start at the selector but continue past it
    // (`Ribosomal protein gene` for `Ribosomal protein`). Upgrade to the
    // shortest such term so the blank is complete. A candidate that starts
    // *before* the selector is not an upgrade: the selector is its tail or
    // interior slice, which must never be emitted as the blank.
    const containing = (eligibleByStart.get(range.start) ?? [])
      .filter((candidate) => candidate.range.end > range.end)
      .sort(
        (a, b) =>
          a.range.end - a.range.start - (b.range.end - b.range.start) ||
          a.range.start - b.range.start,
      )[0];
    if (containing) {
      return containing.candidateId;
    }
    // A capitalised multiword prefix of a longer run is a named compound
    // (`Ribosomal protein` in `Ribosomal protein gene`), not a complete term.
    const surface = source.slice(range.start, range.end).trim();
    const words = surface.split(/\s+/);
    if (words.length > 1 && /^\p{Lu}/u.test(words[0] ?? '')) {
      throw fragmentError(selector);
    }
    // A multiword selector ending in a bare modifier (`Hypoxia inducible`,
    // `mitochondrial outer`) is never a complete term.
    const node = nodeLookup.findContaining(range);
    if (node) {
      const toks = nodeLookup.tokensFor(node);
      let last = -1;
      for (let i = 0; i < toks.length; i += 1) {
        const tok = toks[i];
        if (tok && tok.start >= range.start && tok.end <= range.end) last = i;
      }
      if (last >= 0 && isModifierToken(toks, last)) {
        throw fragmentError(selector);
      }
    }
    return null;
  };

  const recordRefusal = (error: unknown, selector: CandidateSelector): void => {
    if (error instanceof OverrideRefusalError) {
      refusals.push({ code: error.code, detail: error.message, selector });
      return;
    }
    throw error;
  };

  // Exact include/exclude repeats are a conflict before either selector is
  // resolved semantically. Preserve that precedence for the server mapping.
  const excludedKeys = new Set(excludeSelectors.map(selectorKey));
  for (const selector of includeSelectors) {
    if (excludedKeys.has(selectorKey(selector))) {
      refusals.push({
        code: 'OVERRIDE_CONFLICT',
        detail: 'The same candidate is both included and excluded by manual overrides.',
        selector,
      });
    }
  }

  if (failFast && refusals.length > 0) {
    return { overrides: undefined, refusals };
  }

  const excludedIds = new Set<string>();
  const excludedRangeSelectors: SourceRange[] = [];
  const seenValidExcludes = new Set<string>();
  for (const selector of excludeSelectors) {
    const key = selectorKey(selector);
    if (seenValidExcludes.has(key)) {
      validExcludes.push(selector);
      continue;
    }
    try {
      if ('range' in selector) {
        const range = validSourceRange(selector.range, source);
        if (!range) throw outsideSourceError(selector);
        if (!nodeLookup.findContaining(range)) {
          throw new OverrideRefusalError(
            'PROTECTED_OVERRIDE',
            `Manual override range crosses Markdown structure and cannot be blanked: ${describeSelector(selector)}.`,
          );
        }
        excludedRangeSelectors.push(range);
        seenValidExcludes.add(key);
        validExcludes.push(selector);
        continue;
      }
      const matches = selectorMatches(selector) ?? [];
      const picks =
        'text' in selector && selector.occurrence !== undefined
          ? (matches[selector.occurrence] ? [matches[selector.occurrence]] : [])
          : matches;
      if (picks.length === 0) {
        if ('text' in selector) {
          const occurrence = selector.occurrence ?? 0;
          const hit = nthSourceOccurrence(source, selector.text, occurrence);
          if (hit) {
            if (protectedIndex.overlaps(hit.start, hit.end)) {
              throw new OverrideRefusalError(
                'PROTECTED_OVERRIDE',
                'Manual override targets a protected span and cannot be blanked.',
              );
            }
            seenValidExcludes.add(key);
            validExcludes.push(selector);
            continue;
          }
        }
        throw new OverrideRefusalError(
          'OVERRIDE_NOT_FOUND',
          `Manual override selector was not found: ${describeSelector(selector)}.`,
        );
      }
      for (const pick of picks) {
        excludedIds.add(pick.candidateId);
      }
      seenValidExcludes.add(key);
      validExcludes.push(selector);
    } catch (error) {
      recordRefusal(error, selector);
      if (failFast && refusals.length > 0) {
        return { overrides: undefined, refusals };
      }
    }
  }

  if (excludedRangeSelectors.length > 0) {
    const excludedRangeIndex = buildRangeIndex(excludedRangeSelectors);
    for (const candidate of candidates) {
      if (excludedRangeIndex.overlaps(candidate.range.start, candidate.range.end)) {
        excludedIds.add(candidate.candidateId);
      }
    }
  }

  const includedIds = new Set<string>();
  for (const selector of includeSelectors) {
    try {
      if ('range' in selector) {
        const range = validSourceRange(selector.range, source);
        if (!range) throw outsideSourceError(selector);
        const exact = candidateByRangeKey.get(rangeKeyOf(range));
        if (exact) {
          if (candidateOverlapsProtectedSpan(exact)) {
            throw new OverrideRefusalError(
              'PROTECTED_OVERRIDE',
              'Manual override targets a protected span and cannot be blanked.',
            );
          }
          rejectUnsafeInclude(range, selector);
          const upgraded = upgradedFragment(range, selector);
          if (upgraded) {
            includedIds.add(upgraded);
            validIncludes.push(canonicalIncludeSelector(selector, upgraded));
            continue;
          }
          if (isPhraseShadowCandidate(exact)) throw fragmentError(selector);
          includedIds.add(exact.candidateId);
          validIncludes.push(selector);
        } else {
          if (protectedIndex.overlaps(range.start, range.end)) {
            throw new OverrideRefusalError(
              'PROTECTED_OVERRIDE',
              'Manual override targets a protected span and cannot be blanked.',
            );
          }
          requireProseRange(range, selector);
          rejectUnsafeInclude(range, selector);
          const upgraded = upgradedFragment(range, selector);
          if (upgraded) {
            includedIds.add(upgraded);
            validIncludes.push(canonicalIncludeSelector(selector, upgraded));
          } else {
            // Core synthesizes an explicit candidate for a safe prose range.
            validIncludes.push(selector);
          }
        }
        continue;
      }

      const matches = selectorMatches(selector) ?? [];
      const picked =
        'text' in selector && selector.occurrence !== undefined
          ? matches[selector.occurrence]
          : matches[0];
      if (!picked) {
        if (
          'text' in selector &&
          protectedSpans.some((span) => span.raw.includes(selector.text))
        ) {
          throw new OverrideRefusalError(
            'PROTECTED_OVERRIDE',
            'Manual override targets a protected span and cannot be blanked.',
          );
        }
        if ('text' in selector) {
          const occurrence = selector.occurrence ?? 0;
          const hit = nthSourceOccurrence(source, selector.text, occurrence);
          if (hit) {
            if (protectedIndex.overlaps(hit.start, hit.end)) {
              throw new OverrideRefusalError(
                'PROTECTED_OVERRIDE',
                'Manual override targets a protected span and cannot be blanked.',
              );
            }
            if (illustrativeIndex.overlaps(hit.start, hit.end)) {
              // Preserve it so the core records MANUAL_OVERRIDE_REJECTED.
              validIncludes.push(selector);
              continue;
            }
            requireProseRange(hit, selector);
            rejectUnsafeInclude(hit, selector);
            const upgraded = upgradedFragment(hit, selector);
            if (upgraded) {
              includedIds.add(upgraded);
              validIncludes.push(canonicalIncludeSelector(selector, upgraded));
            } else {
              // Core synthesizes an explicit candidate for a verbatim prose
              // occurrence that extraction did not catalogue.
              validIncludes.push(selector);
            }
            continue;
          }
        }
        throw new OverrideRefusalError(
          'OVERRIDE_NOT_FOUND',
          `Manual override selector was not found: ${describeSelector(selector)}.`,
        );
      }
      if (candidateOverlapsProtectedSpan(picked)) {
        throw new OverrideRefusalError(
          'PROTECTED_OVERRIDE',
          'Manual override targets a protected span and cannot be blanked.',
        );
      }
      if (illustrativeIndex.overlaps(picked.range.start, picked.range.end)) {
        validIncludes.push(selector);
        continue;
      }
      rejectUnsafeInclude(picked.range, selector);
      const upgraded = upgradedFragment(picked.range, selector);
      if (upgraded) {
        includedIds.add(upgraded);
        validIncludes.push(canonicalIncludeSelector(selector, upgraded));
        continue;
      }
      if (isPhraseShadowCandidate(picked)) throw fragmentError(selector);
      includedIds.add(picked.candidateId);
      validIncludes.push(selector);
    } catch (error) {
      recordRefusal(error, selector);
      if (failFast && refusals.length > 0) {
        return { overrides: undefined, refusals };
      }
    }
  }

  for (const candidateId of includedIds) {
    if (excludedIds.has(candidateId)) {
      const alreadyRecorded = refusals.some(
        (refusal) =>
          refusal.code === 'OVERRIDE_CONFLICT' &&
          refusal.detail ===
            'The same candidate is both included and excluded by manual overrides.',
      );
      if (!alreadyRecorded) {
        refusals.push({
          code: 'OVERRIDE_CONFLICT',
          detail: 'The same candidate is both included and excluded by manual overrides.',
        });
      }
    }
  }

  return {
    overrides: {
      ...(overrides ?? {}),
      ...(overrides?.include !== undefined ? { include: validIncludes } : {}),
      ...(overrides?.exclude !== undefined ? { exclude: validExcludes } : {}),
    },
    refusals,
  };
}

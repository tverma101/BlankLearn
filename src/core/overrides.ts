import { ALGORITHM_VERSION, MAX_OVERRIDES_PER_LIST } from './constants.js';
import type { ParsedDocument, ParsedTextNode } from './internal.js';
import type {
  Candidate,
  CandidateSelector,
  ClozeWarning,
  GenerationInput,
  NormalizationProfile,
  SourceRange,
} from './types.js';
import { candidateIdFor } from './hash.js';
import {
  candidateIdOf,
  candidateRangeKey,
  isRecord,
  normalizeSurface,
} from './candidate-utils.js';
import { buildRangeIndex, rangeKeyOf, rangesOverlap, validSourceRange, type RangeIndex } from './ranges.js';
import { tokenizeNode } from './candidates.js';
import {
  STOPWORDS,
  isBareFunctionWordSurface,
  isClausePredicateAt,
  isStopword,
  isSupportingDeterminer,
} from './term-proof.js';

const EXPLICIT_SCORE = 1_000_000_000;

/** A token in the raw source, used to find the phrase a selector sits in. */
export type SourceWordToken = { start: number; end: number; lower: string };

const SOURCE_WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}\p{M}+\u2019'._°µ-]*/gu;

/**
 * Return every non-whitespace word token in the source. The tokenizer is
 * intentionally local to override resolution: it never decides eligibility,
 * it only finds the surrounding phrase so a one-word include cannot be
 * emitted as a fragment.
 */
export function tokenizeSourceWords(source: string): SourceWordToken[] {
  const tokens: SourceWordToken[] = [];
  SOURCE_WORD_RE.lastIndex = 0;
  for (const match of source.matchAll(SOURCE_WORD_RE)) {
    const raw = match[0];
    if (!raw || match.index === undefined) continue;
    // The token grammar admits `.` for decimals and abbreviations, but a
    // sentence-final period belongs to the sentence. Without this trim a
    // token such as `300°C.` would join the next sentence into one run.
    let end = match.index + raw.length;
    while (end > match.index && source[end - 1] === '.') end -= 1;
    if (end === match.index) continue;
    tokens.push({
      start: match.index,
      end,
      lower: source.slice(match.index, end).toLowerCase(),
    });
  }
  return tokens;
}

/**
 * Sorted text-node index with prefix-max ends so containment queries stay
 * O(log N) on disjoint nodes and still find exact matches if synthetic inputs
 * overlap. Also caches per-node `tokenizeNode` results.
 */
export type NodeTokens = ReturnType<typeof tokenizeNode>;

export type TextNodeLookup = {
  findContaining(range: SourceRange): ParsedTextNode | null;
  tokensFor(node: ParsedTextNode): NodeTokens;
};

export function buildTextNodeLookup(textNodes: readonly ParsedTextNode[]): TextNodeLookup {
  const sorted = [...textNodes].sort(
    (a, b) => a.range.start - b.range.start || b.range.end - a.range.end,
  );
  const prefixMaxEnd = new Array<number>(sorted.length);
  let runningMax = -1;
  for (let i = 0; i < sorted.length; i += 1) {
    const end = sorted[i]!.range.end;
    if (end > runningMax) runningMax = end;
    prefixMaxEnd[i] = runningMax;
  }
  const tokenCache = new Map<ParsedTextNode, NodeTokens>();
  return {
    findContaining(range: SourceRange): ParsedTextNode | null {
      // Last node whose start <= range.start.
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (sorted[mid]!.range.start <= range.start) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo - 1; i >= 0; i -= 1) {
        if (prefixMaxEnd[i]! < range.end) break;
        const node = sorted[i]!;
        if (range.start >= node.range.start && range.end <= node.range.end) {
          return node;
        }
      }
      return null;
    },
    tokensFor(node: ParsedTextNode): NodeTokens {
      let cached = tokenCache.get(node);
      if (!cached) {
        cached = tokenizeNode(node);
        tokenCache.set(node, cached);
      }
      return cached;
    },
  };
}

/**
 * The maximal run of adjacent, non-stopword tokens containing `range`.
 * Punctuation or a stopword ends the run, so `part of the universe` yields
 * `part` while `protein quality control system` yields all four words.
 *
 * This is a boundary helper for override intent, not a term proof: it only
 * answers whether a selector is one word of a longer phrase.
 */
export function contentWordRunAt(
  source: string,
  range: SourceRange,
  precomputedTokens?: readonly SourceWordToken[],
): SourceRange | null {
  const tokens = precomputedTokens ?? tokenizeSourceWords(source);
  if (tokens.length === 0) return null;
  // Tokens are non-overlapping and strictly sorted by start/end. Binary-search
  // the first token with token.end > range.start instead of scanning all tokens.
  let lo = 0;
  let hi = tokens.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (tokens[mid]!.end <= range.start) lo = mid + 1;
    else hi = mid;
  }
  if (lo >= tokens.length || tokens[lo]!.start >= range.end) return null;
  let first = lo;
  let last = lo;
  while (last + 1 < tokens.length && tokens[last + 1]!.start < range.end) {
    last += 1;
  }
  const isContent = (token: SourceWordToken): boolean => !STOPWORDS.has(token.lower);
  const joins = (left: SourceWordToken, right: SourceWordToken): boolean =>
    /^\s*$/.test(source.slice(left.end, right.start));
  while (
    first > 0 &&
    isContent(tokens[first - 1] as SourceWordToken) &&
    joins(tokens[first - 1] as SourceWordToken, tokens[first] as SourceWordToken)
  ) {
    first -= 1;
  }
  while (
    last < tokens.length - 1 &&
    isContent(tokens[last + 1] as SourceWordToken) &&
    joins(tokens[last] as SourceWordToken, tokens[last + 1] as SourceWordToken)
  ) {
    last += 1;
  }
  return {
    start: (tokens[first] as SourceWordToken).start,
    end: (tokens[last] as SourceWordToken).end,
  };
}

/** True when `range` is a strict sub-span of a longer content-word run. */
export function isFragmentRange(
  source: string,
  range: SourceRange,
  precomputedTokens?: readonly SourceWordToken[],
): boolean {
  const run = contentWordRunAt(source, range, precomputedTokens);
  if (!run) return false;
  return run.start < range.start || run.end > range.end;
}

/** A visible word or phrase followed by a proven clause predicate is the
 * subject of that clause, not a truncated phrase: `Coffee serves energy` must
 * not make `Coffee` a fragment of `Coffee serves`. The span must start the
 * clause, or follow a determiner or stopword, so a tail such as `test` in
 * `Ames test detects` is still a fragment of the compound subject. */
export function rangeIsClauseSubject(
  parsed: ParsedDocument,
  source: string,
  range: SourceRange,
  nodeLookup?: TextNodeLookup,
): boolean {
  const node = nodeLookup
    ? nodeLookup.findContaining(range)
    : parsed.textNodes.find((entry) => range.start >= entry.range.start && range.end <= entry.range.end) ?? null;
  if (!node) return false;
  const toks = nodeLookup ? nodeLookup.tokensFor(node) : tokenizeNode(node);
  let firstIndex = -1;
  let lastIndex = -1;
  for (let i = 0; i < toks.length; i += 1) {
    const tok = toks[i];
    if (tok !== undefined && tok.start >= range.start && tok.end <= range.end) {
      if (firstIndex < 0) firstIndex = i;
      lastIndex = i;
    }
  }
  const first = toks[firstIndex];
  const last = toks[lastIndex];
  const next = toks[lastIndex + 1];
  if (first === undefined || last === undefined || next === undefined) return false;
  if (next.start <= range.end) return false;
  if (!/^\s+$/u.test(source.slice(range.end, next.start))) return false;
  if (!isClausePredicateAt(toks, lastIndex + 1)) return false;
  // `membrane proteins anchor the ...`: the selected word modifies a plural
  // compound subject, and the following predicate belongs to that subject.
  // `Café serves coffee.` has no predicate after its object, so the subject
  // reading stays. This keeps `membrane` a fragment of `membrane proteins`
  // without a word list.
  const afterNext = toks[lastIndex + 2];
  if (
    afterNext !== undefined &&
    isClausePredicateAt(toks, lastIndex + 2) &&
    toks[lastIndex + 3] !== undefined
  ) {
    return false;
  }
  // A multiword subject starts at its first token: `Electron transport
  // chains` is sentence-initial even though its last token is not. The
  // earlier single-token check looked only at the token before the last one,
  // so any multiword subject was treated as a fragment.
  const beforeFirst = firstIndex > 0 ? toks[firstIndex - 1] : undefined;
  return (
    beforeFirst === undefined ||
    first.sentenceStart ||
    isSupportingDeterminer(toks, firstIndex - 1) ||
    isStopword(beforeFirst)
  );
}

/** True for a selector surface that is exactly one word token. */
export function isSingleWordSurface(text: string): boolean {
  return /^\s*[\p{L}\p{N}][\p{L}\p{N}\p{M}+\u2019'._°µ-]*\s*$/u.test(text);
}

/** Occurrences of selector text in parsed prose text nodes, in source order. */
export function findTextOccurrences(parsed: ParsedDocument, text: string, limit?: number): SourceRange[] {
  const hits: SourceRange[] = [];
  if (text.length === 0) return hits;
  for (const node of parsed.textNodes) {
    let from = 0;
    for (;;) {
      const idx = node.text.indexOf(text, from);
      if (idx < 0) break;
      hits.push({
        start: node.range.start + idx,
        end: node.range.start + idx + text.length,
      });
      if (limit !== undefined && hits.length >= limit) {
        hits.sort((a, b) => a.start - b.start);
        return hits;
      }
      from = idx + Math.max(1, text.length);
    }
  }
  hits.sort((a, b) => a.start - b.start);
  return hits;
}

type CandidateLookup = {
  byId: Map<string, Candidate>;
  byRangeKey: Map<string, Candidate>;
  matchSelector(
    selector: CandidateSelector,
    candidateIdAliases?: Map<string, string>,
  ): Candidate[];
  byNormalized(normalizedSurface: string): Candidate[];
};

function buildCandidateLookup(
  source: string,
  candidates: readonly Candidate[],
  normalization: NormalizationProfile | undefined,
): CandidateLookup {
  const byId = new Map<string, Candidate>();
  const byRangeKey = new Map<string, Candidate>();
  let surfaceIndex: {
    byExact: Map<string, Candidate[]>;
    byNorm: Map<string, Candidate[]>;
    textMatchCache: Map<string, Candidate[]>;
  } | null = null;

  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;
    if (typeof candidate.candidateId === 'string' && !byId.has(candidate.candidateId)) {
      byId.set(candidate.candidateId, candidate);
    }
    const range = validSourceRange(candidate.range, source);
    if (range) {
      const key = rangeKeyOf(range);
      if (!byRangeKey.has(key)) byRangeKey.set(key, candidate);
    }
  }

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
      if (!isRecord(candidate)) continue;
      if (typeof candidate.surface === 'string') {
        push(byExact, candidate.surface, candidate);
      }
      const declaredNorm =
        typeof candidate.normalizedSurface === 'string' && candidate.normalizedSurface.length > 0
          ? candidate.normalizedSurface
          : null;
      const computedNorm = normalizeSurface(candidate.surface ?? '', normalization);
      if (declaredNorm !== null) push(byNorm, declaredNorm, candidate);
      if (computedNorm !== declaredNorm) push(byNorm, computedNorm, candidate);
    }
    surfaceIndex = { byExact, byNorm, textMatchCache: new Map() };
    return surfaceIndex;
  };

  return {
    byId,
    byRangeKey,
    byNormalized(normalizedSurface: string): Candidate[] {
      return ensureSurfaceIndex().byNorm.get(normalizedSurface) ?? [];
    },
    matchSelector(
      selector: CandidateSelector,
      candidateIdAliases?: Map<string, string>,
    ): Candidate[] {
      const byIdKey = (selector as { candidateId?: unknown }).candidateId;
      if (typeof byIdKey === 'string') {
        const targetId = candidateIdAliases?.get(byIdKey) ?? byIdKey;
        const found = byId.get(targetId) ?? byId.get(byIdKey);
        return found ? [found] : [];
      }
      const text = (selector as { text?: unknown }).text;
      if (typeof text !== 'string') return [];
      const index = ensureSurfaceIndex();
      let matches = index.textMatchCache.get(text);
      if (!matches) {
        const normalizedText = normalizeSurface(text, normalization);
        const exact = index.byExact.get(text);
        const norm = index.byNorm.get(normalizedText);
        if (!exact && !norm) {
          matches = [];
        } else if (exact && !norm) {
          matches = [...exact].sort((a, b) => (a.range?.start ?? 0) - (b.range?.start ?? 0));
        } else if (!exact && norm) {
          matches = [...norm].sort((a, b) => (a.range?.start ?? 0) - (b.range?.start ?? 0));
        } else {
          const merged = new Set<Candidate>();
          for (const candidate of exact!) merged.add(candidate);
          for (const candidate of norm!) merged.add(candidate);
          matches = [...merged].sort((a, b) => (a.range?.start ?? 0) - (b.range?.start ?? 0));
        }
        index.textMatchCache.set(text, matches);
      }
      const occurrence = (selector as { occurrence?: unknown }).occurrence;
      if (typeof occurrence === 'number' && Number.isFinite(occurrence)) {
        const idx = Math.floor(occurrence);
        const picked = idx >= 0 ? matches[idx] : undefined;
        return picked ? [picked] : [];
      }
      return matches;
    },
  };
}

export type ResolvedOverrides = {
  forced: Candidate[];
  forcedRangeKeys: Set<string>;
  forcedAliases: Map<string, string[]>;
  excludedIds: Set<string>;
  excludedRanges: SourceRange[];
};

/**
 * Resolve include/exclude selectors exactly once per generation path.
 *
 * Excludes win every conflict. Includes may name an extracted candidate or
 * synthesize an explicit candidate from a safe prose range. This module only
 * resolves selector intent; structural safety and final caps stay with the
 * selector/final-selection stages.
 */
export function resolveOverrides(args: {
  source: string;
  parsed: ParsedDocument;
  candidates: Candidate[];
  overrides?: GenerationInput['overrides'];
  normalization?: NormalizationProfile;
  warnings: ClozeWarning[];
  candidateIdAliases?: Map<string, string>;
}): ResolvedOverrides {
  const { source, parsed, candidates, normalization, warnings } = args;
  const excludeList = takeSelectors(args.overrides?.exclude);
  const includeList = takeSelectors(args.overrides?.include);
  const excludedIds = new Set<string>();
  const excludedRanges: SourceRange[] = [];
  const forced: Candidate[] = [];
  const forcedRangeKeys = new Set<string>();
  const forcedAliases = new Map<string, string[]>();

  if (excludeList.length === 0 && includeList.length === 0) {
    return { forced, forcedRangeKeys, forcedAliases, excludedIds, excludedRanges };
  }

  let cachedSourceTokens: SourceWordToken[] | null = null;
  const getSourceTokens = (): SourceWordToken[] => {
    if (!cachedSourceTokens) cachedSourceTokens = tokenizeSourceWords(source);
    return cachedSourceTokens;
  };
  const nodeLookup = buildTextNodeLookup(parsed.textNodes);
  const candidateLookup = buildCandidateLookup(source, candidates, normalization);
  const protectedIndex = buildRangeIndex(parsed.protectedSpans.map((span) => span.range));
  const illustrativeIndex = buildRangeIndex(
    (parsed.illustrativeSpans ?? []).map((span) => span.range),
  );
  const tableHeaderBlockIds = new Set(
    parsed.blocks
      .filter((block) => block.type === 'table-cell' && block.isTableHeader)
      .map((block) => block.blockId),
  );

  const recordAliases = (candidate: Candidate, selector: CandidateSelector): void => {
    const accepted = (selector as { acceptedAnswers?: unknown }).acceptedAnswers;
    if (!Array.isArray(accepted)) return;
    const aliases = accepted.filter(
      (entry): entry is string => typeof entry === 'string' && entry.length > 0,
    );
    if (aliases.length === 0) return;
    for (const key of [candidateIdOf(candidate, source), candidateRangeKey(candidate, source)]) {
      if (!key) continue;
      const existing = forcedAliases.get(key) ?? [];
      forcedAliases.set(key, [...existing, ...aliases]);
    }
  };

  const addForced = (candidate: Candidate): void => {
    const range = validSourceRange(candidate.range, source);
    if (!range) return;
    const key = rangeKeyOf(range);
    if (!forcedRangeKeys.has(key)) {
      forcedRangeKeys.add(key);
      forced.push({ ...candidate, range });
    }
  };

  /**
   * A manual include is honored only when it is a legitimate recall target.
   * Illustrative examples are preserved verbatim even when a selector names
   * them; the rejection is reported so the caller knows the include was not
   * silently applied.
   */
  const applyInclude = (candidate: Candidate, selector: CandidateSelector): boolean => {
    const range = validSourceRange(candidate.range, source);
    if (!range) return false;
    if (illustrativeIndex.overlaps(range.start, range.end)) {
      warnings.push({
        code: 'MANUAL_OVERRIDE_REJECTED',
        message: 'Manual include override targets illustrative example content and was ignored.',
        range,
      });
      return false;
    }
    if (tableHeaderBlockIds.has(candidate.blockId)) {
      warnings.push({
        code: 'MANUAL_OVERRIDE_REJECTED',
        message: 'Manual include override targets a structural table header and was ignored.',
        range,
      });
      return false;
    }
    const reasons = Array.isArray(candidate.ineligibleReasons) ? candidate.ineligibleReasons : [];
    if (reasons.includes('phrase-shadow')) {
      warnings.push({
        code: 'MANUAL_OVERRIDE_REJECTED',
        message: 'Manual include override targets the head of a multiword term and was ignored.',
        range,
      });
      return false;
    }
    if (isBareFunctionWordSurface(candidate.surface)) {
      warnings.push({
        code: 'MANUAL_OVERRIDE_REJECTED',
        message:
          'Manual include override targets a bare function word; include a complete term instead.',
        range,
      });
      return false;
    }
    const selectorText = (selector as { text?: unknown }).text;
    const isRangeSelector = !('text' in selector) && !('candidateId' in selector);
    const oneWordSelector =
      (typeof selectorText === 'string' &&
        selectorText.trim().split(/\s+/).length === 1) ||
      (isRangeSelector && isSingleWordSurface(source.slice(range.start, range.end)));
    if (
      oneWordSelector &&
      isFragmentRange(source, range, getSourceTokens()) &&
      !rangeIsClauseSubject(parsed, source, range, nodeLookup)
    ) {
      warnings.push({
        code: 'MANUAL_OVERRIDE_REJECTED',
        message:
          'Manual include override targets one word of a longer phrase; include the whole phrase or a range.',
        range,
      });
      return false;
    }
    addForced(candidate);
    recordAliases(candidate, selector);
    warnings.push({
      code: 'MANUAL_OVERRIDE_APPLIED',
      message: 'Manual include override applied.',
      range,
    });
    return true;
  };

  // Excludes first so they win every conflict. Collect excluded ranges in
  // O(S * log T) and scan candidates once via a RangeIndex instead of nested
  // O(S * M * C) candidate loops.
  const seenExcludeSelectors = new Set<string>();
  const excludedRangeKeys = new Set<string>();
  const addExcludedRange = (range: SourceRange): void => {
    const key = rangeKeyOf(range);
    if (!excludedRangeKeys.has(key)) {
      excludedRangeKeys.add(key);
      excludedRanges.push(range);
    }
  };

  for (const selector of excludeList) {
    const rangeSelector = rangeOfSelector(selector, source);
    if (rangeSelector) {
      const selKey = `range:${rangeSelector.start}:${rangeSelector.end}`;
      if (seenExcludeSelectors.has(selKey)) continue;
      seenExcludeSelectors.add(selKey);
      addExcludedRange(rangeSelector);
      warnings.push({
        code: 'MANUAL_OVERRIDE_APPLIED',
        message: 'Manual exclude override applied.',
        range: rangeSelector,
      });
      continue;
    }
    const byIdKey = (selector as { candidateId?: unknown }).candidateId;
    const textVal = (selector as { text?: unknown }).text;
    const occVal = (selector as { occurrence?: unknown }).occurrence;
    const selKey =
      typeof byIdKey === 'string'
        ? `id:${byIdKey}`
        : typeof textVal === 'string'
          ? `text:${textVal}#${typeof occVal === 'number' && Number.isFinite(occVal) ? Math.floor(occVal) : ''}`
          : '';
    if (selKey && seenExcludeSelectors.has(selKey)) continue;
    if (selKey) seenExcludeSelectors.add(selKey);

    const matches = candidateLookup.matchSelector(selector, args.candidateIdAliases);
    if (matches.length === 0) {
      if (typeof textVal === 'string' && textVal.length > 0) {
        const hasOccurrence = typeof occVal === 'number' && Number.isFinite(occVal);
        const occIndex = hasOccurrence ? Math.floor(occVal) : -1;
        const hits =
          hasOccurrence && occIndex < 0
            ? []
            : findTextOccurrences(parsed, textVal, hasOccurrence ? occIndex + 1 : undefined);
        const selected = hasOccurrence
          ? hits[occIndex]
            ? [hits[occIndex] as SourceRange]
            : []
          : hits;
        if (selected.length > 0) {
          const tokens = getSourceTokens();
          for (const hit of selected) {
            const run = contentWordRunAt(source, hit, tokens) ?? hit;
            addExcludedRange(run);
          }
          warnings.push({
            code: 'MANUAL_OVERRIDE_APPLIED',
            message: 'Manual exclude override applied.',
            range: selected[0],
          });
          continue;
        }
      }
      warnings.push({
        code: 'MANUAL_OVERRIDE_APPLIED',
        message: 'Manual exclude override did not match any candidate; ignored.',
      });
      continue;
    }
    const singleWordSelector =
      typeof textVal === 'string' && textVal.trim().split(/\s+/).length === 1;
    const tokens = singleWordSelector ? getSourceTokens() : undefined;
    for (const match of matches) {
      const range = validSourceRange(match.range, source);
      if (!range) {
        excludedIds.add(candidateIdOf(match, source));
        continue;
      }
      const containing = singleWordSelector
        ? contentWordRunAt(source, range, tokens) ?? range
        : range;
      addExcludedRange(containing);
    }
    warnings.push({
      code: 'MANUAL_OVERRIDE_APPLIED',
      message: 'Manual exclude override applied.',
      range: validSourceRange(matches[0]?.range, source) ?? undefined,
    });
  }

  if (excludedRanges.length > 0) {
    const excludedIndex = buildRangeIndex(excludedRanges);
    for (const candidate of candidates) {
      const candidateRange = validSourceRange(candidate?.range, source);
      if (candidateRange && excludedIndex.overlaps(candidateRange.start, candidateRange.end)) {
        excludedIds.add(candidateIdOf(candidate, source));
      }
    }
  }

  for (const selector of includeList) {
    const rangeSelector = rangeOfSelector(selector, source);
    if (rangeSelector) {
      const exact = candidateLookup.byRangeKey.get(rangeKeyOf(rangeSelector));
      if (exact) {
        applyInclude(exact, selector);
        continue;
      }
      const explicit = buildExplicitCandidate(rangeSelector, {
        source,
        parsed,
        normalization,
        protectedIndex,
        nodeLookup,
        candidateLookup,
      });
      if (explicit) {
        applyInclude(explicit, selector);
      } else {
        warnings.push({
          code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
          message: 'Manual include override covered a protected or unsupported span; ignored.',
          range: rangeSelector,
        });
      }
      continue;
    }
    const matches = candidateLookup.matchSelector(selector, args.candidateIdAliases);
    const match = matches[0];
    if (!match) {
      // No extracted candidate matched: synthesize an explicit candidate
      // from the nth occurrence of the selector text in prose text nodes.
      const textSelector = selector as { text?: unknown; occurrence?: unknown };
      let synthesized = false;
      if (typeof textSelector.text === 'string' && textSelector.text.length > 0) {
        const occurrence =
          typeof textSelector.occurrence === 'number' && Number.isFinite(textSelector.occurrence)
            ? Math.floor(textSelector.occurrence)
            : 0;
        const hits =
          occurrence >= 0 ? findTextOccurrences(parsed, textSelector.text, occurrence + 1) : [];
        const hit = occurrence >= 0 ? hits[occurrence] : undefined;
        const safeHit = hit ? validSourceRange(hit, source) : null;
        if (safeHit) {
          const explicit = buildExplicitCandidate(safeHit, {
            source,
            parsed,
            normalization,
            protectedIndex,
            nodeLookup,
            candidateLookup,
          });
          if (explicit) {
            applyInclude(explicit, selector);
            // Even a rejected illustrative match is a resolvable selector;
            // suppress the unrelated "no candidate matched" warning.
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
    applyInclude(match, selector);
  }

  return {
    forced,
    forcedRangeKeys,
    forcedAliases,
    excludedIds,
    excludedRanges,
  };
}

function takeSelectors(selectors: unknown): CandidateSelector[] {
  if (!Array.isArray(selectors)) return [];
  return selectors.slice(0, MAX_OVERRIDES_PER_LIST).filter(isRecord) as CandidateSelector[];
}

function rangeOfSelector(selector: CandidateSelector, source: string): SourceRange | null {
  const range = (selector as { range?: unknown }).range;
  if (!isRecord(range)) return null;
  return validSourceRange(range, source);
}

function buildExplicitCandidate(
  range: SourceRange,
  args: {
    source: string;
    parsed: ParsedDocument;
    normalization?: NormalizationProfile;
    protectedIndex: RangeIndex;
    nodeLookup: TextNodeLookup;
    candidateLookup: CandidateLookup;
  },
): Candidate | null {
  const { source, parsed, protectedIndex, nodeLookup, candidateLookup } = args;
  const surface = source.slice(range.start, range.end);
  if (surface.trim().length === 0) return null;
  if (protectedIndex.overlaps(range.start, range.end)) return null;
  const node = nodeLookup.findContaining(range);
  if (!node) return null;
  const blockId =
    node.blockId ??
    parsed.blocks.find((block) => range.start >= block.range.start && range.end <= block.range.end)
      ?.blockId ??
    'explicit';
  const normalizedSurface = normalizeSurface(surface, args.normalization);
  const occurrence = candidateLookup
    .byNormalized(normalizedSurface)
    .filter((candidate) => (candidate.range?.start ?? Number.POSITIVE_INFINITY) < range.start)
    .length;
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

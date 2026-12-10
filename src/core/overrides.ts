import { ALGORITHM_VERSION, MAX_OVERRIDES_PER_LIST } from './constants.js';
import type { ParsedDocument } from './internal.js';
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
import { buildRangeIndex, rangeKeyOf, rangesOverlap, validSourceRange } from './ranges.js';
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
type SourceWordToken = { start: number; end: number; lower: string };

const SOURCE_WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}\p{M}+\u2019'._°µ-]*/gu;

/**
 * Return every non-whitespace word token in the source. The tokenizer is
 * intentionally local to override resolution: it never decides eligibility,
 * it only finds the surrounding phrase so a one-word include cannot be
 * emitted as a fragment.
 */
function sourceWordTokens(source: string): SourceWordToken[] {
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
 * The maximal run of adjacent, non-stopword tokens containing `range`.
 * Punctuation or a stopword ends the run, so `part of the universe` yields
 * `part` while `protein quality control system` yields all four words.
 *
 * This is a boundary helper for override intent, not a term proof: it only
 * answers whether a selector is one word of a longer phrase.
 */
export function contentWordRunAt(source: string, range: SourceRange): SourceRange | null {
  const tokens = sourceWordTokens(source);
  if (tokens.length === 0) return null;
  let first = -1;
  let last = -1;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] as SourceWordToken;
    if (token.end > range.start && token.start < range.end) {
      if (first < 0) first = i;
      last = i;
    }
  }
  if (first < 0 || last < 0) return null;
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
export function isFragmentRange(source: string, range: SourceRange): boolean {
  const run = contentWordRunAt(source, range);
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
): boolean {
  for (const node of parsed.textNodes) {
    if (range.start < node.range.start || range.end > node.range.end) continue;
    const toks = tokenizeNode(node);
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
  return false;
}

/** True for a selector surface that is exactly one word token. */
export function isSingleWordSurface(text: string): boolean {
  return /^\s*[\p{L}\p{N}][\p{L}\p{N}\p{M}+\u2019'._°µ-]*\s*$/u.test(text);
}

/** Occurrences of selector text in parsed prose text nodes, in source order. */
export function findTextOccurrences(parsed: ParsedDocument, text: string): SourceRange[] {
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
      from = idx + Math.max(1, text.length);
    }
  }
  hits.sort((a, b) => a.start - b.start);
  return hits;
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
  const excludedIds = new Set<string>();
  const excludedRanges: SourceRange[] = [];
  const forced: Candidate[] = [];
  const forcedRangeKeys = new Set<string>();
  const forcedAliases = new Map<string, string[]>();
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
      isFragmentRange(source, range) &&
      !rangeIsClauseSubject(parsed, source, range)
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

  // Excludes first so they win every conflict.
  for (const selector of takeSelectors(args.overrides?.exclude)) {
    const rangeSelector = rangeOfSelector(selector, source);
    if (rangeSelector) {
      excludedRanges.push(rangeSelector);
      for (const candidate of candidates) {
        const range = validSourceRange(candidate?.range, source);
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
      const text = (selector as { text?: unknown }).text;
      if (typeof text === 'string' && text.length > 0) {
        const occurrence = (selector as { occurrence?: unknown }).occurrence;
        const hits = findTextOccurrences(parsed, text);
        const selected =
          typeof occurrence === 'number' && Number.isFinite(occurrence)
            ? hits[Math.floor(occurrence)]
              ? [hits[Math.floor(occurrence)] as SourceRange]
              : []
            : hits;
        if (selected.length > 0) {
          for (const hit of selected) {
            const run = contentWordRunAt(source, hit) ?? hit;
            excludedRanges.push(run);
            for (const candidate of candidates) {
              const range = validSourceRange(candidate?.range, source);
              if (range && rangesOverlap(range, run)) {
                excludedIds.add(candidateIdOf(candidate, source));
              }
            }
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
    const selectorText = (selector as { text?: unknown }).text;
    const singleWordSelector =
      typeof selectorText === 'string' && selectorText.trim().split(/\s+/).length === 1;
    for (const match of matches) {
      const range = validSourceRange(match.range, source);
      if (!range) {
        excludedIds.add(candidateIdOf(match, source));
        continue;
      }
      const containing = singleWordSelector
        ? contentWordRunAt(source, range) ?? range
        : range;
      excludedRanges.push(containing);
      for (const candidate of candidates) {
        const candidateRange = validSourceRange(candidate?.range, source);
        if (candidateRange && rangesOverlap(candidateRange, containing)) {
          excludedIds.add(candidateIdOf(candidate, source));
        }
      }
    }
    warnings.push({
      code: 'MANUAL_OVERRIDE_APPLIED',
      message: 'Manual exclude override applied.',
      range: validSourceRange(matches[0]?.range, source) ?? undefined,
    });
  }

  for (const selector of takeSelectors(args.overrides?.include)) {
    const rangeSelector = rangeOfSelector(selector, source);
    if (rangeSelector) {
      const exact = candidates.find((candidate) => {
        const range = validSourceRange(candidate?.range, source);
        return range !== null && range.start === rangeSelector.start && range.end === rangeSelector.end;
      });
      if (exact) {
        applyInclude(exact, selector);
        continue;
      }
      const explicit = buildExplicitCandidate(rangeSelector, args);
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
    const matches = findSelectorMatches(selector, candidates, normalization, args.candidateIdAliases);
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
        const hits = findTextOccurrences(parsed, textSelector.text);
        const hit = occurrence >= 0 ? hits[occurrence] : undefined;
        const safeHit = hit ? validSourceRange(hit, source) : null;
        if (safeHit) {
          const explicit = buildExplicitCandidate(safeHit, {
            source,
            parsed,
            candidates,
            normalization,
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

function findSelectorMatches(
  selector: CandidateSelector,
  candidates: Candidate[],
  normalization: NormalizationProfile | undefined,
  candidateIdAliases?: Map<string, string>,
): Candidate[] {
  const byId = (selector as { candidateId?: unknown }).candidateId;
  if (typeof byId === 'string') {
    const targetId = candidateIdAliases?.get(byId) ?? byId;
    const found = candidates.find(
      (candidate) => candidate?.candidateId === targetId || candidate?.candidateId === byId,
    );
    return found ? [found] : [];
  }
  const text = (selector as { text?: unknown }).text;
  if (typeof text !== 'string') return [];
  const normalizedText = normalizeSurface(text, normalization);
  const matches = candidates
    .filter((candidate) => {
      if (!isRecord(candidate)) return false;
      if (candidate.surface === text) return true;
      const normalizedSurface =
        typeof candidate.normalizedSurface === 'string' && candidate.normalizedSurface.length > 0
          ? candidate.normalizedSurface
          : null;
      if (normalizedSurface !== null && normalizedSurface === normalizedText) return true;
      return normalizeSurface(candidate.surface ?? '', normalization) === normalizedText;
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
  },
): Candidate | null {
  const { source, parsed } = args;
  const surface = source.slice(range.start, range.end);
  if (surface.trim().length === 0) return null;
  if (parsed.protectedSpans.some((span) => rangesOverlap(range, span.range))) return null;
  const node = parsed.textNodes.find(
    (entry) => range.start >= entry.range.start && range.end <= entry.range.end,
  );
  if (!node) return null;
  const blockId =
    node.blockId ??
    parsed.blocks.find((block) => range.start >= block.range.start && range.end <= block.range.end)
      ?.blockId ??
    'explicit';
  const normalizedSurface = normalizeSurface(surface, args.normalization);
  const occurrence = args.candidates.filter(
    (candidate) =>
      (candidate.range?.start ?? Number.POSITIVE_INFINITY) < range.start &&
      (candidate.normalizedSurface === normalizedSurface ||
        normalizeSurface(candidate.surface ?? '', args.normalization) === normalizedSurface),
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

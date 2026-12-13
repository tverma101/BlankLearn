import { isRecord, normalizeSurface } from './candidate-utils.js';
import { tokenizeNode } from './candidates.js';
import { parseMarkdownDocument } from './markdown.js';
import {
  contentWordRunAt,
  isFragmentRange,
  isSingleWordSurface,
  rangeIsClauseSubject,
} from './overrides.js';
import { rangeSplitsGraphemeCluster, rangesOverlap, validSourceRange } from './ranges.js';
import {
  enumerateNominalRuns,
  isBareFunctionWord,
  isClausePredicateAt,
  isModifierToken,
  isStopword,
  isSupportingDeterminer,
  isThirdPersonLike,
} from './term-proof.js';
import type { ParsedDocument } from './internal.js';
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

/** Candidates matching a candidateId/text selector, in document order. */
function selectorMatches(
  selector: CandidateSelector,
  candidates: Candidate[],
  profile: NormalizationProfile | undefined,
  candidateIdAliases?: Map<string, string>,
): Candidate[] | null {
  if ('range' in selector) {
    return null;
  }
  if ('candidateId' in selector) {
    const targetId = candidateIdAliases?.get(selector.candidateId) ?? selector.candidateId;
    const found = candidates.find(
      (candidate) =>
        candidate.candidateId === targetId || candidate.candidateId === selector.candidateId,
    );
    return found ? [found] : [];
  }
  const normalizedText = normalizeSurface(selector.text, profile);
  return candidates
    .filter(
      (candidate) =>
        candidate.surface === selector.text ||
        (candidate.normalizedSurface.length > 0 &&
          candidate.normalizedSurface === normalizedText) ||
        normalizeSurface(candidate.surface, profile) === normalizedText,
    )
    .sort((a, b) => a.range.start - b.range.start || a.range.end - b.range.end);
}

function sourceOccurrences(source: string, text: string): SourceRange[] {
  const hits: SourceRange[] = [];
  if (text.length === 0) return hits;
  let from = 0;
  for (;;) {
    const idx = source.indexOf(text, from);
    if (idx < 0) break;
    hits.push({ start: idx, end: idx + text.length });
    from = idx + Math.max(1, text.length);
  }
  return hits;
}

function isSingleWordText(text: string): boolean {
  return text.trim().split(/\s+/).length === 1;
}

/**
 * The complete nominal run containing `range`, if the selector sits inside a
 * longer phrase. The run is the same unit the extractor shadows: an include
 * may name the whole thing, never a prefix, tail or interior slice.
 */
function nominalRunAt(parsed: ParsedDocument, range: SourceRange): SourceRange | null {
  for (const node of parsed.textNodes) {
    if (range.start < node.range.start || range.end > node.range.end) {
      continue;
    }
    const toks = tokenizeNode(node);
    for (const window of enumerateNominalRuns(node, toks)) {
      const first = toks[window.from];
      const last = toks[window.to];
      if (!first || !last) {
        continue;
      }
      if (range.start >= first.start && range.end <= last.end) {
        return { start: first.start, end: last.end };
      }
    }
  }
  return null;
}

/** A plural agent noun (`transporters`) can close a compound term even when
 * the finite-verb proof sees a following base predicate. */
function hasAgentNounStem(word: string): boolean {
  return word.endsWith('s') && !word.endsWith('ss') && /(?:er|or)$/u.test(word.slice(0, -1));
}

/**
 * A blank range must cover whole tokens. Leading or trailing whitespace and
 * sentence punctuation would otherwise become part of the answer (or let a
 * range blank a phrase-shadow head by padding it). A range with no word
 * tokens is allowed only when it is a self-contained symbol span such as an
 * emoji or a math expression.
 */
function rangeIsTokenAligned(parsed: ParsedDocument, source: string, range: SourceRange): boolean {
  const node = parsed.textNodes.find(
    (entry) => range.start >= entry.range.start && range.end <= entry.range.end,
  );
  if (!node) return false;
  const tokens = tokenizeNode(node).filter(
    (tok) => tok.end > range.start && tok.start < range.end,
  );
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
}

/** True when a range contains a clause predicate. Attributive verb forms
 * (`unfolded protein response`) and nominal gerunds (`membrane trafficking`)
 * are not predicates, so uncatalogued noun phrases remain includable. */
function rangeHasPredicate(parsed: ParsedDocument, range: SourceRange): boolean {
  for (const node of parsed.textNodes) {
    if (range.start < node.range.start || range.end > node.range.end) {
      continue;
    }
    const toks = tokenizeNode(node);
    const inside = toks
      .map((tok, index) => ({ tok, index }))
      .filter(({ tok }) => tok.start >= range.start && tok.end <= range.end);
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
  }
  return false;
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

/** A candidate is protected unless it is atomic math on a math span. */
function candidateOverlapsProtectedSpan(
  candidate: Candidate,
  protectedSpans: ProtectedSpan[],
): boolean {
  return protectedSpans.some((span) => {
    if (!rangesOverlap(candidate.range, span.range)) {
      return false;
    }
    const isMathSpan = span.kind === 'inline-math' || span.kind === 'display-math';
    return !(candidate.kind === 'math' && isMathSpan);
  });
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
    if (
      !parsed.textNodes.some(
        (node) => range.start >= node.range.start && range.end <= node.range.end,
      )
    ) {
      throw new OverrideRefusalError(
        'PROTECTED_OVERRIDE',
        `Manual override range crosses Markdown structure and cannot be blanked: ${describeSelector(selector)}.`,
      );
    }
    if (!rangeIsTokenAligned(parsed, source, range)) {
      throw nonNominalError(selector);
    }
    if (rangeHasPredicate(parsed, range)) {
      throw nonNominalError(selector);
    }
  };

  /** A function word, or a phrase made only of function words, is never a
   * complete answer. This runs only after whole-term upgrades, so
   * `part of the universe` stays includable while `of`, `during` and `of the`
   * do not. */
  const isFunctionWordRange = (range: SourceRange): boolean => {
    const node = parsed.textNodes.find(
      (entry) => range.start >= entry.range.start && range.end <= entry.range.end,
    );
    if (!node) return false;
    const covered = tokenizeNode(node).filter(
      (tok) => tok.end > range.start && tok.start < range.end,
    );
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
    if (rangeHasPredicate(parsed, range)) {
      throw nonNominalError(selector);
    }
    if (isFunctionWordRange(range)) {
      throw nonNominalError(selector);
    }
    if (!isSingleWordSurface(source.slice(range.start, range.end))) {
      return;
    }
    const run = nominalRunAt(parsed, range);
    if (run && (run.start < range.start || run.end > range.end)) {
      throw fragmentError(selector);
    }
    if (isFragmentRange(source, range) && !rangeIsClauseSubject(parsed, source, range)) {
      throw fragmentError(selector);
    }
  };

  /** A selector inside a nominal run must be upgraded to the complete run when
   * that whole term is an eligible candidate, or rejected. It must never be
   * silently emitted as a prefix, tail or interior slice. */
  const upgradedFragment = (range: SourceRange, selector: CandidateSelector): string | null => {
    const run = nominalRunAt(parsed, range);
    const contentNode = parsed.textNodes.find(
      (entry) => range.start >= entry.range.start && range.end <= entry.range.end,
    );
    const contentRun = contentNode
      ? contentWordRunAt(contentNode.text, {
          start: range.start - contentNode.range.start,
          end: range.end - contentNode.range.start,
        })
      : null;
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
    const full = candidates.find(
      (candidate) =>
        candidate.range.start === run.start &&
        candidate.range.end === run.end &&
        candidate.eligible &&
        !candidateOverlapsProtectedSpan(candidate, protectedSpans) &&
        !illustrativeSpans.some((span) => rangesOverlap(candidate.range, span.range)),
    );
    // A strict prefix whose run stops before a third-person-looking head is
    // ambiguous with a longer compound (`Sodium dependent glucose |
    // transporters`). Upgrade to a longer blankable term when one exists;
    // otherwise refuse the prefix.
    if (full && range.start === run.start && range.end < run.end) {
      const node = parsed.textNodes.find(
        (entry) => run.start >= entry.range.start && run.end <= entry.range.end,
      );
      if (node) {
        const toks = tokenizeNode(node);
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
          const extended = candidates
            .filter(
              (candidate) =>
                candidate.eligible &&
                candidate.range.start === run.start &&
                candidate.range.end > run.end &&
                !candidateOverlapsProtectedSpan(candidate, protectedSpans) &&
                !illustrativeSpans.some((span) => rangesOverlap(candidate.range, span.range)),
            )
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
    const containing = candidates
      .filter(
        (candidate) =>
          candidate.eligible &&
          candidate.range.start === range.start &&
          candidate.range.end > range.end &&
          !candidateOverlapsProtectedSpan(candidate, protectedSpans) &&
          !illustrativeSpans.some((span) => rangesOverlap(candidate.range, span.range)),
      )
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
    for (const node of parsed.textNodes) {
      if (range.start < node.range.start || range.end > node.range.end) continue;
      const toks = tokenizeNode(node);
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
  for (const selector of excludeSelectors) {
    try {
      if ('range' in selector) {
        const range = validSourceRange(selector.range, source);
        if (!range) throw outsideSourceError(selector);
        if (
          !parsed.textNodes.some(
            (node) => range.start >= node.range.start && range.end <= node.range.end,
          )
        ) {
          throw new OverrideRefusalError(
            'PROTECTED_OVERRIDE',
            `Manual override range crosses Markdown structure and cannot be blanked: ${describeSelector(selector)}.`,
          );
        }
        for (const candidate of candidates) {
          if (rangesOverlap(candidate.range, range)) {
            excludedIds.add(candidate.candidateId);
          }
        }
        validExcludes.push(selector);
        continue;
      }
      const matches = selectorMatches(selector, candidates, normalization, candidateIdAliases) ?? [];
      const picks =
        'text' in selector && selector.occurrence !== undefined
          ? (matches[selector.occurrence] ? [matches[selector.occurrence]] : [])
          : matches;
      if (picks.length === 0) {
        if ('text' in selector) {
          const hits = sourceOccurrences(source, selector.text);
          const occurrence = selector.occurrence ?? 0;
          const hit = hits[occurrence];
          if (hit) {
            if (protectedSpans.some((span) => rangesOverlap(hit, span.range))) {
              throw new OverrideRefusalError(
                'PROTECTED_OVERRIDE',
                'Manual override targets a protected span and cannot be blanked.',
              );
            }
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
      validExcludes.push(selector);
    } catch (error) {
      recordRefusal(error, selector);
      if (failFast && refusals.length > 0) {
        return { overrides: undefined, refusals };
      }
    }
  }

  const includedIds = new Set<string>();
  for (const selector of includeSelectors) {
    try {
      if ('range' in selector) {
        const range = validSourceRange(selector.range, source);
        if (!range) throw outsideSourceError(selector);
        const exact = candidates.find(
          (candidate) =>
            candidate.range.start === range.start && candidate.range.end === range.end,
        );
        if (exact) {
          if (candidateOverlapsProtectedSpan(exact, protectedSpans)) {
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
          if (protectedSpans.some((span) => rangesOverlap(range, span.range))) {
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

      const matches = selectorMatches(selector, candidates, normalization, candidateIdAliases) ?? [];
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
          const hits = sourceOccurrences(source, selector.text);
          const occurrence = selector.occurrence ?? 0;
          const hit = hits[occurrence];
          if (hit) {
            if (protectedSpans.some((span) => rangesOverlap(hit, span.range))) {
              throw new OverrideRefusalError(
                'PROTECTED_OVERRIDE',
                'Manual override targets a protected span and cannot be blanked.',
              );
            }
            if (illustrativeSpans.some((span) => rangesOverlap(hit, span.range))) {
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
      if (candidateOverlapsProtectedSpan(picked, protectedSpans)) {
        throw new OverrideRefusalError(
          'PROTECTED_OVERRIDE',
          'Manual override targets a protected span and cannot be blanked.',
        );
      }
      if (illustrativeSpans.some((span) => rangesOverlap(picked.range, span.range))) {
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

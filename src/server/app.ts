import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest
} from 'fastify';
import cors from '@fastify/cors';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ALGORITHM_VERSION,
  analyzeCandidates,
  generateCloze,
  gradeAnswers
} from '../core/index.js';
import { normalizeSurface } from '../core/candidate-utils.js';
import { tokenizeNode } from '../core/candidates.js';
import { parseMarkdownDocument } from '../core/markdown.js';
import {
  enumerateNominalRuns,
  isBareFunctionWord,
  isClausePredicateAt,
  isModifierToken,
  isStopword,
  isSupportingDeterminer,
  isThirdPersonLike
} from '../core/term-proof.js';
import {
  contentWordRunAt,
  isFragmentRange,
  isSingleWordSurface
} from '../core/overrides.js';
import { rangesOverlap, validSourceRange } from '../core/ranges.js';
import type {
  AnalyzeResponse,
  Candidate,
  CandidateSelector,
  GenerateResponse,
  GenerationInput,
  ManualOverrides,
  NormalizationProfile,
  ProtectedSpan,
  SourceRange
} from '../core/types.js';
import { applyCardEdits, extractCards, type CardEdits, type StudyCard } from '../core/facts.js';
import { buildTest, checkLearnAnswer, gradeTest, learnRound } from '../core/study.js';
import { ProblemError, problemFromUnknown } from './errors.js';
import {
  assertNoOverrideConflicts,
  parseAnalyzeRequest,
  parseGenerationInput,
  parseCardsRequest,
  parseGradeRequest,
  parseLearnAnswerRequest,
  parseLearnRoundRequest,
  parseTestGradeRequest,
  parseTestRequest
} from './schemas.js';

export type BuildServerOptions = {
  logger?: boolean;
};

/** HTTP body cap. The stricter 100 KiB source limit is enforced per-field. */
const BODY_LIMIT_BYTES = 1024 * 1024;

function sendProblem(
  reply: FastifyReply,
  error: ProblemError,
  request: FastifyRequest
): FastifyReply {
  return reply
    .code(error.status)
    .type('application/problem+json')
    .send(error.toProblem(request.url));
}

function isJsonMediaType(contentType: string | undefined): boolean {
  if (!contentType) {
    return false;
  }
  const mediaType = contentType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return mediaType === 'application/json' || mediaType.endsWith('+json');
}

/**
 * Rebuild the public generate payload from known fields only. The core
 * public response already strips answers; picking fields here guarantees a
 * stray internal field can never leak an answer key to clients.
 */
function publicGenerateResponse(result: GenerateResponse): GenerateResponse {
  return {
    exerciseId: result.exerciseId,
    algorithmVersion: result.algorithmVersion,
    difficulty: result.difficulty,
    clozeMarkdown: result.clozeMarkdown,
    blanks: result.blanks.map((blank) => ({
      blankId: blank.blankId,
      candidateId: blank.candidateId,
      blockId: blank.blockId,
      range: blank.range,
      displayLength: blank.displayLength,
      hint: blank.hint
    })),
    warnings: result.warnings,
    stats: result.stats
  };
}

/**
 * Candidates matching a candidateId/text selector, in document order.
 * Returns null for range selectors, which are resolved separately.
 * Matching mirrors the core: exact surface, normalized surface, or the
 * request's normalization profile applied to the surface.
 */
function selectorMatches(
  selector: CandidateSelector,
  candidates: Candidate[],
  profile: NormalizationProfile | undefined
): Candidate[] | null {
  if ('range' in selector) {
    return null;
  }
  if ('candidateId' in selector) {
    const found = candidates.find((candidate) => candidate.candidateId === selector.candidateId);
    return found ? [found] : [];
  }
  const normalizedText = normalizeSurface(selector.text, profile);
  return candidates
    .filter(
      (candidate) =>
        candidate.surface === selector.text ||
        (candidate.normalizedSurface.length > 0 &&
          candidate.normalizedSurface === normalizedText) ||
        normalizeSurface(candidate.surface, profile) === normalizedText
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
 * may name the whole thing, never a prefix, tail or interior slice. Runs are
 * split at predicates, so `activation energy` after `Enzymes lower` is its
 * own window rather than a fragment of the clause.
 */
function nominalRunAt(
  parsed: ReturnType<typeof parseMarkdownDocument>,
  range: SourceRange
): SourceRange | null {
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
 * the finite-verb proof sees a following base predicate. This is not a
 * general noun test; it only keeps a complete uncatalogued term such as
 * `sodium dependent glucose transporters` includable. */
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
function rangeIsTokenAligned(
  parsed: ReturnType<typeof parseMarkdownDocument>,
  source: string,
  range: SourceRange
): boolean {
  const node = parsed.textNodes.find(
    (entry) => range.start >= entry.range.start && range.end <= entry.range.end
  );
  if (!node) return false;
  const tokens = tokenizeNode(node).filter(
    (tok) => tok.end > range.start && tok.start < range.end
  );
  if (tokens.length > 0) {
    const first = tokens[0];
    const last = tokens[tokens.length - 1];
    return first?.start === range.start && last?.end === range.end;
  }
  const surface = source.slice(range.start, range.end);
  if (surface !== surface.trim()) return false;
  return /[\p{L}\p{N}\p{S}]/u.test(surface);
}

/** True when a range contains a clause predicate. Attributive verb forms
 * (`unfolded protein response`) and nominal gerunds (`membrane trafficking`)
 * are not predicates, so uncatalogued noun phrases remain includable. */
function rangeHasPredicate(
  parsed: ReturnType<typeof parseMarkdownDocument>,
  range: SourceRange
): boolean {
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

/**
 * Rewrite an include to a candidateId without losing its accepted answers.
 * Canonicalization is an internal routing detail: the aliases belong to the
 * user's selector and must survive an upgrade to a complete term.
 */
function canonicalIncludeSelector(
  selector: CandidateSelector,
  candidateId: string
): CandidateSelector & { acceptedAnswers?: string[] } {
  const accepted = (selector as { acceptedAnswers?: unknown }).acceptedAnswers;
  return {
    candidateId,
    ...(Array.isArray(accepted) ? { acceptedAnswers: accepted as string[] } : {})
  };
}

/**
 * True when the extractor catalogued this range only as the head of a longer
 * multiword term. The core refuses to force such a candidate, so the API must
 * surface that refusal instead of returning 200 with an ignored override.
 */
function isPhraseShadowCandidate(candidate: Candidate): boolean {
  return (
    Array.isArray(candidate.ineligibleReasons) &&
    candidate.ineligibleReasons.includes('phrase-shadow')
  );
}

/** A candidate is protected unless it is atomic math on a math span. */
function candidateOverlapsProtectedSpan(
  candidate: Candidate,
  protectedSpans: ProtectedSpan[]
): boolean {
  return protectedSpans.some((span) => {
    if (!rangesOverlap(candidate.range, span.range)) {
      return false;
    }
    const isMathSpan = span.kind === 'inline-math' || span.kind === 'display-math';
    return !(candidate.kind === 'math' && isMathSpan);
  });
}

/**
 * Validate manual override selectors against analyzed candidates.
 *
 * The core generation pipeline resolves unmatched or protected overrides
 * leniently (it warns and ignores them), which would make these problem
 * codes unreachable. The API contract instead surfaces them, so include
 * and exclude selectors are resolved here against analyzeCandidates:
 * unknown candidateId/text selectors are OVERRIDE_NOT_FOUND, includes
 * landing on protected spans are PROTECTED_OVERRIDE, and a candidate
 * resolved by both lists is an OVERRIDE_CONFLICT. Range includes with no
 * exact candidate are left to the core, which can build an explicit
 * candidate from a valid prose range.
 */
function validateOverrides(
  overrides: ManualOverrides | undefined,
  analysis: AnalyzeResponse,
  profile: NormalizationProfile | undefined,
  source: string
): ManualOverrides | undefined {
  if (!overrides?.include?.length && !overrides?.exclude?.length) {
    return overrides;
  }

  const includeSelectors = overrides.include ?? [];
  const upgradedSelectors = new Map<
    number,
    CandidateSelector & { acceptedAnswers?: string[] }
  >();

  const candidates = analysis.candidates ?? [];
  const protectedSpans = analysis.protectedSpans ?? [];
  const parsed = parseMarkdownDocument(source);
  const illustrativeSpans = overrides?.include?.some((selector) => 'text' in selector)
    ? parsed.illustrativeSpans
    : [];

  const fragmentError = (selector: CandidateSelector): ProblemError =>
    new ProblemError(
      'OVERRIDE_FRAGMENT',
      `Manual include selector is part of a longer phrase: ${describeSelector(selector)}. Include the complete term or a range.`
    );

  const nonNominalError = (selector: CandidateSelector): ProblemError =>
    new ProblemError(
      'OVERRIDE_FRAGMENT',
      `Manual include selector is not a complete noun phrase: ${describeSelector(selector)}. Include a complete term or a range.`
    );

  const outsideSourceError = (selector: CandidateSelector): ProblemError =>
    new ProblemError(
      'OVERRIDE_NOT_FOUND',
      `Manual override range is outside the source: ${describeSelector(selector)}.`
    );

  /** Validate a range against the source and Markdown structure before the
   * core is allowed to synthesize an explicit candidate from it. */
  const requireProseRange = (range: SourceRange, selector: CandidateSelector): void => {
    if (
      !parsed.textNodes.some(
        (node) => range.start >= node.range.start && range.end <= node.range.end
      )
    ) {
      throw new ProblemError(
        'PROTECTED_OVERRIDE',
        `Manual override range crosses Markdown structure and cannot be blanked: ${describeSelector(selector)}.`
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
      (entry) => range.start >= entry.range.start && range.end <= entry.range.end
    );
    if (!node) return false;
    const covered = tokenizeNode(node).filter(
      (tok) => tok.end > range.start && tok.start < range.end
    );
    return covered.length > 0 && covered.every((tok) => isBareFunctionWord(tok));
  };

  /**
   * The one include-safety rule for every selector form. A predicate clause,
   * a bare function word, and one word of a longer phrase are refused
   * identically whether they arrive as text, range or candidateId. Whole-term
   * upgrades run after this guard, so a complete term such as
   * `part of the universe` stays includable while `part`, `during` and `of`
   * do not.
   */
  const rejectUnsafeInclude = (range: SourceRange, selector: CandidateSelector): void => {
    if (rangeHasPredicate(parsed, range)) {
      throw nonNominalError(selector);
    }
    if (isFunctionWordRange(range)) {
      throw nonNominalError(selector);
    }
    if (!isSingleWordSurface(source.slice(range.start, range.end))) {
      return;
    }
    // `nominalRunAt` is the extractor's shadowing unit; the content-run
    // fallback also covers adjective+noun runs the proof treats as verbal
    // (`membrane trafficking`). Both stop at punctuation and sentence ends.
    const run = nominalRunAt(parsed, range);
    if (run && (run.start < range.start || run.end > range.end)) {
      throw fragmentError(selector);
    }
    if (isFragmentRange(source, range)) {
      throw fragmentError(selector);
    }
  };

  /**
   * A selector inside a nominal run must be upgraded to the complete run when
   * that whole term is an eligible candidate, or rejected. It must never be
   * silently emitted as a prefix, tail or interior slice.
   */
  const upgradedFragment = (
    range: SourceRange,
    selector: CandidateSelector
  ): string | null => {
    const run = nominalRunAt(parsed, range);
    // The extractor can end its nominal window before the selector's left
    // edge (`Sodium dependent glucose | transporters`), so the node-local
    // content run also anchors the left edge when deciding whether the
    // selector starts inside a longer phrase.
    const contentNode = parsed.textNodes.find(
      (entry) => range.start >= entry.range.start && range.end <= entry.range.end
    );
    const contentRun = contentNode
      ? contentWordRunAt(contentNode.text, {
          start: range.start - contentNode.range.start,
          end: range.end - contentNode.range.start
        })
      : null;
    const contentStart = contentRun ? contentNode!.range.start + contentRun.start : null;
    if (!run) {
      if (contentStart !== null && contentStart < range.start) {
        throw fragmentError(selector);
      }
      return null;
    }
    // One-word fragments keep the dedicated reject path below; upgrading a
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
        !illustrativeSpans.some((span) => rangesOverlap(candidate.range, span.range))
    );
    // A strict prefix whose run stops before a third-person-looking head is
    // ambiguous with a longer compound (`Sodium dependent glucose |
    // transporters`). Upgrade to a longer blankable term when one exists;
    // otherwise refuse the prefix rather than emit `Sodium dependent glucose`
    // as if it were the whole term.
    if (full && range.start === run.start && range.end < run.end) {
      const node = parsed.textNodes.find(
        (entry) => run.start >= entry.range.start && run.end <= entry.range.end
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
                !illustrativeSpans.some((span) => rangesOverlap(candidate.range, span.range))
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
      return full.candidateId;
    }
    // A proven term can start at the selector but continue past it
    // (`Ribosomal protein gene` for `Ribosomal protein`). Upgrade to the
    // shortest such term so the blank is complete.
    const containing = candidates
      .filter(
        (candidate) =>
          candidate.eligible &&
          candidate.range.start <= range.start &&
          candidate.range.end >= range.end &&
          (candidate.range.start < range.start || candidate.range.end > range.end) &&
          !candidateOverlapsProtectedSpan(candidate, protectedSpans) &&
          !illustrativeSpans.some((span) => rangesOverlap(candidate.range, span.range))
      )
      .sort(
        (a, b) =>
          a.range.end - a.range.start - (b.range.end - b.range.start) ||
          a.range.start - b.range.start
      )[0];
    if (containing) {
      return containing.candidateId;
    }
    // A tail or interior slice of a longer run cannot become a term by
    // verbatim include. Only a prefix may still resolve as an uncatalogued
    // phrase such as `protein quality control`.
    const leftEdge =
      contentStart === null ? run.start : Math.min(run.start, contentStart);
    if (range.start > leftEdge) {
      throw fragmentError(selector);
    }
    // A capitalised multiword prefix of a longer run is a named compound
    // (`Ribosomal protein` in `Ribosomal protein gene`), not a complete term.
    // A lowercase noun-ending phrase may still be an uncatalogued term and
    // keeps the previous verbatim-include path.
    const surface = source.slice(range.start, range.end).trim();
    const words = surface.split(/\s+/);
    if (words.length > 1 && /^\p{Lu}/u.test(words[0] ?? '')) {
      throw fragmentError(selector);
    }
    // A multiword selector ending in a bare modifier (`Hypoxia inducible`,
    // `mitochondrial outer`) is never a complete term, even when no
    // whole-window candidate exists.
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

  const excludedIds = new Set<string>();
  for (const selector of overrides.exclude ?? []) {
    if ('range' in selector) {
      const range = validSourceRange(selector.range, source);
      if (!range) throw outsideSourceError(selector);
      if (
        !parsed.textNodes.some(
          (node) => range.start >= node.range.start && range.end <= node.range.end
        )
      ) {
        throw new ProblemError(
          'PROTECTED_OVERRIDE',
          `Manual override range crosses Markdown structure and cannot be blanked: ${describeSelector(selector)}.`
        );
      }
      for (const candidate of candidates) {
        if (rangesOverlap(candidate.range, range)) {
          excludedIds.add(candidate.candidateId);
        }
      }
      continue;
    }
    const matches = selectorMatches(selector, candidates, profile) ?? [];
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
            throw new ProblemError(
              'PROTECTED_OVERRIDE',
              'Manual override targets a protected span and cannot be blanked.'
            );
          }
          continue;
        }
      }
      throw new ProblemError(
        'OVERRIDE_NOT_FOUND',
        `Manual override selector was not found: ${describeSelector(selector)}.`
      );
    }
    for (const pick of picks) {
      excludedIds.add(pick.candidateId);
    }
  }

  const includedIds = new Set<string>();
  for (let index = 0; index < includeSelectors.length; index += 1) {
    const selector = includeSelectors[index] as CandidateSelector;
    if ('range' in selector) {
      const range = validSourceRange(selector.range, source);
      if (!range) throw outsideSourceError(selector);
      const exact = candidates.find(
        (candidate) =>
          candidate.range.start === range.start &&
          candidate.range.end === range.end
      );
      if (exact) {
        if (candidateOverlapsProtectedSpan(exact, protectedSpans)) {
          throw new ProblemError(
            'PROTECTED_OVERRIDE',
            'Manual override targets a protected span and cannot be blanked.'
          );
        }
        rejectUnsafeInclude(range, selector);
        const upgraded = upgradedFragment(range, selector);
        if (upgraded) {
          includedIds.add(upgraded);
          upgradedSelectors.set(index, canonicalIncludeSelector(selector, upgraded));
          continue;
        }
        if (isPhraseShadowCandidate(exact)) throw fragmentError(selector);
        includedIds.add(exact.candidateId);
      } else {
        if (protectedSpans.some((span) => rangesOverlap(range, span.range))) {
          throw new ProblemError(
            'PROTECTED_OVERRIDE',
            'Manual override targets a protected span and cannot be blanked.'
          );
        }
        requireProseRange(range, selector);
        rejectUnsafeInclude(range, selector);
        const upgraded = upgradedFragment(range, selector);
        if (upgraded) {
          includedIds.add(upgraded);
          upgradedSelectors.set(index, canonicalIncludeSelector(selector, upgraded));
          continue;
        }
      }
      continue;
    }

    const matches = selectorMatches(selector, candidates, profile) ?? [];
    const picked =
      'text' in selector && selector.occurrence !== undefined
        ? matches[selector.occurrence]
        : matches[0];
    if (!picked) {
      if (
        'text' in selector &&
        protectedSpans.some((span) => span.raw.includes(selector.text))
      ) {
        throw new ProblemError(
          'PROTECTED_OVERRIDE',
          'Manual override targets a protected span and cannot be blanked.'
        );
      }
      if ('text' in selector) {
        const hits = sourceOccurrences(source, selector.text);
        const occurrence = selector.occurrence ?? 0;
        const hit = hits[occurrence];
        if (hit) {
          if (protectedSpans.some((span) => rangesOverlap(hit, span.range))) {
            throw new ProblemError(
              'PROTECTED_OVERRIDE',
              'Manual override targets a protected span and cannot be blanked.'
            );
          }
          if (illustrativeSpans.some((span) => rangesOverlap(hit, span.range))) {
            continue;
          }
          requireProseRange(hit, selector);
          rejectUnsafeInclude(hit, selector);
          const upgraded = upgradedFragment(hit, selector);
          if (upgraded) {
            includedIds.add(upgraded);
            upgradedSelectors.set(index, canonicalIncludeSelector(selector, upgraded));
            continue;
          }
          // The core synthesizes an explicit candidate for a verbatim prose
          // occurrence that extraction did not catalogue.
          continue;
        }
      }
      throw new ProblemError(
        'OVERRIDE_NOT_FOUND',
        `Manual override selector was not found: ${describeSelector(selector)}.`
      );
    }
    if (candidateOverlapsProtectedSpan(picked, protectedSpans)) {
      throw new ProblemError(
        'PROTECTED_OVERRIDE',
        'Manual override targets a protected span and cannot be blanked.'
      );
    }
    if (illustrativeSpans.some((span) => rangesOverlap(picked.range, span.range))) {
      continue;
    }
    rejectUnsafeInclude(picked.range, selector);
    const upgraded = upgradedFragment(picked.range, selector);
    if (upgraded) {
      includedIds.add(upgraded);
      upgradedSelectors.set(index, canonicalIncludeSelector(selector, upgraded));
      continue;
    }
    if (isPhraseShadowCandidate(picked)) throw fragmentError(selector);
    includedIds.add(picked.candidateId);
  }

  for (const candidateId of includedIds) {
    if (excludedIds.has(candidateId)) {
      throw new ProblemError(
        'OVERRIDE_CONFLICT',
        'The same candidate is both included and excluded by manual overrides.'
      );
    }
  }

  return {
    ...overrides,
    include: includeSelectors.map((selector, index) => upgradedSelectors.get(index) ?? selector)
  };
}

function cardsFrom(sourceMarkdown: string, edits: CardEdits | undefined, only?: string[]): StudyCard[] {
  const all = applyCardEdits(extractCards(sourceMarkdown), edits);
  const cards = only ? all.filter((card) => only.includes(card.id)) : all;
  if (cards.length === 0) {
    throw new ProblemError(
      'NO_ELIGIBLE_CANDIDATES',
      only ? 'None of the requested cards are in these notes.' : 'No cards could be made from these notes.'
    );
  }
  return cards;
}

async function assertOverridesResolve(
  input: GenerationInput
): Promise<ManualOverrides | undefined> {
  if (!input.overrides?.include?.length && !input.overrides?.exclude?.length) {
    return input.overrides;
  }
  const analysis = await analyzeCandidates(input);
  return validateOverrides(input.overrides, analysis, input.normalization, input.sourceMarkdown);
}

export async function buildServer(
  options: BuildServerOptions = {}
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: BODY_LIMIT_BYTES
  });

  // Local development only: the Vite client on a localhost port. The API is
  // stateless and uses no credentials, so other local ports still work.
  await app.register(cors, {
    origin: [/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/],
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Accept']
  });

  const clientDist = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../dist'
  );
  const clientIndex = path.join(clientDist, 'index.html');
  const serveClient = fs.existsSync(clientIndex);
  if (serveClient) {
    await app.register(fastifyStatic, {
      root: clientDist,
      index: ['index.html']
    });
  }

  // JSON-only API. Reject non-JSON media types before parsing so form or
  // text bodies are consistently 415 instead of parser-dependent.
  app.addHook('onRequest', async (request) => {
    if (request.method !== 'POST') {
      return;
    }
    if (!isJsonMediaType(request.headers['content-type'])) {
      throw new ProblemError(
        'UNSUPPORTED_MEDIA_TYPE',
        'Content-Type must be application/json.'
      );
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const problem = problemFromUnknown(error);
    if (problem.code === 'INTERNAL_ERROR') {
      request.log.error(error);
    }
    return sendProblem(reply, problem, request);
  });

  app.setNotFoundHandler((request, reply) => {
    if (serveClient && request.method === 'GET' && !request.url.startsWith('/api/')) {
      return reply.sendFile('index.html');
    }
    const problem = new ProblemError(
      'NOT_FOUND',
      `Route ${request.method} ${request.url} was not found.`
    );
    return sendProblem(reply, problem, request);
  });

  app.get('/api/health', async () => ({
    status: 'ok',
    algorithmVersion: ALGORITHM_VERSION
  }));

  app.post('/api/analyze', async (request) => {
    const input = parseAnalyzeRequest(request.body);
    assertNoOverrideConflicts(input.overrides);
    const result = await analyzeCandidates(input);
    validateOverrides(input.overrides, result, input.normalization, input.sourceMarkdown);
    return result;
  });

  app.post('/api/generate', async (request) => {
    const input = parseGenerationInput(request.body);
    assertNoOverrideConflicts(input.overrides);
    const normalizedOverrides = await assertOverridesResolve(input);
    if (normalizedOverrides) {
      input.overrides = normalizedOverrides;
    }
    const result = await generateCloze(input);
    if (!result.blanks || result.blanks.length === 0) {
      const explanation =
        result.warnings.find(
          (warning) =>
            warning.code === 'ANSWER_VISIBLE' || warning.code === 'MANUAL_OVERRIDE_REJECTED',
        )?.message ??
        result.warnings.find((warning) => warning.code === 'NO_USABLE_BLANKS')?.message ??
        'No eligible candidates could be selected for the given source and difficulty.';
      throw new ProblemError('NO_ELIGIBLE_CANDIDATES', explanation, undefined, result.warnings);
    }
    return publicGenerateResponse(result);
  });

  app.post('/api/grade', async (request) => {
    const input = parseGradeRequest(request.body);
    assertNoOverrideConflicts(input.generationInput.overrides);
    const normalizedOverrides = await assertOverridesResolve(input.generationInput);
    if (normalizedOverrides) {
      input.generationInput.overrides = normalizedOverrides;
    }
    // Grading replays generation from generationInput server-side. Any
    // client-supplied answer keys are rejected by the strict schemas above
    // and are never consulted here.
    const result = await gradeAnswers(input);
    if (input.exerciseId !== undefined && input.exerciseId !== result.exerciseId) {
      throw new ProblemError(
        'EXERCISE_MISMATCH',
        `exerciseId "${input.exerciseId}" does not match the replayed exercise "${result.exerciseId}".`
      );
    }
    if (!result.results || result.results.length === 0) {
      throw new ProblemError(
        'NO_ELIGIBLE_CANDIDATES',
        'No eligible candidates could be selected for the given source and difficulty.'
      );
    }
    return result;
  });

  // Study modes (SEC-1): cards carry both sides, as flashcards need them.
  // Test papers and learn questions carry no answer key; grading replays.
  app.post('/api/cards', async (request) => {
    const input = parseCardsRequest(request.body);
    return { cards: cardsFrom(input.sourceMarkdown, input.edits) };
  });

  app.post('/api/test', async (request) => {
    const input = parseTestRequest(request.body);
    return buildTest(cardsFrom(input.sourceMarkdown, input.edits, input.cardIds), input.config, input.seed);
  });

  app.post('/api/test/grade', async (request) => {
    const input = parseTestGradeRequest(request.body);
    const result = gradeTest(cardsFrom(input.sourceMarkdown, input.edits, input.cardIds), input.config, input.seed, input.answers);
    if (result.testId !== input.testId) {
      throw new ProblemError(
        'EXERCISE_MISMATCH',
        `testId "${input.testId}" does not match the replayed test "${result.testId}".`
      );
    }
    return result;
  });

  app.post('/api/learn/round', async (request) => {
    const input = parseLearnRoundRequest(request.body);
    return learnRound(cardsFrom(input.sourceMarkdown, input.edits), { mastery: input.mastery }, input.seed);
  });

  app.post('/api/learn/answer', async (request) => {
    const input = parseLearnAnswerRequest(request.body);
    const result = checkLearnAnswer(
      cardsFrom(input.sourceMarkdown, input.edits),
      { mastery: input.mastery },
      input.cardId,
      input.type,
      input.response,
      input.override
    );
    if (!result) {
      throw new ProblemError('NOT_FOUND', `Card "${input.cardId}" is not in these notes.`);
    }
    return result;
  });

  return app;
}

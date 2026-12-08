/**
 * Card terms as fill-only cloze candidates (ENG-8).
 *
 * Fact-card terms are the notes' own answer side: the subject the card mode
 * already asks about. Seeding them into cloze selection lets both modes share
 * one definition of what is worth testing, and covers compound or hyphenated
 * terms the noun-phrase prover deliberately rejects. The ranges come from the
 * parsed document the generator already holds, so this adds no second parse.
 *
 * This module owns what a fact seed is and when it is valid: a complete
 * subject term from the card extractor, outside protected or illustrative
 * spans, inside prose, and shaped like a subject rather than a clause or a
 * truncated prefix. It never re-parses the document.
 */

import { STOPWORDS, tokenizeNode } from './candidates.js';
import { extractFactTermRanges } from './facts.js';
import type { ParsedDocument } from './internal.js';
import type { SourceRange } from './types.js';
import { normalizeAnswer } from './normalize.js';
import { buildRangeIndex } from './ranges.js';
import {
  isBareFunctionWordSurface,
  isClausePredicateAt,
  isProvenNounPhrase,
  isProvenNounWord,
  type TermToken,
} from './term-proof.js';
import type { Candidate, CandidateOrigin } from './types.js';

export const FACT_SEED_ORIGIN: CandidateOrigin = 'fact-seed';

export function buildFactSeeds(
  parsed: ParsedDocument,
  phraseMaxWords: number,
  extracted: readonly Candidate[],
  termRanges: readonly SourceRange[] = extractFactTermRanges(parsed),
): Candidate[] {
  const source = parsed.sourceMarkdown;
  const protectedIndex = buildRangeIndex(parsed.protectedSpans.map((span) => span.range));
  const illustrativeIndex = buildRangeIndex(parsed.illustrativeSpans.map((span) => span.range));
  // A seed whose leading token the extractor already classified as a
  // predicate is an ambiguous sentence-initial subject (`Sodium ions flow
  // inward`), not a term; it must not resurrect that window as a blank. A
  // modifier-led compound (`Stem-changing verbs`) starts with a non-predicate
  // token and stays seedable even though its halves are shadowed.
  const ambiguousSubjectStarts = new Set(
    extracted
      .filter(
        (candidate) =>
          candidate.ineligibleReasons.includes('predicate-verb') &&
          candidate.ineligibleReasons.includes('phrase-shadow'),
      )
      .map((candidate) => `${candidate.blockId}:${candidate.range.start}`),
  );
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
    // The extractor already proved this exact span is a blankable nominal
    // unit. The seed only supplies the card's priority; re-deriving
    // completeness here with the conservative predicate proof rejects real
    // subjects whose predicate it cannot prove (`A stationary point occurs
    // where …`). A term the extractor never emitted still needs the guard.
    if (
      extracted.some(
        (candidate) =>
          candidate.eligible === true &&
          candidate.range.start === range.start &&
          candidate.range.end === range.end,
      )
    ) {
      return true;
    }
    const tokens = tokensFor(node);
    const from = tokens.findIndex((token) => token.start === range.start);
    const to = tokens.findIndex((token) => token.end === range.end);
    if (from < 0 || to < from || to >= tokens.length) return false;
    // A card term that contains an internal predicate is a clause, not a
    // term. The final token is the card's proven head, not an internal
    // predicate: `Regular -ar verbs take …` ends in a plural-looking noun
    // whose following verb proves the subject.
    for (let index = from + 1; index < to; index += 1) {
      if (isClausePredicateAt(tokens, index)) return false;
    }
    const next = tokens[to + 1];
    // A subject card is complete only when its predicate follows it. A card
    // term before another content word is a truncated or clause-shaped
    // window (`Mitochondrial outer membrane` before `proteins`), not a term.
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
  for (const range of termRanges) {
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
    // A card term the extractor already accepted as an eligible exact span
    // has stronger evidence than the ambiguous sentence-start guard. Keep the
    // guard for terms with no extracted candidate, where the card is the only
    // evidence and could resurrect a predicate-shaped window.
    const hasExtractedExact = extracted.some(
      (candidate) =>
        candidate.eligible === true &&
        candidate.range.start === range.start &&
        candidate.range.end === range.end,
    );
    if (!hasExtractedExact && ambiguousSubjectStarts.has(`${node.blockId}:${range.start}`)) {
      continue;
    }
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
      reasons: [],
      eligible: true,
      ineligibleReasons: [],
      occurrence: 0,
      origin: FACT_SEED_ORIGIN,
    });
  }
  return out;
}

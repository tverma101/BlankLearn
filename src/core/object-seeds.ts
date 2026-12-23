/**
 * Object terms as fill-only cloze candidates.
 *
 * Definition sentences carry two kinds of answer: the subject being defined
 * and the thing the definition says about it (`The preterite tense describes
 * completed actions`, `The Estates-General was the representative assembly of
 * the three estates`). The subject side is already covered by extraction,
 * fact cards and fact seeds. This module owns the other side: the direct
 * object of an explanatory predicate.
 *
 * Two predicate shapes carry a definition's answer. A present-tense predicate
 * (`describes`, `measures`) anchors directly. A copula (`is`, `was`, `became`)
 * is a bare function word for the noun-phrase prover, so it is read here only
 * when the clause's subject is already an eligible card term: position then
 * proves the clause is a definition of that term. The complement may continue
 * through a prepositional phrase (`representative assembly of the three
 * estates`) or a coordinated object (`revolutionary tribunals and mass
 * executions`); each complete nominal part is a real term, not a fragment of
 * the larger answer.
 *
 * Position is the proof. The term must sit immediately after a predicate,
 * end at a real clause boundary (a preposition, conjunction, punctuation,
 * another predicate or the sentence end) and never cross a boundary. That
 * is what keeps a prefix such as `Mitochondrial outer membrane` from being
 * emitted as an object, and it lets the owner accept complete terms the
 * noun-phrase prover rejects as verb-shaped (`hydrogen ion concentration`,
 * `concavity`, `ADP`).
 *
 * Seeds are built only when fact-card seeds exist, and they enter final
 * selection after the difficulty ramp, so they can never displace an
 * established blank and add no scan cost to a non-study document. The one
 * selection-side job this module has is precision: when it recognises a
 * complete object term, a candidate that starts inside that term (the
 * `actions in the past` tail of `completed actions in the past`) is a
 * fragment, and it is removed from the backfill pool before selection.
 */

import { STOPWORDS, tokenizeNode } from './candidates.js';
import { extractFactTermRanges } from './facts.js';
import type { ParsedDocument, ParsedTextNode } from './internal.js';
import { normalizeAnswer } from './normalize.js';
import { buildRangeIndex, rangeKeyOf } from './ranges.js';
import {
  hasBarePredicateWithObject,
  isBareFunctionWordSurface,
  isClausePredicateAt,
  isProvablyFiniteVerbAt,
  isThirdPersonLike,
  type TermToken,
} from './term-proof.js';
import type { Candidate, CandidateOrigin, SourceRange } from './types.js';

export const OBJECT_SEED_ORIGIN: CandidateOrigin = 'object-seed';

/** Deterministic score: a complete object term is as valuable as a card term. */
const OBJECT_SEED_SCORE = 12;

const DETERMINERS = new Set(
  (
    'a an the this that these those its their his her our my your some any each every ' +
    'such another both all most many few several no'
  ).split(' '),
);

const CONJUNCTIONS = new Set(['and', 'or', 'but', 'nor']);

/**
 * Copulas that state a definition but are function words to the noun-phrase
 * prover. They are read only after an eligible card-term subject, so a copula
 * in a narrative sentence (`The lecture began…`) has no anchor here.
 */
const DEFINITION_COPULAS = new Set(['is', 'are', 'was', 'were', 'became', 'becomes']);

/** Prepositions whose object remains part of the same definition complement. */
const CONTINUATION_PREPOSITIONS = new Set(
  (
    'of in on at by from with without within into onto between through during ' +
    'before after against about around across per via'
  ).split(' '),
);

/**
 * Vague heads that are only complete as part of their prepositional phrase
 * (`a period of …`). The phrase's object carries the subject matter, so the
 * head is skipped rather than blanked on its own. This is the same precision
 * judgement as the quality benchmark's closed filler list, not a content
 * classifier.
 */
const GENERIC_HEADS = new Set(
  (
    'period kind type form part set group number amount process processes thing things ' +
    'stuff system systems symbol example case category class sort variety range series'
  ).split(' '),
);

/** Words that end a nominal complement rather than continue it. */
const BOUNDARIES = new Set(
  (
    'of in on at by to from with without within into onto upon over under above below ' +
    'between through during before after against about around behind beside beyond across ' +
    'per via as than when where which that who whom whose while because although though ' +
    'since unless until if whether then so yet for'
  ).split(' '),
);

function isWordLike(token: TermToken | undefined): boolean {
  return token?.cls === 'word' || token?.cls === 'chemistry';
}

function isBoundaryToken(token: TermToken): boolean {
  if (BOUNDARIES.has(token.normalized)) return true;
  if (token.cls === 'word' && /ing$/u.test(token.normalized)) return true;
  return false;
}

function isAdverbLike(token: TermToken): boolean {
  return token.cls === 'word' && /ly$/u.test(token.normalized);
}

function contentToken(token: TermToken): boolean {
  return isWordLike(token) && !STOPWORDS.has(token.normalized) && !DETERMINERS.has(token.normalized);
}

/** A complete single-word object: specific enough to be a fact, not `point`. */
function completeSingleWord(token: TermToken): boolean {
  if (!contentToken(token)) return false;
  if (token.cls === 'chemistry') return true;
  if (token.acronym) return token.letters >= 2;
  if (token.letters < 6) return false;
  if (/(?:ing|ed|ly)$/u.test(token.normalized)) return false;
  return true;
}

/** The nearest card term ending immediately before this predicate. */
function hasCardSubject(
  node: ParsedTextNode,
  tokens: readonly TermToken[],
  anchor: number,
  termRanges: readonly SourceRange[],
): boolean {
  if (termRanges.length === 0) return false;
  const predicate = tokens[anchor] as TermToken;
  // Ranges are sorted by end. The nearest one is the only candidate: any
  // earlier term would have more words before the predicate, not whitespace.
  let lo = 0;
  let hi = termRanges.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((termRanges[mid] as SourceRange).end <= predicate.start) lo = mid + 1;
    else hi = mid;
  }
  const range = termRanges[lo - 1];
  if (!range) return false;
  const gap = node.text.slice(range.end - node.range.start, predicate.start - node.range.start);
  return /^\s*$/u.test(gap);
}

type Chunk = {
  from: number;
  to: number;
  next: number;
  /** The complement ended at a real clause boundary (punctuation or sentence
   * end), so no further object may be read from this predicate. */
  closed: boolean;
};

/**
 * Read one nominal chunk. Returns null when the complement opens with a
 * boundary (`of`, `whether`, `to`) instead of a noun phrase.
 */
function readChunk(
  node: ParsedTextNode,
  tokens: readonly TermToken[],
  start: number,
): Chunk | null {
  let from = start;
  while (from < tokens.length) {
    const token = tokens[from] as TermToken;
    if (DETERMINERS.has(token.normalized) || isAdverbLike(token) || token.normalized === 'not') {
      from += 1;
      continue;
    }
    break;
  }
  if (from >= tokens.length) return null;
  const first = tokens[from] as TermToken;
  if (!contentToken(first) || isBoundaryToken(first)) return null;
  let to = from;
  for (let index = from + 1; index < tokens.length; index += 1) {
    const token = tokens[index] as TermToken;
    if (token.sentenceStart) return { from, to, next: index, closed: true };
    const previous = tokens[index - 1] as TermToken;
    const gap = node.text.slice(
      previous.end - node.range.start,
      token.start - node.range.start,
    );
    // A comma, semicolon or colon ends this predicate's complement. Resuming
    // after it turned the next clause's subject into an object of the previous
    // verb (`The pump uses ATP, and the vacuole stores water` seeded `vacuole`).
    if (/[,;:—–]/u.test(gap)) return { from, to, next: index, closed: true };
    if (isBoundaryToken(token) || isClausePredicateAt(tokens, index)) {
      return { from, to, next: index, closed: false };
    }
    if (!isWordLike(token)) return { from, to, next: index, closed: false };
    to = index;
  }
  return { from, to, next: tokens.length, closed: true };
}

function candidateSurface(
  node: ParsedTextNode,
  tokens: readonly TermToken[],
  from: number,
  to: number,
  phraseMaxWords: number,
): string | null {
  if (to < from || to - from + 1 > phraseMaxWords) return null;
  const span = tokens.slice(from, to + 1);
  const first = span[0] as TermToken;
  const last = span[to - from] as TermToken;
  if (!contentToken(first) || !contentToken(last) || !isWordLike(last)) return null;
  // A chunk that starts with a verb is a predicate phrase, not its object:
  // `modifies and packages proteins` must never emit `packages proteins`.
  if (isProvablyFiniteVerbAt(tokens, from)) return null;
  const previous = tokens[from - 1];
  if (
    previous &&
    CONJUNCTIONS.has(previous.normalized) &&
    (isClausePredicateAt(tokens, from) || isThirdPersonLike(first))
  ) {
    return null;
  }
  // A plural subject followed by a base-form predicate is a clause
  // (`B cells mediate immunity`), not a noun phrase whose head is `mediate`.
  if (
    previous &&
    isThirdPersonLike(previous) &&
    !isProvablyFiniteVerbAt(tokens, from - 1) &&
    hasBarePredicateWithObject(tokens, from - 1)
  ) {
    return null;
  }
  // Interior function words turn a nominal complement into a clause or a PP;
  // those belong to other owners, not this fill-only source.
  for (let index = 1; index < span.length; index += 1) {
    if (STOPWORDS.has((span[index] as TermToken).normalized)) return null;
  }
  if (span.length === 1 && !completeSingleWord(first)) return null;
  if (span.length > 1 && span.filter(contentToken).length < 2) return null;
  const surface = node.text.slice(
    first.start - node.range.start,
    last.end - node.range.start,
  );
  if (surface.trim() !== surface || isBareFunctionWordSurface(surface)) return null;
  if (surface.length === 0) return null;
  return surface;
}

/**
 * Read one nominal run from a copula complement. The shared `readChunk` stops
 * at any word that could be a 3sg predicate, which rejects a complete term
 * ending in a plural-looking noun (`three estates`). A definition complement
 * is already anchored by its card-term subject, so punctuation, prepositions,
 * conjunctions and participial/relative boundaries are the real stops here.
 */
function readDefinitionChunk(
  node: ParsedTextNode,
  tokens: readonly TermToken[],
  start: number,
): Chunk | null {
  let from = start;
  while (from < tokens.length) {
    const token = tokens[from] as TermToken;
    if (DETERMINERS.has(token.normalized) || isAdverbLike(token) || token.normalized === 'not') {
      from += 1;
      continue;
    }
    break;
  }
  if (from >= tokens.length) return null;
  const first = tokens[from] as TermToken;
  if (!contentToken(first) || isBoundaryToken(first)) return null;
  let to = from;
  for (let index = from + 1; index < tokens.length; index += 1) {
    const token = tokens[index] as TermToken;
    if (token.sentenceStart) return { from, to, next: index, closed: true };
    const previous = tokens[index - 1] as TermToken;
    const gap = node.text.slice(
      previous.end - node.range.start,
      token.start - node.range.start,
    );
    if (/[,;:—–]/u.test(gap)) return { from, to, next: index, closed: true };
    if (
      CONJUNCTIONS.has(token.normalized) ||
      isBoundaryToken(token) ||
      !isWordLike(token)
    ) {
      return { from, to, next: index, closed: false };
    }
    to = index;
  }
  return { from, to, next: tokens.length, closed: true };
}

/**
 * Collect the nominal parts of a copula definition complement. Unlike the
 * verb-object reader, this continues after a preposition or coordination so a
 * definition such as `was the representative assembly of the three estates`
 * yields both complete terms (`representative assembly`, `three estates`)
 * instead of only the first one. Relative clauses still end the complement.
 */
function collectDefinitionChunks(
  node: ParsedTextNode,
  tokens: readonly TermToken[],
  anchor: number,
  phraseMaxWords: number,
): Array<{ from: number; to: number; surface: string }> {
  const out: Array<{ from: number; to: number; surface: string }> = [];
  let cursor = anchor + 1;
  while (cursor < tokens.length) {
    const token = tokens[cursor] as TermToken;
    if (token.sentenceStart) break;
    if (
      DETERMINERS.has(token.normalized) ||
      isAdverbLike(token) ||
      token.normalized === 'not'
    ) {
      cursor += 1;
      continue;
    }
    if (CONJUNCTIONS.has(token.normalized) || CONTINUATION_PREPOSITIONS.has(token.normalized)) {
      cursor += 1;
      continue;
    }
    if (token.cls === 'word' && /ing$/u.test(token.normalized)) {
      cursor += 1;
      continue;
    }
    // A relative pronoun, subordinator or other predicate closes the
    // definition; only a PP or coordinated object keeps it open.
    if (isBoundaryToken(token)) break;
    const chunk = readDefinitionChunk(node, tokens, cursor);
    if (!chunk) break;
    const surface = candidateSurface(node, tokens, chunk.from, chunk.to, phraseMaxWords);
    const singleHead =
      chunk.from === chunk.to && GENERIC_HEADS.has((tokens[chunk.from] as TermToken).normalized);
    if (surface !== null && !singleHead) out.push({ from: chunk.from, to: chunk.to, surface });
    if (chunk.closed) break;
    cursor = chunk.next;
  }
  return out;
}

/** Collect object/complement chunks for one predicate anchor. */
function collectChunks(
  node: ParsedTextNode,
  tokens: readonly TermToken[],
  anchor: number,
  phraseMaxWords: number,
): Array<{ from: number; to: number; surface: string }> {
  const out: Array<{ from: number; to: number; surface: string }> = [];
  let cursor = anchor + 1;
  while (cursor < tokens.length) {
    const token = tokens[cursor] as TermToken;
    if (token.sentenceStart) break;
    // Infinitive complement (`uses the gradient to phosphorylate ADP`): skip
    // the infinitive and read its object. A preposition before a determiner
    // (`to a base`) is a PP, not an infinitive, and ends the complement.
    if (token.normalized === 'to') {
      const next = tokens[cursor + 1];
      if (next && contentToken(next) && !isBoundaryToken(next)) {
        cursor += 2;
        continue;
      }
      break;
    }
    if (CONJUNCTIONS.has(token.normalized)) {
      cursor += 1;
      continue;
    }
    if (token.cls === 'word' && /ing$/u.test(token.normalized)) {
      cursor += 1;
      continue;
    }
    const chunk = readChunk(node, tokens, cursor);
    if (!chunk) break;
    const surface = candidateSurface(node, tokens, chunk.from, chunk.to, phraseMaxWords);
    if (surface === null) {
      // A rejected prefix can be a determiner-like word whose real head is the
      // next token (`pH | change`). Only a participial boundary opens a fresh
      // complement; otherwise the run is one incomplete NP and stopping here
      // is what prevents `change` from being seeded as a fragment.
      const boundary = tokens[chunk.next] as TermToken | undefined;
      if (boundary && boundary.cls === 'word' && /ing$/u.test(boundary.normalized)) {
        cursor = chunk.next + 1;
        continue;
      }
      break;
    }
    out.push({ from: chunk.from, to: chunk.to, surface });
    if (chunk.closed) break;
    cursor = chunk.next;
  }
  return out;
}

export function buildObjectSeeds(
  parsed: ParsedDocument,
  phraseMaxWords: number,
  extracted: readonly Candidate[],
  termRanges: readonly SourceRange[] = extractFactTermRanges(parsed),
): { candidates: Candidate[]; shadowedRangeKeys: Set<string> } {
  const source = parsed.sourceMarkdown;
  const protectedIndex = buildRangeIndex(parsed.protectedSpans.map((span) => span.range));
  const illustrativeIndex = buildRangeIndex(parsed.illustrativeSpans.map((span) => span.range));
  // Literal ⟦BL000001⟧ text is not one of our placeholders: seeding its
  // inner code as an object answer would nest a generated marker inside it (#372).
  const reservedPlaceholderIndex = buildRangeIndex(
    [...source.matchAll(/⟦BL\d{6}⟧/g)].map((match) => ({ start: match.index, end: match.index + match[0].length })),
  );
  const skippedBlocks = new Set(
    parsed.blocks
      .filter((block) => block.type === 'heading' || block.isTableHeader === true)
      .map((block) => block.blockId),
  );
  // One index per node keeps the copula subject proof logarithmic instead of
  // scanning every card term for every copula in a 100 KiB document.
  const termRangesByNode = new Map<ParsedTextNode, SourceRange[]>();
  for (const range of termRanges) {
    const node = parsed.textNodes.find(
      (textNode) => textNode.range.start <= range.start && range.end <= textNode.range.end,
    );
    if (!node) continue;
    const list = termRangesByNode.get(node) ?? [];
    list.push(range);
    termRangesByNode.set(node, list);
  }
  for (const list of termRangesByNode.values()) {
    list.sort((a, b) => a.end - b.end || a.start - b.start);
  }
  const pending: Candidate[] = [];
  for (const node of parsed.textNodes) {
    if (skippedBlocks.has(node.blockId)) continue;
    const tokens = tokenizeNode(node);
    for (let index = 0; index < tokens.length; index += 1) {
      const anchor = tokens[index] as TermToken;
      if (anchor.cls !== 'word') continue;
      const endsWithS = /s$/u.test(anchor.normalized);
      const copulaDefinition =
        DEFINITION_COPULAS.has(anchor.normalized) &&
        hasCardSubject(node, tokens, index, termRangesByNode.get(node) ?? []);
      // The predicate check below is expensive. A non-copula word without a
      // trailing s can never anchor an object seed, so skip it without asking.
      if (!copulaDefinition && !endsWithS) continue;
      let verbObject = false;
      if (!copulaDefinition || !endsWithS) {
        verbObject = isClausePredicateAt(tokens, index);
        if (verbObject && !endsWithS) continue;
        if (!verbObject && !copulaDefinition) continue;
      }
      const chunks = copulaDefinition
        ? collectDefinitionChunks(node, tokens, index, phraseMaxWords)
        : collectChunks(node, tokens, index, phraseMaxWords);
      for (const chunk of chunks) {
        const surface = chunk.surface;
        const range = {
          start: (tokens[chunk.from] as TermToken).start,
          end: (tokens[chunk.to] as TermToken).end,
        };
        if (range.start < 0 || range.end > source.length || range.end <= range.start) continue;
        if (protectedIndex.overlaps(range.start, range.end)) continue;
        if (reservedPlaceholderIndex.overlaps(range.start, range.end)) continue;
        if (illustrativeIndex.overlaps(range.start, range.end)) continue;
        const normalizedSurface = normalizeAnswer(surface);
        if (!normalizedSurface || normalizedSurface === '') continue;
        pending.push({
          candidateId: `object-${range.start}-${range.end}`,
          surface,
          normalizedSurface,
          kind: /\s/u.test(surface) ? 'phrase' : 'word',
          range,
          blockId: node.blockId,
          score: OBJECT_SEED_SCORE,
          reasons: [],
          eligible: true,
          ineligibleReasons: [],
          occurrence: 0,
          origin: OBJECT_SEED_ORIGIN,
        });
      }
    }
  }

  // A predicate-shaped token inside a nominal run (`hydrogen` in `hydrogen
  // ion concentration`) can anchor a second, shorter seed. Keep the longest
  // term at each start position and drop any seed contained in another.
  pending.sort(
    (a, b) => a.range.start - b.range.start || b.range.end - a.range.end,
  );
  // The longest eligible extractor candidate at each start, so the prefix
  // check below is one lookup instead of scanning every candidate per seed.
  const provenEndAtStart = new Map<number, number>();
  for (const candidate of extracted) {
    if (candidate.eligible !== true || !candidate.range) continue;
    const start = candidate.range.start;
    const end = candidate.range.end;
    if (end > (provenEndAtStart.get(start) ?? -Infinity)) provenEndAtStart.set(start, end);
  }
  const candidates: Candidate[] = [];
  // Seeds are sorted by start ascending, so every kept seed starts at or
  // before the current one. A seed is contained as soon as one kept seed ends
  // at or past its end; tracking the farthest kept end answers that in O(1).
  let keptEnd = -Infinity;
  for (const seed of pending) {
    if (seed.range.end <= keptEnd) continue;
    // The extractor may already own a longer complete phrase at this start
    // (`instantaneous rate of change`). A shorter object core is then a
    // truncated prefix, not a term; the proven phrase keeps the slot.
    const provenEnd = provenEndAtStart.get(seed.range.start);
    if (provenEnd !== undefined && provenEnd > seed.range.end) continue;
    candidates.push(seed);
    keptEnd = Math.max(keptEnd, seed.range.end);
  }

  // Precision hand-off: a candidate that starts inside a complete object term
  // is a fragment of it. Supersets that begin at the same token are complete
  // longer terms and stay eligible.
  const shadowedRangeKeys = new Set<string>();
  if (candidates.length > 0) {
    // Kept seeds have strictly increasing starts and ends. A binary search
    // finds the exact slice that can overlap each candidate, so checking a
    // fragment against every seed is no longer quadratic on long documents.
    const starts = candidates.map((seed) => seed.range.start);
    const ends = candidates.map((seed) => seed.range.end);
    const firstEndAfter = (value: number): number => {
      let lo = 0;
      let hi = ends.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((ends[mid] as number) <= value) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    const firstStartAtOrAfter = (value: number): number => {
      let lo = 0;
      let hi = starts.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((starts[mid] as number) < value) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    for (const candidate of extracted) {
      const range = candidate.range;
      if (!range || range.end <= range.start) continue;
      const from = firstEndAfter(range.start);
      const to = firstStartAtOrAfter(range.end);
      for (let index = from; index < to; index += 1) {
        const seed = candidates[index] as Candidate;
        // A candidate that contains the complete seed is a longer term, not
        // a fragment of it (`symbol of royal authority` contains the seed
        // `royal authority`). Only the seed's own subspans, or a partial
        // overlap, are fragments.
        const containsSeed =
          range.start <= seed.range.start && range.end >= seed.range.end;
        if (containsSeed) continue;
        shadowedRangeKeys.add(rangeKeyOf(range));
        break;
      }
    }
  }
  return { candidates, shadowedRangeKeys };
}

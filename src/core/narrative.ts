/**
 * Narrative prose eligibility.
 *
 * A study guide mixes the facts it teaches with anecdotes about the lesson
 * itself (`The lecture began with a map of Paris`). Those sentences are
 * grammatically declarative but they carry no definition, quantity, list fact
 * or term: blanking them tests the reader's memory of classroom staging, not
 * the subject.
 *
 * The rule is one closed grammatical shape, not a vocabulary blocklist: a
 * declarative whose first finite predicate is past tense and whose subject
 * carries no proper name is narrative. `The lecture began`, `The sample was
 * left` and `Students compared` are narrative. `The Estates-General was` and
 * `The Third Estate declared` are not, because their subject is a proper
 * name; `A catalyst lowers` is not, because its predicate is present tense.
 * Nor is a sentence carrying a numeric quantity (`Glucose yield was 25%`):
 * tense alone cannot make a measured result into staging.
 *
 * The rule is evaluated per sentence over the parsed prose nodes. Candidate
 * extraction, fact seeds and object seeds all consult one range index, so no
 * selection path can reintroduce a narrative term.
 */

import { quantityLocalRanges, STOPWORDS, tokenizeNode } from './candidates.js';
import type { ParsedDocument, ParsedTextNode } from './internal.js';
import { buildRangeIndex, type RangeIndex } from './ranges.js';
import {
  isBareFunctionWord,
  isClausePredicateAt,
  isProvenNameSubject,
  isSupportingDeterminer,
  isThirdPersonLike,
  type TermToken,
} from './term-proof.js';
import type { SourceRange } from './types.js';

/** Copulas, auxiliaries and modals that are finite without an `-ed` or `-s`
 * spelling. A present one ends the search: the sentence is not past tense. */
const AUXILIARIES = new Set(
  (
    'is are am was were be been being has have had do does did can could may ' +
    'might must will would shall should'
  ).split(' '),
);

const PAST_AUXILIARIES = new Set(['was', 'were', 'had', 'did']);

/** Common words whose spelling ends in `ed` but whose base form is not a
 * past tense (`need`, `seed`, `proceed`). Without this closed grammatical
 * set, `Cells need energy` would read as a past-tense narrative.
 */
const NON_PAST_ED = new Set(
  (
    'need seed feed speed indeed proceed succeed exceed bleed breed weed deed ' +
    'heed reed steed creed greed tweed hundred sacred naked wicked rugged jagged ' +
    'beloved blessed bed red shed sled wed'
  ).split(' '),
);

const PREPOSITIONS = new Set(
  (
    'of in on at by from with without within into onto upon over under above below ' +
    'between through during before after against about around behind beside beyond ' +
    'across per via as than'
  ).split(' '),
);

/** Finite irregular past forms. Participles that are only adjectival
 * (`written`, `taken`, `known`) are deliberately absent; a reduced relative
 * is not a finite predicate. */
const IRREGULAR_PAST = new Set(
  (
    'began ran went came became saw knew thought made took gave found held kept ' +
    'left led met paid read rose sent spent stood taught told wrote built bought ' +
    'caught chose drew drove fell fought flew forgot got grew heard hid hit lost ' +
    'meant put said sold sought spoke stole struck swam threw understood won wore ' +
    'bit broke brought drank ate fed felt sang slept agreed freed'
  ).split(' '),
);

function isPastForm(token: TermToken): boolean {
  if (token.cls !== 'word') return false;
  const word = token.normalized;
  if (PAST_AUXILIARIES.has(word)) return true;
  if (IRREGULAR_PAST.has(word)) return true;
  return word.endsWith('ed') && word.length > 3 && !NON_PAST_ED.has(word);
}

function isPresentAuxiliary(token: TermToken): boolean {
  return token.cls === 'word' && AUXILIARIES.has(token.normalized);
}

/**
 * Which finite predicate this token is, if any. The caller only invokes this
 * after it has seen a subject, so a sentence-initial plural noun is never
 * mistaken for a third-person verb.
 */
function predicateTenseAt(
  tokens: readonly TermToken[],
  index: number,
): 'past' | 'present' | null {
  const token = tokens[index];
  if (!token || token.cls !== 'word') return null;
  const previous = tokens[index - 1];
  // A determiner immediately before the word makes it an attributive
  // participle or modifier (`A sorted array`, `The completed survey`), not the
  // predicate of the sentence.
  if (previous && isSupportingDeterminer(tokens, index - 1)) return null;
  // A preposition governs a nominal, not a predicate. Other function words do
  // not block the predicate: `Students then wrote` has an adverb between the
  // subject and its past-tense verb.
  if (previous && PREPOSITIONS.has(previous.normalized)) return null;
  if (isPresentAuxiliary(token)) {
    return PAST_AUXILIARIES.has(token.normalized) ? 'past' : 'present';
  }
  if (isPastForm(token)) {
    // `The report written by the committee` is a reduced relative; `by`
    // marks the participle, and the finite predicate follows later.
    const next = tokens[index + 1];
    if (next?.normalized === 'by') return null;
    return 'past';
  }
  if (isThirdPersonLike(token)) return 'present';
  if (isClausePredicateAt(tokens, index)) return 'present';
  return null;
}

/** A subject token starts the clause: content-shaped and not a function word. */
function isSubjectStartToken(token: TermToken): boolean {
  if (token.cls !== 'word') return false;
  if (isBareFunctionWord(token)) return false;
  if (STOPWORDS.has(token.normalized)) return false;
  return true;
}

/**
 * True when the clause subject contains a proper name. A capitalized word
 * after the sentence's first token is a name (`Estates-General`, `Third`); a
 * sentence-initial single word is a name only when the term grammar proves
 * it (`Paris was`, `Hardy Weinberg works`), which keeps `Students compared`
 * and `The readings were` on the narrative side.
 */
function hasProperNameSubject(
  tokens: readonly TermToken[],
  from: number,
  predicateIndex: number,
): boolean {
  for (let index = from; index < predicateIndex; index += 1) {
    const token = tokens[index];
    if (!token || token.cls !== 'word') continue;
    if (index > from && /^\p{Lu}/u.test(token.text)) return true;
    if (index === from && token.acronym) return true;
  }
  for (let head = from; head < predicateIndex; head += 1) {
    if (isProvenNameSubject(tokens, from, head)) return true;
  }
  return false;
}

/** True when this sentence starts with a past-tense finite predicate and its
 * subject has no proper name. */
function isNarrativeSentence(tokens: readonly TermToken[], from: number, to: number): boolean {
  let seenSubject = false;
  for (let index = from; index < to; index += 1) {
    const token = tokens[index];
    if (!token) continue;
    if (!seenSubject) {
      if (isSubjectStartToken(token)) seenSubject = true;
      continue;
    }
    const tense = predicateTenseAt(tokens, index);
    if (tense === null) continue;
    if (tense === 'present') return false;
    return !hasProperNameSubject(tokens, from, index);
  }
  return false;
}

/** Words whose trailing period is an abbreviation, not a sentence end:
 * titles ("Prof. Lee said…"), months ("Jan. 5"), and similar closed forms
 * that routinely precede a capitalised continuation in study notes. */
const ABBREVIATION_WORDS = new Set(
  (
    'mr mrs ms dr prof sr jr st vs etc fig figs eq no nos ca approx al inc ltd corp dept univ assn bros ph md ' +
    'jan feb mar apr jun jul aug sep sept oct nov dec sen rep gov pres col gen capt lt sgt rev hon atty'
  ).split(/\s+/),
);

function endsWithAbbreviation(raw: string): boolean {
  // The match must end in a period; checking first keeps the unanchored
  // pattern from rescanning a long unpunctuated fragment at every position.
  if (!raw.trimEnd().endsWith('.')) return false;
  const word = /([A-Za-z][A-Za-z.]*)\.$/.exec(raw.trimEnd());
  if (!word) return false;
  const text = word[1] as string;
  // A bare initial ("J. Smith") or a dotted form ("U.S. lab", "e.g. this")
  // never ends a sentence here.
  if (text.length === 1) return true;
  if (text.includes('.') && text.split('.').every((part) => part.length === 1)) return true;
  return ABBREVIATION_WORDS.has(text.toLowerCase());
}

function sentenceRanges(node: ParsedTextNode): SourceRange[] {
  const ranges: SourceRange[] = [];
  // A boundary is terminal punctuation followed by whitespace or the end, so
  // decimal points (`1.0`) stay inside their sentence.
  const sentenceRe = /[^.!?]*(?:[.!?]+(?=\s|$)|$)/gu;
  const matches = [...node.text.matchAll(sentenceRe)];
  for (let i = 0; i < matches.length; i += 1) {
    let raw = (matches[i] as RegExpMatchArray)[0];
    if (raw.trim().length === 0) continue;
    const firstIndex = (matches[i] as RegExpMatchArray).index ?? 0;
    // Join abbreviation fragments to the sentence they belong to: splitting
    // at "Prof." would judge "Lee said…" with a nameless subject and mark a
    // named person's fact as classroom staging.
    while (i + 1 < matches.length && endsWithAbbreviation(raw)) {
      i += 1;
      raw += (matches[i] as RegExpMatchArray)[0];
    }
    const last = matches[i] as RegExpMatchArray;
    const leading = raw.length - raw.trimStart().length;
    const trailing = raw.length - raw.trimEnd().length;
    const start = node.range.start + firstIndex + leading;
    const end = node.range.start + (last.index ?? 0) + last[0].length - trailing;
    if (end > start) ranges.push({ start, end });
  }
  return ranges;
}

/** Source ranges of narrative sentences in the document's prose blocks. */
export function narrativeSentenceRanges(parsed: ParsedDocument): SourceRange[] {
  const skippedBlocks = new Set(
    parsed.blocks
      .filter((block) => block.type === 'heading' || block.isTableHeader === true)
      .map((block) => block.blockId),
  );
  const ranges: SourceRange[] = [];
  for (const node of parsed.textNodes) {
    if (skippedBlocks.has(node.blockId)) continue;
    const tokens = tokenizeNode(node);
    if (tokens.length === 0) continue;
    const base = node.range.start;
    const quantities = quantityLocalRanges(node).map((quantity) => ({
      start: quantity.start + base,
      end: quantity.end + base,
    }));
    for (const range of sentenceRanges(node)) {
      // A sentence carrying a quantity reports a measured result, not
      // classroom staging, whatever tense it uses.
      if (quantities.some((quantity) => quantity.start < range.end && range.start < quantity.end)) continue;
      const from = tokens.findIndex((token) => token.start >= range.start);
      if (from < 0) continue;
      let to = from;
      while (to < tokens.length && (tokens[to] as TermToken).start < range.end) to += 1;
      if (to - from < 2) continue;
      if (isNarrativeSentence(tokens, from, to)) ranges.push(range);
    }
  }
  return ranges;
}

/** One index all automatic selection paths consult before offering a term. */
export function buildNarrativeRangeIndex(parsed: ParsedDocument): RangeIndex {
  return buildRangeIndex(narrativeSentenceRanges(parsed));
}

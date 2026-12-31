/**
 * Definition recognition: what text can be a card term, and how a sentence,
 * list item or bold run becomes a term/definition pair. This module owns the
 * lexical confidence rules; `card-extraction.ts` decides whether a recognized
 * pair is allowed in the source context.
 */

import { STOPWORDS, tokenizeNode } from './candidates.js';
import { COMMON_CLAUSE_VERBS, isPointerDefinition, isPointerSentence } from './illustrative.js';
import type { ParsedTextNode } from './internal.js';
import { normalizeAnswer } from './normalize.js';
import { enumerateNominalAmbiguityRuns, hasPluralSubjectBeforePredicate, isClausePredicateAt, isProvablyFiniteVerbAt } from './term-proof.js';
import { hasUnsafe, plain, wordsIn } from './card-text.js';

const DEFINITION_VERB =
  /^(?<term>.+?)\s+(?<verb>means|is called|is known as|refers to|is defined as|is|are)\s+(?<rest>.+)$/u;

const LINKING_VERBS = new Set([
  'is', 'are', 'was', 'were', 'becomes', 'become', 'remains', 'remain', 'seems', 'seem',
]);

/** Words that continue a subject noun phrase rather than starting its predicate. */
const PREPOSITIONS = new Set([
  'of', 'for', 'in', 'on', 'at', 'by', 'with', 'from', 'to', 'between', 'during', 'after',
  'before', 'under', 'over', 'within', 'across', 'through', 'per', 'via', 'about', 'into',
]);

/** Irregular past forms a sentence-fact predicate may start with. Regular
 * `-ed` predicates are detected by shape. */
const IRREGULAR_PAST = new Set([
  'was', 'were', 'became', 'began', 'bred', 'brought', 'built', 'chose', 'came', 'did',
  'drew', 'drove', 'fell', 'felt', 'found', 'gave', 'got', 'grew', 'had', 'heard', 'held',
  'kept', 'knew', 'led', 'left', 'lost', 'made', 'meant', 'met', 'paid', 'ran', 'read',
  'rose', 'said', 'saw', 'sent', 'set', 'shone', 'showed', 'spoke', 'spent', 'stood',
  'told', 'took', 'understood', 'went', 'won', 'wore', 'wrote',
]);

/** Determiners and possessives that introduce a fresh noun phrase inside a
 * would-be term unless a preposition licenses them (`derivative of a function`). */
const INNER_DETERMINERS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'its', 'their', 'his', 'her',
  'our', 'your', 'my', 'some', 'any', 'each', 'every', 'most', 'many', 'several',
  'both', 'all',
]);

/** Determiners and possessives that commonly open a predicate's object. */
const OBJECT_STARTERS = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'its', 'their', 'his', 'her',
  'our', 'your', 'my', 'some', 'any', 'each', 'every', 'most', 'many', 'several',
  'two', 'three', 'four', 'five', 'both', 'all',
]);

/** Function words that can follow a plural subject without being its predicate.
 * A base-form predicate (`verbs take…`) is the remaining content word. */
const NON_PREDICATE_BASE = new Set([
  ...OBJECT_STARTERS,
  ...LINKING_VERBS,
  'that', 'which', 'who', 'whom', 'whose', 'where', 'when', 'why', 'how', 'whether',
  'if', 'such', 'because', 'while', 'although', 'though', 'since', 'unless', 'until',
  'than', 'as', 'so', 'but', 'and', 'or', 'nor', 'not', 'also', 'then', 'there', 'here',
  'it', 'they', 'we', 'you', 'he', 'she',
]);

/** Common base-form predicates. A plural subject followed by one of these is
 * a complete sentence fact even when its object opens with a content word
 * rather than a determiner (`Neurons transmit electrical signals`). The list
 * only disambiguates the word after a plural subject; noun compounds are not
 * affected because the branch is unreachable unless the previous word already
 * looks plural. */
const PLURAL_SUBJECT_PREDICATES = new Set([
  'absorb', 'accelerate', 'accept', 'account', 'add', 'affect', 'alter', 'apply',
  'attach', 'bind', 'break', 'build', 'calculate', 'capture', 'carry', 'cause',
  'change', 'combine', 'compare', 'conduct', 'connect', 'consist', 'contain',
  'continue', 'control', 'convert', 'create', 'decrease', 'define', 'depend',
  'describe', 'determine', 'diffuse', 'display', 'divide', 'emit', 'enable',
  'enter', 'equal', 'exchange', 'export', 'express', 'form', 'generate', 'give',
  'grow', 'help', 'hold', 'import', 'improve', 'include', 'increase', 'inhibit',
  'involve', 'keep', 'lack', 'lead', 'lower', 'maintain', 'make', 'mean',
  'measure', 'mediate', 'move', 'need', 'occur', 'open', 'operate', 'pass',
  'prevent', 'produce', 'provide', 'pump', 'raise', 'reach', 'receive', 'record',
  'reduce', 'regulate', 'release', 'remain', 'remove', 'require', 'resist',
  'respond', 'result', 'retain', 'return', 'send', 'show', 'signal', 'store',
  'supply', 'support', 'synthesize', 'take', 'transfer', 'transmit', 'transport',
  'trigger', 'use', 'work',
]);

/** Verb bases whose noun-like stems can hide a common 3sg predicate from the
 * positional finite proof (`law of thermodynamics states`). */
const FINITE_PREDICATE_BASES = new Set(['state']);

/** Best-effort singular stem used only to distinguish a 3sg predicate from a
 * plural noun object; it is not a general morphology layer. */
const pluralBase = (word: string): string => {
  if (/ies$/u.test(word)) return `${word.slice(0, -3)}y`;
  if (/(?:ches|shes|sses|xes|zes)$/u.test(word)) return word.slice(0, -2);
  return word.replace(/s$/u, '');
};
const LEADING_SKIP = new Set([
  'it', 'this', 'that', 'these', 'those', 'there', 'here', 'they', 'he', 'she', 'we', 'you', 'i',
  'when', 'if', 'while', 'because', 'although', 'so', 'but', 'and', 'or', 'then', 'first', 'next',
  'what', 'which', 'who', 'why', 'how', 'rule', 'note', 'remember', 'tip'
]);

/** Relative and subordinate markers that introduce a dependant clause. A
 * term containing one is a clause fragment, not the subject of a definition:
 * `Fermentation regenerates NAD+ when oxygen` must not be split at the `is`
 * inside `when oxygen is unavailable`. */
const CLAUSE_MARKERS = new Set([
  'when', 'if', 'that', 'which', 'who', 'whom', 'whose', 'where', 'why', 'how',
  'because', 'while', 'although', 'though', 'since', 'unless', 'until',
  'whether', 'whereas',
]);

/** Coordinators and subordinators that cannot end a complete term. */
const CLAUSE_CONNECTORS = new Set([
  'and', 'or', 'but', 'so', 'yet', 'nor', 'then', 'while', 'whereas', 'because',
  'although', 'though',
]);

/** Closed list of generic sentence subjects. This only applies to definition
 * sentences whose term was inferred from grammar (`A process is spontaneous…`),
 * never to an explicitly marked term (`**Process** is…`, a list entry or a
 * table cell). Those markers mean the author chose the term deliberately.
 */
const GENERIC_SENTENCE_TERMS = new Set([
  'process', 'processes', 'thing', 'things', 'system', 'systems',
  'result', 'results', 'form', 'forms', 'part', 'parts', 'type', 'types',
  'way', 'ways'
]);

export type DefinitionCandidate = {
  term: string;
  definition: string;
  /** Offsets of the kept text inside the sentence/unit it was read from. */
  termIndex: number;
  definitionIndex: number;
  /** The author wrote `**term**: definition` or `**term** — definition`.
   * Unlike a term inferred from prose, this card is explicit and its text is
   * preserved even when it contains protected Markdown. */
  explicit?: boolean;
};

export function trimDefinition(rest: string): string {
  // Keep the first clause: "X means A, while Y means B" teaches A for X.
  // A comma plus a coordinator starts a new clause too; keeping it would make
  // the card say `vacuole => stores water, and the chloroplast captures light`.
  const firstClause = rest.split(
    /;\s+|,\s+(?=(?:and|then|while|whereas|but|so|which)\b)/u,
  )[0] as string;
  return firstClause.replace(/\s*[.;:!?]+$/u, '').trim();
}

/** Longest explicit card term, matching the import/API field limit. */
const MAX_EXPLICIT_TERM = 1_000;

/** An explicit card is author-chosen; only storage's field limit applies. */
export function isExplicitTerm(term: string): boolean {
  const p = plain(term);
  return p.length > 0 && p.length <= MAX_EXPLICIT_TERM;
}

/** Confidence rules for a term inferred from prose. */
export function isGoodTerm(term: string): boolean {
  const p = plain(term);
  if (!p) return false;
  // Inferred terms may contain code, links or math only when the term is a
  // complete math span; explicit cards are handled by isExplicitTerm instead.
  if (hasUnsafe(term) && !/^\$[^$]+\$$/.test(term.trim())) return false;
  const words = p.split(' ');
  if (words.length > 5 || p.length > 60) return false;
  const first = (words[0] as string).toLowerCase();
  // `First` alone is a sequence marker, but in a noun phrase it is an ordinal
  // (`first law of thermodynamics`, as `second law…` already is) (#371).
  if (LEADING_SKIP.has(first) && !(first === 'first' && words.length > 1)) return false;
  // A term ending in a coordinator or preposition is the tail of a clause or
  // an incomplete noun phrase, not a subject: `Mitochondria produce ATP, and`,
  // `Enzymes lower activation energy, so` and `membranes of` are fragments the
  // card must never create.
  const last = (words[words.length - 1] as string).toLowerCase();
  if (words.length > 1 && (CLAUSE_CONNECTORS.has(last) || PREPOSITIONS.has(last))) {
    return false;
  }
  if (words.length === 1 && (STOPWORDS.has(first) || [...p].filter((c) => /\p{L}|\p{N}/u.test(c)).length < 2)) return false;
  return true;
}

/** An inferred term must be a noun phrase, not a clause that happens to end
 * before a linking verb. `Fermentation regenerates NAD+ when oxygen is
 * unavailable…` and `The enzyme that is encoded…` both contain a predicate or
 * a dependent-clause marker before the cue; the definition sentence splitter
 * may not treat that cue as the card's definition. */
function hasClauseBoundary(term: string): boolean {
  const words = plain(term).split(' ').filter(Boolean);
  if (words.some((word, index) => index > 0 && CLAUSE_MARKERS.has(word.toLowerCase()))) {
    return true;
  }
  // A lowercase determiner after the first content word opens a fresh noun
  // phrase, as in a zero relative (`energy release the cells produce`). One
  // licensed by a preposition remains part of the term (`derivative of a
  // function`); a capitalized epithet such as `Alexander the Great` does not.
  for (let index = 1; index < words.length; index += 1) {
    const word = (words[index] as string).replace(/[^\p{L}'-]/gu, '').toLowerCase();
    const before = (words[index - 1] as string).replace(/[^\p{L}'-]/gu, '').toLowerCase();
    const after = (words[index + 1] as string | undefined)?.replace(/[^\p{L}'-]/gu, '') ?? '';
    if (
      INNER_DETERMINERS.has(word) &&
      !PREPOSITIONS.has(before) &&
      (after === '' || /^\p{Ll}/u.test(after))
    ) {
      return true;
    }
  }
  const node: ParsedTextNode = {
    nodeId: 'term-proof',
    blockId: 'term-proof',
    text: term,
    range: { start: 0, end: term.length },
    context: {
      inStrong: false,
      inEmphasis: false,
      inLink: false,
      inListItem: false,
      inBlockquote: false,
      inTableCell: false,
    },
  };
  const tokens = tokenizeNode(node);
  // The final token is the term's head. A plural head can look finite to the
  // prover's positional check (`Regular -ar verbs`), so only an internal
  // predicate proves the term is a clause.
  return tokens.some(
    (_token, index) =>
      index > 0 &&
      index < tokens.length - 1 &&
      // A possessive (`Le Chatelier's`) is never the finite verb that ends a term.
      !/['’]/u.test(_token.text) &&
      isProvablyFiniteVerbAt(tokens, index),
  );
}

export function cleanTerm(term: string): string {
  return term.trim().replace(/^(the|a|an)\s+/i, '').replace(/[:,]$/, '').trim();
}

export function definitionFrom(sentence: string): DefinitionCandidate | null {
  const bold = /^(\*\*|__)(.+?)\1\s*((?:[:–—-])\s+|\s+(?:means|is called|is known as|refers to|is defined as|is|are)\s+)(.+)$/u.exec(sentence);
  if (bold) {
    const term = bold[2] as string;
    // A colon or dash is the card-list spelling used by notes export; the
    // definition is the author's text, so keep it verbatim. "**Term** means …"
    // is prose and still gets the inferred first-clause treatment.
    const explicit = /^[:–—-]/u.test(bold[3] as string);
    const definition = explicit
      ? (bold[4] as string).trim()
      : trimDefinition(bold[4] as string);
    if (!explicit && isPointerDefinition(definition)) return null;
    if ((explicit || isGoodTerm(term)) && wordsIn(definition).length >= (explicit ? 1 : 2)) {
      const termIndex = bold[0].indexOf(term);
      const definitionIndex = bold[0].lastIndexOf(definition);
      return {
        term,
        definition,
        explicit,
        termIndex: termIndex >= 0 ? termIndex : 0,
        definitionIndex:
          definitionIndex >= 0
            ? definitionIndex
            : Math.max(0, sentence.length - definition.length),
      };
    }
  }
  // A pointer can be the main predicate even when a dependant clause gives
  // the sentence an earlier linking verb (`When light is available, … is
  // discussed in Chapter 2`). Reject it at the inferred-definition boundary,
  // not only when the pointer happens to open the definition text.
  if (isPointerSentence(sentence)) return null;
  const m = DEFINITION_VERB.exec(sentence);
  if (m?.groups) {
    const rawTerm = m.groups.term as string;
    const term = cleanTerm(rawTerm);
    const definition = trimDefinition(m.groups.rest as string);
    const startsCapital = /^[\p{Lu}*$]/u.test(rawTerm.trim());
    if (
      startsCapital &&
      isGoodTerm(term) &&
      !hasClauseBoundary(term) &&
      !/[,;]/.test(term) &&
      !GENERIC_SENTENCE_TERMS.has(normalizeAnswer(term)) &&
      !isPointerDefinition(definition) &&
      wordsIn(definition).length >= 2
    ) {
      const termIndex = rawTerm.indexOf(term);
      const definitionIndex = m[0].lastIndexOf(definition);
      return {
        term,
        definition,
        termIndex: termIndex >= 0 ? termIndex : 0,
        definitionIndex:
          definitionIndex >= 0
            ? definitionIndex
            : Math.max(0, sentence.length - definition.length),
      };
    }
  }
  return null;
}

/** A proper noun survives inside a subject after its leading article. Lower-
 * case sentence-initial words do not count: `Students` is not a proper name. */
function hasProperSubject(subject: string): boolean {
  const core = subject.replace(/^(?:The|A|An)\s+/u, '');
  return /[\p{Lu}]/u.test(core.slice(1));
}

function isPastPredicate(word: string): boolean {
  return IRREGULAR_PAST.has(word) || /ed$/u.test(word);
}

/** A trailing `s` is not enough: `apparatus`, `analysis` and `glass` are
 * singular nouns whose spelling ends in the plural letter, and `-ics` words
 * (`thermodynamics`, `physics`) name one field. These spelling classes are
 * never English plural endings, so a multi-word subject
 * (`Golgi apparatus modifies…`) keeps its head instead of splitting after it. */
function isPluralLooking(word: string): boolean {
  return /s$/u.test(word) && !/(?:us|is|ss|ics)$/u.test(word);
}

/**
 * A sentence-form fact: `Term <finite predicate> …`, where the subject is a
 * short noun phrase. This is the shape most notes use for key facts
 * (`Glycolysis splits glucose…`, `A buffer resists pH change…`), and it is
 * deliberately narrower than a clause parser:
 *
 * - Present-tense predicates are facts.
 * - Past-tense predicates are narrative unless the subject is a proper name
 *   (`The Third Estate declared itself…` is history; `The class worked…` is
 *   not a fact card).
 * - A plural subject followed by a base-form predicate (`verbs take…`,
 *   `Neurotransmitters cross…`) splits before the predicate, not the plural.
 */
export function sentenceFact(sentence: string): DefinitionCandidate | null {
  const text = sentence.trim();
  // A fragment is not a fact sentence; it has no complete predicate.
  if (!text || !/[.!?]["'”’)\]]?$/u.test(text)) return null;
  // A parenthetical aside is not a fact sentence (`(This is a note.)` must not
  // become the term `(This`), but a term may open with a bracket (`(R)-ibuprofen`).
  if (text.startsWith('(') && !/^\([^()]*\)[^\s.!?]*\s+\S/.test(text)) return null;
  if (text.includes('**') || text.includes('__')) return null;
  if (isPointerSentence(text)) return null;
  const words = [...text.matchAll(/\S+/g)].map((m) => ({
    text: m[0] as string,
    start: m.index ?? 0,
  }));
  if (words.length < 4) return null;

  let sentenceTokens: ReturnType<typeof tokenizeNode> | null = null;
  let ambiguityRuns: ReturnType<typeof enumerateNominalAmbiguityRuns> | null = null;
  const ensureTokens = (): NonNullable<typeof sentenceTokens> => {
    if (sentenceTokens === null) {
      const node: ParsedTextNode = {
        nodeId: 'sentence-fact',
        blockId: 'sentence-fact',
        text,
        range: { start: 0, end: text.length },
        context: {
          inStrong: false,
          inEmphasis: false,
          inLink: false,
          inListItem: false,
          inBlockquote: false,
          inTableCell: false,
        },
      };
      sentenceTokens = tokenizeNode(node);
      ambiguityRuns = enumerateNominalAmbiguityRuns(node, sentenceTokens);
    }
    return sentenceTokens;
  };
  const tokenAtWord = (i: number) => ensureTokens().find((candidate) => candidate.start === words[i]?.start);
  /** Split before the predicate of a plural-headed subject. The term-proof
   * layer already marks a compound head's complete window
   * (`… membrane proteins`); a plain head (`… glucose transporters`) needs a
   * known base-form predicate to prove the next word is not its object.
   * Nothing is split when neither signal is present. */
  const subjectSplit = (i: number): DefinitionCandidate | null => {
    const tokens = ensureTokens();
    const token = tokenAtWord(i);
    if (token === undefined) return null;
    const run = ambiguityRuns?.find((candidate) => candidate.from === 0 && candidate.to >= token.idx);
    const end = run?.to ?? token.idx;
    const predicate = tokens[end + 1];
    if (predicate === undefined) return null;
    // A plain plural head needs a known base-form predicate (`transporters
    // move`); without one the following noun is more likely an object
    // (`pathway moves cargo`), so keep the existing split at the head.
    if (run === undefined && !COMMON_CLAUSE_VERBS.has(predicate.normalized)) return null;
    if (
      isPastPredicate(predicate.normalized) &&
      !hasProperSubject(text.slice(0, predicate.start).trim())
    ) {
      return null;
    }
    const at = words.findIndex((candidate) => candidate.start === predicate.start);
    return at > 0 ? splitAt(at) : null;
  };

  const bare = (i: number): string =>
    (words[i]?.text ?? '').replace(/[^\p{L}'-]/gu, '').toLowerCase();
  /** Whether a plural-looking token is inside the subject's prepositional
   * postmodifier rather than being the subject head itself. Adjectives and
   * determiners can sit between the preposition and its object (`in biological
   * membranes`, `in the membranes`), so look backward through the contiguous
   * subject instead of checking only the immediately previous word. */
  const insideSubjectPrepositionalPhrase = (index: number): boolean => {
    for (let i = index - 1; i >= 0; i -= 1) {
      if (/[,;:]/.test(words[i]?.text ?? '')) return false;
      if (PREPOSITIONS.has(bare(i))) return true;
    }
    return false;
  };
  const splitAt = (index: number): DefinitionCandidate | null => {
    const subjectText = text.slice(0, words[index]?.start ?? 0).trim();
    const predicateText = text.slice(words[index]?.start ?? 0).trim();
    const term = cleanTerm(subjectText);
    const definition = trimDefinition(predicateText);
    if (isPointerDefinition(definition)) return null;
    if (!isGoodTerm(term) || hasClauseBoundary(term) || wordsIn(definition).length < 2) return null;
    if (GENERIC_SENTENCE_TERMS.has(normalizeAnswer(term))) return null;
    return {
      term,
      definition,
      termIndex: text.indexOf(term),
      definitionIndex: text.lastIndexOf(definition),
    };
  };

  for (let i = 1; i < words.length - 1; i += 1) {
    // An apostrophe token is a possessive or a foreign contraction
    // (`d’états`), never the finite predicate this English sentence splitter
    // is looking for. Splitting there produced half a French clause as the
    // card term (`L’entropie mesure le nombre`).
    if (/['’]/u.test(words[i]?.text ?? '')) continue;
    const word = bare(i);
    if (!word) continue;
    // A capitalised word after the first token is a name or adjective, not a
    // sentence-initial past predicate (`A Brønsted acid…`).
    if (/^\p{Lu}/u.test(words[i]?.text ?? '')) continue;
    const subject = text.slice(0, words[i]?.start ?? 0).trim();
    const proper = hasProperSubject(subject);

    if (LINKING_VERBS.has(word)) {
      if ((word === 'was' || word === 'were') && !proper) return null;
      return splitAt(i);
    }
    if (isPastPredicate(word)) {
      return proper ? splitAt(i) : null;
    }
    if (isPluralLooking(word)) {
      const next = bare(i + 1);
      // `The readings were recorded`: a plural subject head, not a predicate.
      if (LINKING_VERBS.has(next)) continue;
      // A preposition continues the subject (`Newton's laws of motion`), but
      // only when this plural-looking word is not itself the proved finite
      // predicate (`reaction depends on…`, `buffer resists at…`).
      if (PREPOSITIONS.has(next)) {
        const token = tokenAtWord(i);
        if (token === undefined || !isClausePredicateAt(ensureTokens(), token.idx)) continue;
      }
      // A plural noun inside the subject's prepositional phrase is not the
      // subject head (`protein in membranes transmit`). A plural outer head
      // also cannot take this `-s` form as its predicate. Leave those objects
      // unsplit; the predicate iteration below can still keep the complete
      // subject when its real head is plural. A singular outer head can take
      // the form as a 3sg predicate, but only with lexical or positional
      // predicate evidence (`law of thermodynamics states`, not `cells that`).
      const currentToken = tokenAtWord(i);
      const base = pluralBase(word);
      const finitePredicate =
        COMMON_CLAUSE_VERBS.has(base) ||
        PLURAL_SUBJECT_PREDICATES.has(base) ||
        FINITE_PREDICATE_BASES.has(base) ||
        (currentToken !== undefined && isProvablyFiniteVerbAt(ensureTokens(), currentToken.idx));
      const afterBoundary = bare(i + 2);
      const relativeObjectBoundary =
        (next === 'that' || next === 'which' || next === 'who') &&
        (COMMON_CLAUSE_VERBS.has(afterBoundary) || PLURAL_SUBJECT_PREDICATES.has(afterBoundary));
      const pluralOuterSubject =
        currentToken !== undefined &&
        hasPluralSubjectBeforePredicate(ensureTokens(), currentToken.idx);
      const followedByBasePredicate =
        COMMON_CLAUSE_VERBS.has(next) || PLURAL_SUBJECT_PREDICATES.has(next);
      const suppressPrepositionalObject =
        pluralOuterSubject || !finitePredicate || relativeObjectBoundary || followedByBasePredicate;
      if (insideSubjectPrepositionalPhrase(i) && suppressPrepositionalObject) {
        continue;
      }
      // A plural head followed by a base-form predicate is the subject of that
      // predicate (`… proteins regulate…`, `… transporters move…`). Split
      // before the predicate so the seed keeps the complete subject instead
      // of cutting the head noun off.
      const nextIsBase =
        next !== '' &&
        !NON_PREDICATE_BASE.has(next) &&
        !isPastPredicate(next) &&
        !isPluralLooking(next) &&
        !/ing$/u.test(next);
      if (nextIsBase) {
        // `the energy release cells produce is rapid`: a base-form word
        // directly before the real linking predicate belongs to a zero
        // relative clause, not to the main clause.
        if (LINKING_VERBS.has(bare(i + 2))) return null;
        const subject = subjectSplit(i);
        if (subject) return subject;
        // `Regular -ar verbs take a set`: the base predicate's determiner-led
        // object is evidence for the plural head, so split at the predicate on
        // the next iteration instead of at the head.
        if (i + 2 < words.length && OBJECT_STARTERS.has(bare(i + 2))) continue;
      }
      return splitAt(i);
    }
    const token = tokenAtWord(i);
    // Present-tense plural subjects take a base-form predicate (`verbs take…`).
    // A listed predicate is enough even when its object is a bare content
    // word (`Neurons transmit electrical signals`); requiring a determiner
    // made the loop continue into the object and split at its plural head.
    if (
      isPluralLooking(bare(i - 1)) &&
      !NON_PREDICATE_BASE.has(word) &&
      !PREPOSITIONS.has(word) &&
      i + 1 < words.length &&
      (OBJECT_STARTERS.has(bare(i + 1)) || PLURAL_SUBJECT_PREDICATES.has(word)) &&
      token !== undefined &&
      hasPluralSubjectBeforePredicate(ensureTokens(), token.idx)
    ) {
      return splitAt(i);
    }
    // A listed base-form predicate after a content word is the sentence's verb
    // (`Newton's laws of motion describe…`) only when the complete subject has
    // a plural head. The word immediately before the predicate can be the
    // object of a prepositional postmodifier (`motion` in `laws of motion`),
    // so the term-proof layer decides subject-number agreement. A function word
    // before the candidate means it is part of the subject; a content word
    // after it means it may still be a compound noun (`… transport pump moves`),
    // so only split when the next word is a real clause boundary. A coordinator
    // is not one: `transport and storage system` is a coordinated compound,
    // not `membrane` plus a predicate (#371).
    const nextWord = bare(i + 1);
    const compoundContinuation =
      nextWord === 'and' || nextWord === 'or' || nextWord === 'nor' || nextWord === 'but';
    if (
      i > 1 &&
      COMMON_CLAUSE_VERBS.has(word) &&
      !STOPWORDS.has(bare(i - 1)) &&
      !NON_PREDICATE_BASE.has(word) &&
      token !== undefined &&
      hasPluralSubjectBeforePredicate(ensureTokens(), token.idx) &&
      (nextWord === '' || (NON_PREDICATE_BASE.has(nextWord) && !LINKING_VERBS.has(nextWord) && !compoundContinuation))
    ) {
      return splitAt(i);
    }
  }
  return null;
}

export function listDefinition(text: string): DefinitionCandidate | null {
  // A colon or dash needs a space after it (so `10:30` is no card); a tab is enough alone.
  const m = /^(.{2,60}?)(?:\s*(?::|\s[–—-])\s+|[ ]*\t\s*)(.+)$/u.exec(text);
  if (!m) return null;
  const term = cleanTerm(m[1] as string);
  const definition = trimDefinition(m[2] as string);
  if (!isGoodTerm(term) || wordsIn(definition).length < 1) return null;
  const termIndex = m[1].indexOf(term);
  const definitionIndex = m[0].lastIndexOf(definition);
  return {
    term,
    definition,
    termIndex: termIndex >= 0 ? termIndex : 0,
    definitionIndex:
      definitionIndex >= 0 ? definitionIndex : Math.max(0, text.length - definition.length),
  };
}

/** Labels that open a line without naming something to learn. */
const LINE_LABELS = new Set([
  'question', 'answer', 'example', 'examples', 'homework', 'date', 'due', 'time', 'place', 'location', 'author', 'teacher', 'name', 'topic', 'subject',
  'chapter', 'page', 'source', 'sources', 'reference', 'references', 'summary', 'warning', 'important',
]);

/**
 * A plain paragraph typed as a glossary: every line is `Term: definition`
 * (or the dash and tab forms pasted glossaries arrive in).
 * One line that isn't makes the whole paragraph ordinary prose, so a colon
 * inside a sentence never becomes a card.
 */
export function definitionLines(text: string): DefinitionCandidate[] | null {
  const out: DefinitionCandidate[] = [];
  let offset = 0;
  for (const line of text.split('\n')) {
    const start = offset + (line.length - line.trimStart().length);
    offset += line.length + 1;
    if (!line.trim()) continue;
    // `**Term**: …` lines are explicit cards and keep their own path.
    const def = /^(?!\*\*|__)[^:\t]{2,60}(?::\s|\s[–—-]\s|\t)/u.test(line.trim()) ? listDefinition(line.trim()) : null;
    if (
      !def ||
      /[,;.!?]/u.test(def.term) ||
      LINE_LABELS.has(normalizeAnswer(plain(def.term).split(' ')[0] as string)) ||
      hasClauseBoundary(def.term)
    ) {
      return null;
    }
    out.push({ ...def, termIndex: start + def.termIndex, definitionIndex: start + def.definitionIndex });
  }
  return out.length > 0 ? out : null;
}

/**
 * Markup that must never be the *content* of a card. A cloze prompt may show a
 * formula or link as visible context, exactly as the cloze passage does, but a
 * card's answer/term and its definition text stay prose.
 */
export function hasProtectedMarkup(text: string): boolean {
  return /`|\$|https?:\/\/|<[a-z/]|\[[^\]]*\]\(|&(?:[A-Za-z][A-Za-z0-9]{1,31}|#\d{1,7}|#x[0-9A-Fa-f]{1,6});/i.test(
    text,
  );
}

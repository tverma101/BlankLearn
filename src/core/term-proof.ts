import type { ParsedTextNode } from './internal.js';

/**
 * Structural term proof for the cloze selector.
 *
 * This module owns the question "is this span a complete, answerable noun
 * phrase?" It does not know about scoring, difficulty, Markdown context or
 * selection.
 *
 * The proof is a positive, closed noun-phrase grammar:
 *
 *   NP := determiner? (adjective | proper-name)* noun-head (compound-head)*
 *         (('of' | 'in') determiner? (adjective | proper-name)* noun-head ...)*
 *
 * A span is eligible only when every token has a closed-grammar role. A token
 * that could be a finite or non-finite verb form is never a head, and a bare
 * token is a head only in a position that structurally requires a noun
 * (after a determiner, adjective, preposition, numeral, coordinator or
 * predicate). Anything ambiguous is rejected. Precision beats recall: losing
 * a blank is acceptable, a clause or fragment blank is not.
 */

export type TermTokenClass = 'word' | 'number' | 'chemistry' | 'mixed';

/** Shared token shape produced by candidates.ts's tokenizer. */
export type TermToken = {
  text: string;
  start: number;
  end: number;
  node: ParsedTextNode;
  idx: number;
  cls: TermTokenClass;
  normalized: string;
  letters: number;
  digits: number;
  sentenceStart: boolean;
  acronym: boolean;
};

export type PhraseWindow = {
  from: number;
  to: number;
  contentCount: number;
};

/** Terms can be longer than a difficulty's phrase cap. Shadowing uses this
 * wider window so a head, tail, or interior cannot leak as a fragment. It is
 * deliberately wider than any selection phrase cap, including stacked of/in
 * chains; this is a proof boundary, not a density knob. */
export const TERM_SHADOW_MAX_WORDS = 32;

export const STOPWORDS = new Set(
  (
    'a an the and or but if then else when while although though because since unless until so yet for nor ' +
    'of in on at by to from with without within into onto upon over under above below between through during before after against about around behind beside beyond across behind per via ' +
    'i you he she it we they me him her us them my your his its our their mine yours hers ours theirs ' +
    'is are was were be been being am do does did done have has had having will would shall should can could may might must ' +
    'this that these those there here what which who whom whose when where why how ' +
    'all any both each few more most many several much little enough other some such no nor not only own same than too very just also now as ' +
    'one two first second also often always never sometimes usually really quite rather almost already still even ever just merely simply actually basically literally ' +
    'get gets got make makes made take takes took go goes went gone come comes came see sees saw know knows knew think thinks thought ' +
    'called known defined refers mentioned using used use uses say says said tell tells told ask asks asked ' +
    'let lets etc ie eg vs per via amongst among towards toward upon within without across behind beyond plus except but ' +
    'calculate calculates calculated calculating compute computes computed computing determine determines determined determining ' +
    'explain explains explained explaining describe describes described describing define defines defined defining ' +
    'identify identifies identified identifying evaluate evaluates evaluated evaluating solve solves solved solving ' +
    'derive derives derived deriving prove proves proved proven proving compare compares compared comparing ' +
    'contrast contrasts contrasted discussing discuss discusses discussed summarize summarizes summarized summarizing ' +
    'justify justifies justified predict predicts predicted estimate estimates estimated sketch sketches sketched sketching ' +
    'choose chooses chose chosen choosing select selects selected selecting find finds found finding show shows showed shown showing ' +
    'write writes wrote written writing draw draws drew drawn drawing begin begins began beginning ' +
    'carry carries carried carrying move moves moved moving out down up off away back forth positive negative together'
  ).split(/\s+/),
);

/** Determiners that can introduce a noun phrase. `which` only counts at a
 * sentence start: after a comma it normally introduces a relative clause. */
const DETERMINERS = new Set(
  'a an the this these those each every some any no all both my your his her its our their another such which'.split(
    ' ',
  ),
);

const COORDINATORS = new Set(['and', 'or', 'nor', 'but']);

/** Base-form academic verbs that STOPWORDS also carries. A finite verb
 * cannot take a bare verb complement (`transporters move sugars`). */
const BASE_VERB_STOPWORDS = new Set(
  (
    'get make take go come see know think say tell ask let calculate compute determine explain describe define ' +
    'identify evaluate solve derive prove compare contrast discuss summarize justify predict estimate sketch choose ' +
    'select find show write draw begin carry move'
  ).split(/\s+/),
);

/** Prepositions bound a noun phrase on the left. `of` and `in` also extend a
 * term, but only when their complement is itself a proven noun phrase. */
const PREPOSITIONS = new Set(
  (
    'of in on at by to from for with without within into onto upon over under above below between through ' +
    'during before after against about around behind beside beyond across via per as than versus vs ' +
    'minus plus except outside inside above below beneath underneath near along'
  ).split(/\s+/),
);

/** Relative pronouns, auxiliaries, linking verbs and subordinators. A term
 * cannot begin immediately after one of these. Ordinary verb-like stopwords
 * (`moves`, `carry`, `uses`) are deliberately absent so their objects remain
 * reachable. */
const SUBORDINATORS = new Set('when because while if although though since unless until'.split(' '));

const BLOCKING_STOPWORDS = new Set(
  (
    'i you he she it we they me him her us them my your his its our their mine yours hers ours theirs ' +
    'is are was were be been being am do does did done have has had having will would shall should can could may might must ' +
    'that which who whom whose when where why how what if then else while although though because since unless until ' +
    'not only own same than too very just also now there here ' +
    'this that these those'
  ).split(/\s+/),
);

const IRREGULAR_PLURALS = new Set(
  'bacteria mitochondria flagella cilia data media criteria phenomena larvae fungi nuclei stimuli cacti algae genera sera'.split(
    ' ',
  ),
);

const NUMBER_WORDS = new Set(
  'one two three four five six seven eight nine ten first second third'.split(' '),
);

const LINKING_VERBS = new Set(
  'is are was were be been being am has have had do does did can could may might must will would shall should'.split(
    ' ',
  ),
);

/** Base-form predicates whose spelling carries unambiguous noun morphology.
 * `function` ends in `-tion`, so `isStrongSingularNoun` reads it as a noun
 * head in every position. After a plural subject at a clause boundary it is
 * the predicate (`Spindle fibers function during mitosis`); the noun reading
 * splits the subject and exposes its modifier as a half-term or the verb
 * phrase as a blank. The set is deliberately closed: it holds only the
 * spellings that positional evidence alone cannot disambiguate. */
const NOUN_SHAPED_BASE_PREDICATES = new Set(['function']);

/** Auxiliaries that can put a subject before a base-form predicate in a
 * question (`Why does the membrane depolarize?`). Linking verbs are excluded:
 * `ATP is the energy currency` is a noun phrase after a copula, not a clause. */
const SUBJECT_AUXILIARIES = new Set(
  'do does did can could may might must will would shall should'.split(' '),
);

/** Irregular past forms/participles. Regular `-ed` and `-ing` are caught by
 * morphology; this closed set only stops common irregulars (`worn organelles`,
 * `cat sat`) from being read as nouns. */
const IRREGULAR_PAST = new Set(
  (
    'sat ran went came became saw knew thought made took gave found held kept left led met paid read rose sent spent stood taught told wrote built bought caught chose drew drove fell fought flew forgot got grew heard hid hit lost meant put said sold sought spoke stole struck swam threw understood won wore bit broke brought drank ate fed felt had sang slept ' +
    'worn broken chosen drawn driven eaten fallen forgotten given grown hidden known spoken stolen taken written bound done gone'
  ).split(/\s+/),
);

/** Past participles that commonly follow a noun as a reduced passive
 * (`work done`, `energy stored`). These are not finite predicates in that
 * position, so the preceding noun is a fragment of the longer term. */
const NOUN_FOLLOWED_BY_PARTICIPLE = new Set(
  'done made given taken written chosen broken worn known shown held brought built sent left kept found stored added removed applied produced consumed'.split(
    ' ',
  ),
);

/** Provably adjectival morphology. Participles (`-ed`, `-ing`) are excluded,
 * because they are non-finite verb forms even when used attributively. */
const ADJECTIVE_SUFFIX_RE =
  /(?:ive|ous|ical|ional|ular|ural|ial|ic|ary|ant|ent|able|ible|less|ful|ish|like|ior|ile)$/u;

/** A small closed set of common adjectives that have no adjective suffix. */
const PREDICATE_ADJECTIVES = new Set(
  'open close clear clean dry free warm cool slow narrow empty'.split(' '),
);

const ADJECTIVE_WORDS = new Set(
  (
    'high low net total standard constant ideal spontaneous fatty polar semipermeable red pure common noble positive negative large small free open rigid moist dry cold hot warm new old main final active passive tight broad narrow whole half full empty dense dilute weak strong dark light nuclear linear cellular molecular solar similar particular internal external inner outer potential epithelial ribosomal general local thermal horizontal natural initial spatial parallel intact ordinary long amino'
  ).split(' '),
);

/** Unambiguous singular noun morphology. These are used for the first head
 * (in addition to structural support) and for compound heads after a first
 * noun. `-ate`, `-ide`, `-or`, `-er`, `-ase` and `-s` are deliberately absent
 * here: each is shared with productive verbs, so those words must earn noun
 * status from their position instead. */
const NOUN_SUFFIX_RE =
  /(?:ation|ition|ution|tion|sion|ment|ness|ity|ism|ance|ence|ics|ology|ography|graphy|asis|osis|esis|sis|osome|osome|tent|gy|em|ient|elle|icle|cule|ule|phyll|plasm|zyme)$/u;

/** A few safe compound-head endings that are noun-mostly but ambiguous enough
 * to require a preceding adjective/name or first-head context. `-ase` is an
 * enzyme suffix: it is not a first head (`cyclase` alone), but after a proven
 * head it closes a term (`adenylyl cyclase`, `DNA polymerase`). */
const COMPOUND_HEAD_SUFFIX_RE = /(?:or|on|us|um|ium|oma|one|ose|ol|yl|ene|yne|gen|cle|ide|ase)$/u;

function isWord(tok: TermToken | undefined): tok is TermToken {
  return tok !== undefined && tok.cls === 'word';
}

/** Chemistry formulas are atomic heads, never modifiers. `histone H3` is a
 * two-word term even though `H3` tokenizes as chemistry. */
function isChemistryToken(tok: TermToken | undefined): boolean {
  return tok !== undefined && tok.cls === 'chemistry';
}

export function isStopword(tok: TermToken | undefined): boolean {
  return tok !== undefined && STOPWORDS.has(tok.normalized);
}

export function isCapitalizedTerm(tok: TermToken): boolean {
  return /^\p{Lu}\p{Ll}+$/u.test(tok.text) && !tok.sentenceStart;
}

export function eligibleWordTok(tok: TermToken): boolean {
  return tok.cls === 'word' && !STOPWORDS.has(tok.normalized) && (tok.letters >= 3 || tok.acronym);
}

function isNumeral(tok: TermToken | undefined): boolean {
  return tok !== undefined && (tok.cls === 'number' || NUMBER_WORDS.has(tok.normalized));
}

function isPreposition(tok: TermToken | undefined): boolean {
  return tok !== undefined && PREPOSITIONS.has(tok.normalized);
}

function isCoordinator(tok: TermToken | undefined): boolean {
  return tok !== undefined && COORDINATORS.has(tok.normalized);
}

function isSubordinator(tok: TermToken | undefined): boolean {
  return tok !== undefined && SUBORDINATORS.has(tok.normalized);
}

export function isSupportingDeterminer(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  if (!isWord(tok) || !DETERMINERS.has(tok.normalized)) return false;
  // `which` after punctuation introduces a relative clause, not a noun
  // phrase. At a sentence start it is an interrogative determiner.
  if (tok.normalized === 'which') return tok.sentenceStart;
  return true;
}

/** True when a token is content-shaped but has no positive noun morphology.
 * Such a word can still be a noun in a noun-requiring position; it is only
 * rejected as a new head when it follows a likely plural subject and is
 * followed by an object. */
function isBaseVerbShape(tok: TermToken | undefined): boolean {
  if (!isWord(tok) || !eligibleWordTok(tok)) return false;
  if (STOPWORDS.has(tok.normalized) || tok.acronym) return false;
  if (isStrongSingularNoun(tok) || isPluralLike(tok)) return false;
  return !isModifierToken([tok], 0);
}

/** A 3sg form whose stem has a productive verb ending. This distinguishes a
 * predicate (`citrullinates`, `dimerizes`) from a plural noun (`pumps`) when a
 * bare object follows. */
function hasVerbStem(tok: TermToken | undefined): boolean {
  if (!isWord(tok)) return false;
  const word = isThirdPersonLike(tok)
    ? tok.normalized.endsWith('ies')
      ? `${tok.normalized.slice(0, -3)}y`
      : tok.normalized.slice(0, -1)
    : tok.normalized;
  return /(?:ize|ise|ify|yze|ate|fy)$/u.test(word);
}

/** Technical verbs with an unambiguous productive ending (`phosphorylate`,
 * `decarboxylate`, `transaminate`, `citrullinate`) outrank the `-ate` noun
 * ambiguity when they follow a likely plural subject. */
const PRODUCTIVE_VERB_RE = /(?:ylate|inate)$/u;

/** A capitalized word that can name a person, place, or method. `Le` is a
 * real two-letter name particle; determiners and ordinary stopwords are not
 * names. Acronyms (`ATP synthase`) count as the first name word. */
const nameWordCache = new WeakMap<TermToken, boolean>();

function isNameWord(tok: TermToken | undefined): boolean {
  if (!isWord(tok)) return false;
  const cached = nameWordCache.get(tok);
  if (cached !== undefined) return cached;
  const result =
    !STOPWORDS.has(tok.normalized) &&
    !DETERMINERS.has(tok.normalized) &&
    (tok.acronym || (/^\p{Lu}/u.test(tok.text) && tok.letters >= 2));
  nameWordCache.set(tok, result);
  return result;
}

/** Lowercase particles that sit inside a capitalized name. They are never
 * names on their own; they are consumed only between name words, so
 * `Van der Waals force` is one run rather than the fragment `Van der`. */
const NAME_PARTICLES = new Set(
  'al bin da das de del della der di dos du el ibn la le ter ten van von'.split(' '),
);

function isNameParticle(tok: TermToken | undefined): boolean {
  return (
    isWord(tok) &&
    !tok.acronym &&
    tok.text === tok.normalized &&
    NAME_PARTICLES.has(tok.normalized)
  );
}

/** Capitalized ordinals are name atoms in historical and legal names
 * (`Third Estate`, `First Republic`), even though the lowercase forms are
 * ordinary function words. */
const CAPITALIZED_ORDINAL_NAMES = new Set(
  'first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth'.split(' '),
);

/** Lowercase ordinals are quantity modifiers (`second derivative test`), not
 * standalone content words. They can start a phrase only when a content head
 * follows, and they never count as the phrase head themselves. */
const ORDINAL_MODIFIERS = new Set([...CAPITALIZED_ORDINAL_NAMES]);

function isProperNameAtom(tok: TermToken | undefined): boolean {
  if (!isWord(tok)) return false;
  if (isNameWord(tok)) return true;
  return (
    /^\p{Lu}/u.test(tok.text) &&
    CAPITALIZED_ORDINAL_NAMES.has(tok.normalized) &&
    tok.letters >= 3
  );
}

/** True when `index` is a continuation of a proper-name run rather than a
 * fresh term: `Estate` in `Third Estate` and `Bastille` in `Storming of the
 * Bastille` are fragments, not standalone names. */
function startsInsideProperName(toks: readonly TermToken[], index: number): boolean {
  if (index <= 0) return false;
  const prev = toks[index - 1] as TermToken;
  if (isProperNameAtom(prev)) return true;
  if (prev.normalized === 'of') {
    return index >= 2 && isProperNameAtom(toks[index - 2]);
  }
  if (
    DETERMINERS.has(prev.normalized) &&
    index >= 2 &&
    (toks[index - 2] as TermToken).normalized === 'of'
  ) {
    return index >= 3 && isProperNameAtom(toks[index - 3]);
  }
  return false;
}

/** A capitalized name run with an optional `of` complement (`Third Estate`,
 * `Reign of Terror`, `Storming of the Bastille`) is a complete term when its
 * final atom is followed by its finite predicate. The ordinary phrase grammar
 * rejects these because an ordinal is a stopword and `Storming` is
 * participle-shaped. */
function isProperNamePhrase(
  toks: readonly TermToken[],
  from: number,
  to: number,
): boolean {
  if (!isProperNameAtom(toks[from])) return false;
  // The span loop accepts atoms, interior `of`, and a determiner after `of`.
  // An `of` at either edge is already excluded by the atom checks on `from`
  // and `to`, so the loop passes exactly when no token in [from, to] is
  // outside those three classes — a prefix-count query instead of a rescan
  // per span (a long capitalized run made every span scan quadratic).
  const badPrefix = properNameBadPrefix(toks);
  if ((badPrefix[to + 1] as number) - (badPrefix[from] as number) > 0) return false;
  if (!isProperNameAtom(toks[to])) return false;
  const predicate = toks[to + 1];
  return (
    predicate !== undefined &&
    isWord(predicate) &&
    gapIsWhitespace((toks[to] as TermToken).node, toks[to] as TermToken, predicate) &&
    isNamePredicateAt(toks, to + 1)
  );
}

/**
 * Per-token-array name indexes. The backward scans in `startsInsideName` and
 * `isNameCompoundSubject` walk to the start of a name run, which is the whole
 * token array on a long unpunctuated capitalized run; calling them per token
 * is quadratic. Both scans are one-step recursions over the previous index,
 * so one forward pass per array computes every start in linear time. Span
 * and run-start verdicts are likewise pure per (array, index) and memoized.
 */
type NameRunCache = {
  starts: Int32Array | null;
  compoundStarts: Int32Array | null;
  spans: Map<number, NameSpan | null>;
  runStarts: Map<number, boolean>;
  properNameBadPrefix: Int32Array | null;
};
const nameRunCache = new WeakMap<readonly TermToken[], NameRunCache>();

function nameRunCacheFor(toks: readonly TermToken[]): NameRunCache {
  let cache = nameRunCache.get(toks);
  if (cache === undefined) {
    cache = {
      starts: null,
      compoundStarts: null,
      spans: new Map(),
      runStarts: new Map(),
      properNameBadPrefix: null,
    };
    nameRunCache.set(toks, cache);
  }
  return cache;
}

/** Prefix counts of tokens that can appear in no proper-name span: not an
 * atom, not `of`, and not a determiner following `of`. */
function properNameBadPrefix(toks: readonly TermToken[]): Int32Array {
  const cache = nameRunCacheFor(toks);
  if (cache.properNameBadPrefix !== null) return cache.properNameBadPrefix;
  const prefix = new Int32Array(toks.length + 1);
  for (let i = 0; i < toks.length; i += 1) {
    const tok = toks[i] as TermToken;
    const ok =
      isProperNameAtom(tok) ||
      tok.normalized === 'of' ||
      (DETERMINERS.has(tok.normalized) &&
        i > 0 &&
        (toks[i - 1] as TermToken).normalized === 'of');
    prefix[i + 1] = prefix[i] + (ok ? 0 : 1);
  }
  cache.properNameBadPrefix = prefix;
  return prefix;
}

/** `startsInsideName` scan results: the start reached by walking back from
 * each index over name words/particles (no gap condition) and coordinated
 * `and` name pairs. */
function nameStarts(toks: readonly TermToken[]): Int32Array {
  const cache = nameRunCacheFor(toks);
  if (cache.starts !== null) return cache.starts;
  const starts = new Int32Array(toks.length);
  for (let i = 1; i < toks.length; i += 1) {
    const prev = toks[i - 1] as TermToken;
    if (isNameWord(prev) || isNameParticle(prev)) {
      starts[i] = starts[i - 1];
    } else if (
      i >= 2 &&
      isWord(prev) &&
      prev.normalized === 'and' &&
      isNameWord(toks[i - 2]) &&
      gapIsWhitespace(prev.node, prev, toks[i] as TermToken)
    ) {
      starts[i] = starts[i - 2];
    } else {
      starts[i] = i;
    }
  }
  cache.starts = starts;
  return starts;
}

/** `isNameCompoundSubject` scan results: the same walk, but every step also
 * requires a whitespace gap. */
function nameCompoundStarts(toks: readonly TermToken[]): Int32Array {
  const cache = nameRunCacheFor(toks);
  if (cache.compoundStarts !== null) return cache.compoundStarts;
  const starts = new Int32Array(toks.length);
  for (let i = 1; i < toks.length; i += 1) {
    const prev = toks[i - 1] as TermToken;
    const gap = (): boolean => gapIsWhitespace(prev.node, prev, toks[i] as TermToken);
    if ((isNameWord(prev) || isNameParticle(prev)) && gap()) {
      starts[i] = starts[i - 1];
    } else if (
      i >= 2 &&
      isWord(prev) &&
      prev.normalized === 'and' &&
      isNameWord(toks[i - 2]) &&
      gap()
    ) {
      starts[i] = starts[i - 2];
    } else {
      starts[i] = i;
    }
  }
  cache.compoundStarts = starts;
  return starts;
}

/** A name run starts on a name word, or on a leading lowercase particle such
 * as `van` in `van der Waals` (the particle must lead to a name word). */
function isNameRunStart(toks: readonly TermToken[], index: number): boolean {
  const cache = nameRunCacheFor(toks);
  const hit = cache.runStarts.get(index);
  if (hit !== undefined) return hit;
  let result: boolean;
  if (isNameWord(toks[index])) {
    result = true;
  } else if (!isNameParticle(toks[index])) {
    result = false;
  } else {
    // Every particle in this run shares the verdict of the first token
    // after it, so memoize the whole run in one walk.
    let cursor = index + 1;
    while (isNameParticle(toks[cursor])) cursor += 1;
    const known = cache.runStarts.get(cursor);
    result = known !== undefined ? known : isNameWord(toks[cursor]);
    for (let i = index; i < cursor; i += 1) cache.runStarts.set(i, result);
    cache.runStarts.set(cursor, result);
  }
  cache.runStarts.set(index, result);
  return result;
}

/** A span must not start in the middle of a multiword name: `Weinberg`
 * equilibrium` is a fragment of `Hardy Weinberg equilibrium`, and `Weinberg`
 * alone is not a term at that occurrence. The backward scan walks over name
 * words, lowercase particles and coordinators, then asks the one name verdict
 * whether the resulting run covers this token. That includes the run's head,
 * so `force` in `Van der Waals force` and `cycle` in `Krebs cycle` are not
 * standalone terms. */
function startsInsideName(toks: readonly TermToken[], index: number): boolean {
  if (index <= 0) return false;
  const start = nameStarts(toks)[index] as number;
  if (!isNameRunStart(toks, start)) return false;
  const span = nameSpanAt(toks, start);
  return span !== null && index > start && index <= span.head;
}

function isNamePredicateAt(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  if (!isWord(tok)) return false;
  if (LINKING_VERBS.has(tok.normalized) || SUBJECT_AUXILIARIES.has(tok.normalized)) {
    return true;
  }
  // A past-tense predicate (`Hershey Chase experiment confirmed DNA`) is
  // still the predicate of the name subject, not a compound continuation.
  return isVerbForm(tok) || (isThirdPersonLike(tok) && !hasNounStemEvidence(tok));
}

/** A plural-looking head after a multiword name is a noun when the word after
 * it is its predicate: a copula, auxiliary, past/3sg form, a base-form
 * academic verb, or a base-form content word at a clause boundary. This is
 * what separates `Van der Waals forces functions` from the predicate reading
 * in `Hardy Weinberg works well`, where `well` is an adverb, not a predicate.
 * A following preposition or subordinator is deliberately not predicate
 * evidence: without a predicate, `Van der Waals forces in water` has the same
 * shape as `Hardy Weinberg works in population genetics`, so the name falls
 * back to its last capitalized word rather than claiming the ambiguous
 * plural (`Van der Waals`, not the fragment `Van der`). */
function isPluralNameHeadPredicateAt(
  toks: readonly TermToken[],
  head: number,
): boolean {
  const predicate = toks[head + 1];
  const headTok = toks[head] as TermToken;
  if (
    !isWord(predicate) ||
    !gapIsWhitespace(headTok.node, headTok, predicate)
  ) {
    return false;
  }
  // A copula or auxiliary is a predicate before the bare-function-word
  // filter would reject it (`Van der Waals forces are weak`).
  if (isNamePredicateAt(toks, head + 1)) return true;
  if (
    isAdverbToken(predicate) ||
    isBareFunctionWord(predicate) ||
    isPreposition(predicate) ||
    isCoordinator(predicate) ||
    isSubordinator(predicate) ||
    isSupportingDeterminer(toks, head + 1)
  ) {
    return false;
  }
  if (
    isBaseVerbShape(predicate) ||
    BASE_VERB_STOPWORDS.has(predicate.normalized)
  ) {
    return true;
  }
  // A base-form content word can be an intransitive predicate at a clause
  // boundary (`Lineweaver Burk plots function`). A following noun head keeps
  // the noun reading (`... function analysis`).
  const after = toks[head + 2];
  if (after === undefined || !isWord(after)) return true;
  if (isPreposition(after) || isAdverbToken(after)) return true;
  return !isPotentialNounHead(after) && !isSupportingDeterminer(toks, head + 2);
}

type NameSpan = { head: number; predicate: number | null };

/** The complete run of a capitalized name and its noun head, whether the head
 * is singular or plural. This is the shadowing and phrase-proof unit: every
 * proper sub-span of `Van der Waals interactions` is a fragment, even though
 * the plural head is not a singular name subject. */
function nameSpanAt(
  toks: readonly TermToken[],
  start: number,
): NameSpan | null {
  const cache = nameRunCacheFor(toks);
  const hit = cache.spans.get(start);
  if (hit !== undefined) return hit;
  const result = computeNameSpanAt(toks, start);
  cache.spans.set(start, result);
  return result;
}

function computeNameSpanAt(
  toks: readonly TermToken[],
  start: number,
): NameSpan | null {
  if (!isNameRunStart(toks, start)) return null;
  // Starting inside a longer name would expose `Weinberg principle` as if it
  // were the whole term. Only the first name word or leading particle starts
  // a span.
  const before = toks[start - 1];
  if (
    (isNameWord(before) ||
      (isNameParticle(before) && isNameWord(toks[start - 2]))) &&
    gapIsWhitespace(before.node, before, toks[start] as TermToken)
  ) {
    return null;
  }
  let nameEnd = start;
  for (;;) {
    const next = toks[nameEnd + 1];
    if (
      isNameWord(next) &&
      gapIsWhitespace(
        toks[nameEnd]!.node,
        toks[nameEnd] as TermToken,
        next,
      )
    ) {
      nameEnd += 1;
      continue;
    }
    // `Watson and Crick model`: the coordinator is part of the name run, so
    // the whole name owns the blank instead of exposing `Crick model`.
    const afterAnd = toks[nameEnd + 2];
    if (
      isWord(next) &&
      next.normalized === 'and' &&
      isNameWord(afterAnd) &&
      gapIsWhitespace(toks[nameEnd]!.node, toks[nameEnd] as TermToken, next) &&
      gapIsWhitespace(next.node, next, afterAnd)
    ) {
      nameEnd += 2;
      continue;
    }
    // `Van der Waals force`: the lowercase particle is inside the name, so
    // the run continues through it instead of stopping at `Van der`.
    const afterParticle = toks[nameEnd + 2];
    if (
      isNameParticle(next) &&
      isNameWord(afterParticle) &&
      gapIsWhitespace(toks[nameEnd]!.node, toks[nameEnd] as TermToken, next) &&
      gapIsWhitespace(next.node, next, afterParticle)
    ) {
      nameEnd += 2;
      continue;
    }
    break;
  }
  const head = nameEnd + 1;
  const headTok = toks[head];
  if (
    !isWord(headTok) ||
    !gapIsWhitespace(headTok.node, toks[nameEnd] as TermToken, headTok) ||
    isBareFunctionWord(headTok) ||
    isAdverbToken(headTok) ||
    isVerbForm(headTok)
  ) {
    return null;
  }
  // A 3sg-shaped head is a plural noun only with positive noun morphology
  // (`Van der Waals interactions`) or a following predicate that proves the
  // plural subject (`Van der Waals forces functions`). Never read a bare
  // predicate as the head (`Photosynthesis converts`). Base-form heads
  // (`cycle`, `test`, `model`) keep their noun reading; a single-word starter
  // still has to pass the standalone-name spelling check, which is what keeps
  // `Cells produce` on the clause path.
  if (isThirdPersonLike(headTok) && !hasNounStemEvidence(headTok)) {
    if (nameEnd === start) return null;
    // A plural-looking word after a multiword name is the name's predicate
    // when no predicate follows it (`Van der Waals forces in water`,
    // `Hardy Weinberg works well`). End the name at the last capitalized
    // word rather than exposing its first token as a fragment.
    if (!isPluralNameHeadPredicateAt(toks, head)) {
      return { head: nameEnd, predicate: head };
    }
  }
  if (nameEnd === start && !isStandaloneNameWord(toks[start])) return null;
  const predicate = head + 1;
  const predicateTok = toks[predicate];
  if (
    predicateTok !== undefined &&
    isWord(predicateTok) &&
    gapIsWhitespace(predicateTok.node, headTok, predicateTok) &&
    isNamePredicateAt(toks, predicate)
  ) {
    return { head, predicate };
  }
  return { head, predicate: null };
}

/** The one owner of "is this a capitalized name compound subject?". A name
 * starts at a capitalized word, may contain several capitalized name words
 * (`Hardy Weinberg`, `Le Chatelier`), and is followed by a singular head and a
 * finite predicate. The verdict stops at the head; it never looks at the
 * predicate's object, so `Krebs cycle occurs`, `Krebs cycle works well` and
 * `Krebs cycle produces ATP` agree. */
function nameCompoundAt(
  toks: readonly TermToken[],
  start: number,
): { head: number; predicate: number } | null {
  const span = nameSpanAt(toks, start);
  if (span === null || span.predicate === null) return null;
  const headTok = toks[span.head];
  // A single-word name with a plural head (`Spindle fibers`, `Gap
  // junctions`) is an ordinary plural subject, not a name subject. A
  // multiword name keeps its plural head (`Van der Waals forces functions`,
  // `Watson and Crick models function`); the name span already proved that
  // the head is nominal and the next word is its predicate.
  if (isPluralLike(headTok) || isThirdPersonLike(headTok) || isVerbForm(headTok)) {
    if (span.head - 1 === start) return null;
  }
  // A single capitalized word is a name when its own spelling is not an
  // ordinary chemistry, verb or noun form. This keeps sentence-initial
  // compounds such as `Sodium pump`, `Lactate dehydrogenase` and
  // `Facilitated diffusion` on the ordinary pair proof while recognizing
  // eponyms the old fixed head list missed (`Zeta potential`). Multiword
  // names (`Hardy Weinberg`, `Le Chatelier`, `Watson and Crick`) are
  // unambiguous and skip this check.
  if (span.head - 1 === start && !isStandaloneNameWord(toks[start])) return null;
  return { head: span.head, predicate: span.predicate };
}

/** Name words whose established #76 behavior is object-first (`Ames test
 * detects`, `Krebs cycle produces`). This is a policy list, not a recognition
 * gate: every capitalized name compound still enters through
 * `nameCompoundAt`. */
const OBJECT_FIRST_NAME_WORDS = new Set(
  'ames chase ebbinghaus hess krebs lewis mullis parnas'.split(' '),
);

/** A single capitalized word is safe as a name when it is not an ordinary
 * content word with productive morphology. The exclusions are spelling
 * classes, not a list of study heads: chemical nouns (`Sodium`, `Lactate`),
 * participles (`Facilitated`), and noun-shaped words (`Reaction`, `Enzyme`)
 * already have an ordinary compound reading. */
function isStandaloneNameWord(tok: TermToken | undefined): boolean {
  if (!isWord(tok) || !isNameWord(tok)) return false;
  // A sentence-initial plural common noun (`Cells produce`, `Ribosomes
  // assemble`, `Enzymes phosphorylate`) is a subject, not a name. The
  // established object-first eponyms ending in `-s` still enter here.
  if (
    (isThirdPersonLike(tok) || isPluralLike(tok)) &&
    !OBJECT_FIRST_NAME_WORDS.has(tok.normalized)
  ) {
    return false;
  }
  if (isVerbForm(tok) || isStrongSingularNoun(tok) || isAdjectiveToken(tok)) return false;
  return !/(?:ate|ite|ide|ase|zyme|ose|gen|ium)$/u.test(tok.normalized);
}

/** Plural subject heads that neither end in `-s` nor belong to the proof's
 * Latin/Greek irregular list. The base-form agreement proof uses these only
 * for sentence splitting; it does not make every unmarked collective plural. */
const UNINFLECTED_PLURAL_SUBJECTS = new Set(
  'people men women children mice lice feet teeth geese oxen sheep deer fish cattle police clergy poultry offspring personnel'.split(
    ' ',
  ),
);

/** True when the complete noun phrase before a base-form predicate has a
 * plural head. The head can sit before one or more prepositional postmodifiers
 * (`laws of motion describe`), so looking only at the token immediately before
 * the predicate reads the object of the preposition as the subject. The scan
 * stays inside the whitespace-joined subject run; punctuation or another
 * clause boundary ends it. */
export function hasPluralSubjectBeforePredicate(
  toks: readonly TermToken[],
  index: number,
): boolean {
  if (
    index <= 0 ||
    !isWord(toks[index]) ||
    !gapIsWhitespace(toks[index]!.node, toks[index - 1] as TermToken, toks[index] as TermToken)
  ) {
    return false;
  }
  let start = index - 1;
  while (
    start > 0 &&
    gapIsWhitespace(toks[start]!.node, toks[start - 1] as TermToken, toks[start] as TermToken)
  ) {
    start -= 1;
  }
  let head = -1;
  for (let i = start; i < index; i += 1) {
    if (
      isPreposition(toks[i]) &&
      i > start &&
      !isBareFunctionWord(toks[i - 1])
    ) {
      head = i - 1;
      break;
    }
  }
  if (head < 0) head = index - 1;
  if (head < start) return false;
  const headTok = toks[head];
  if (!isWord(headTok)) return false;
  if (isPluralLike(headTok) || UNINFLECTED_PLURAL_SUBJECTS.has(headTok.normalized)) return true;
  // Coordinated singular heads are plural as a subject (`import and export`).
  const before = toks[head - 1];
  return head - 1 > start && isCoordinator(before);
}

/** True when the token before `index` is a name compound's head, not a plural
 * subject. This is the same `nameCompoundAt` verdict the modifier and phrase
 * paths consume; it only looks backwards for the start of the name run. */
function isNameCompoundSubject(toks: readonly TermToken[], index: number): boolean {
  const head = index - 1;
  if (!isWord(toks[head])) return false;
  const start0 = head - 1;
  if (start0 < 0 || (!isNameWord(toks[start0]) && !isNameParticle(toks[start0]))) return false;
  // The precomputed walk also includes the first half of a coordinated name
  // (`Watson` in `Watson and Crick`) so it reaches the real start of the run.
  const start = nameCompoundStarts(toks)[start0] as number;
  const compound = nameCompoundAt(toks, start);
  if (
    compound !== null &&
    compound.head === head &&
    compound.predicate === index &&
    isWeakPluralCompoundSubjectHead(toks, index)
  ) {
    return false;
  }
  return compound !== null && compound.head === head && compound.predicate === index;
}

/** True when the proven window [from, to] is exactly a name-compound subject.
 * Candidate shadowing consumes this verdict: an ambiguous predicate after a
 * proven name (`Zeta potential measures ...`) must not turn the name into a
 * truncation run. */
export function isProvenNameSubject(
  toks: readonly TermToken[],
  from: number,
  to: number,
): boolean {
  const compound = nameCompoundAt(toks, from);
  return compound !== null && compound.head === to;
}

export type NameRun = {
  start: number;
  head: number;
  predicate: number | null;
};

/** Every recognized name run in this text node, using the same verdict as
 * subject, phrase and modifier proof. Callers use the run for shadowing;
 * `start` is the first name word or leading particle, `head` is the compound
 * head (singular or plural), and `predicate` is the finite word after it when
 * there is one. */
export function enumerateNameRuns(toks: readonly TermToken[]): NameRun[] {
  const out: NameRun[] = [];
  for (let index = 0; index < toks.length; index += 1) {
    const span = nameSpanAt(toks, index);
    if (span === null) continue;
    out.push({ start: index, head: span.head, predicate: span.predicate });
    index = span.head;
  }
  return out;
}

/** A plural-looking token immediately before `index` is likely the subject of
 * a base-form predicate (`pumps restore`), unless a subordinator or
 * preposition separates the two (`that recruits repair`). */
function hasPluralSubjectBefore(toks: readonly TermToken[], index: number): boolean {
  const prev = toks[index - 1];
  if (!isWord(prev) || !isPluralLike(prev)) return false;
  // A possessive (`the cell's membrane`) is not a plural subject. Treating it
  // as one made the following head look like a base predicate and demoted the
  // real finite verb to a blankable noun.
  if (/['’ʼ]/u.test(prev.text)) return false;
  // A mid-sentence capital is a name (`Krebs cycle`), not a plural subject;
  // sentence-initial capitals (`Cells produce`) still count.
  if (!prev.sentenceStart && /^\p{Lu}/u.test(prev.text)) return false;
  if (isNameCompoundSubject(toks, index)) return false;
  const before = toks[index - 2];
  if (before !== undefined && isWord(before)) {
    if (isSubordinator(before) || isPreposition(before) || isCoordinator(before)) {
      return false;
    }
  }
  return true;
}

/** True when `toks[index]` is a noun-shaped base predicate in predicate
 * position: immediately after a plural word and followed by a clause boundary.
 * The noun reading still wins where no plural word precedes it (`cell
 * function`) and after a determiner, pronoun or verb form (`the function is
 * conserved`). */
function isNounShapedPredicateAt(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  if (!isWord(tok) || !NOUN_SHAPED_BASE_PREDICATES.has(tok.normalized)) return false;
  if (!hasPluralSubjectBefore(toks, index)) return false;
  const next = toks[index + 1];
  if (
    next !== undefined &&
    !isPreposition(next) &&
    !isAdverbToken(next) &&
    !isSubordinator(next)
  ) {
    return false;
  }
  // The plural word must be preceded by a content word: a determiner,
  // pronoun or verb form leaves the noun reading in place (`This measures
  // function`, `examines function`).
  const subjectBefore = toks[index - 2];
  return (
    isWord(subjectBefore) &&
    !isBareFunctionWord(subjectBefore) &&
    !isVerbForm(subjectBefore)
  );
}

/** True when `toks[index]` is a plural-looking subject head with its own
 * predicate immediately after it: a copula (`fibers are dynamic`) or the
 * closed set of noun-shaped base predicates at the clause end (`fibers
 * function.`). A copula cannot be a noun, so the plural word before it is its
 * subject even when the finite proof is conservative; a predicate followed by
 * more words (`examines function in cells`) is the 3sg-verb shape instead. */
function isPluralSubjectHeadAt(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  if (!isWord(tok) || !isPluralLike(tok)) return false;
  const next = toks[index + 1];
  if (next === undefined) return false;
  if (LINKING_VERBS.has(next.normalized)) return true;
  return isNounShapedPredicateAt(toks, index + 1) && toks[index + 2] === undefined;
}

/** A text node can begin after an inline emphasis, code or math span, so its
 * first token has no predecessor in the node. A 3sg-shaped word there with a
 * nominal object is still the clause predicate (`**...** produces ATP`),
 * while a plural head keeps its own proof (`...** chains produce`, `...**
 * fibers are`). Without this, a verb after an unblankable span was offered as
 * a two-word term. */
function isNodeInitialPredicateAt(toks: readonly TermToken[], index: number): boolean {
  if (index !== 0) return false;
  const tok = toks[0];
  if (!isThirdPersonLike(tok)) return false;
  if (isPluralSubjectHeadAt(toks, 0) || isBasePredicateAfter(toks, 0)) return false;
  const next = toks[1];
  if (next === undefined) return false;
  return isPotentialNounHead(next) && !isThirdPersonLike(next) && !isVerbForm(next);
}

/** A broad noun-head test used only for the right edge of a compound. It is
 * deliberately not the full word proof: it asks whether the next token could
 * continue or start a noun phrase, which is enough to reject a truncated
 * compound without admitting a clause. */
function isPotentialNounHead(tok: TermToken | undefined): boolean {
  if (isChemistryToken(tok)) return true;
  if (!isWord(tok) || !eligibleWordTok(tok)) return false;
  if (STOPWORDS.has(tok.normalized)) return false;
  if (tok.acronym) return true;
  if (isVerbForm(tok)) return false;
  if (isStrongSingularNoun(tok) || isPluralLike(tok)) return true;
  // `-ate` is noun/verb ambiguous (`citrate`, `acetate`), but in the right
  // edge of a candidate it is enough to prevent `imports citrate` from being
  // read as a weak plural plus predicate.
  if (/(?:ate|ite|er|or|py|gy)$/u.test(tok.normalized)) return true;
  return isCompoundHeadToken(tok);
}

const ADVERB_NOUN_EXCEPTIONS = new Set(
  'family assembly anomaly monopoly supply ally fly jelly bully reply imply apply multiply'.split(' '),
);

/** Adverbs that cannot head a study term even though they are too short for
 * the `-ly`/`-ward` morphology test. `well` is the important one: it otherwise
 * reads as the object of `works well` and suppresses the real subject. */
const NON_NOMINAL_ADVERBS = new Set(
  'well however therefore thus hence nevertheless nonetheless moreover furthermore meanwhile otherwise instead indeed perhaps maybe soon later again once twice together overnight'.split(
    ' ',
  ),
);

export function isAdverbToken(tok: TermToken | undefined): boolean {
  if (!isWord(tok)) return false;
  if (NON_NOMINAL_ADVERBS.has(tok.normalized)) return true;
  if (tok.letters < 5) return false;
  if (ADVERB_NOUN_EXCEPTIONS.has(tok.normalized)) return false;
  return tok.normalized.endsWith('ly') || tok.normalized.endsWith('ward');
}

/** Pronouns are function words in every position; a bare pronoun is never an
 * answerable term. */
const FUNCTION_WORD_PRONOUNS = new Set(
  (
    'i you he she it we they me him her us them my your his its our their mine yours hers ours theirs ' +
    'this that these those there here what which who whom whose when where why how'
  ).split(/\s+/),
);

/** Auxiliaries and modals cannot stand alone as a blank. */
const FUNCTION_WORD_AUXILIARIES = new Set(
  (
    'is are was were be been being am do does did done have has had having will would shall should ' +
    'can could may might must ought'
  ).split(/\s+/),
);

/** Subordinators beyond the core proof's closed set (`whether`, `whereas`). */
const FUNCTION_WORD_SUBORDINATORS = new Set(
  'whether whereas whenever wherever whichever whoever whomever'.split(' '),
);

/** Prepositions that are not part of the proof's term-boundary set. */
const FUNCTION_WORD_PREPOSITIONS = new Set(
  'like unlike despite throughout amid amidst atop beneath underneath along opposite round concerning ' +
    'regarding including excluding save barring'.split(' '),
);

/** Quantifiers and indefinite pronouns that cannot stand alone as a term. */
const FUNCTION_WORD_QUANTIFIERS = new Set(
  (
    'many much more most less least few fewer several enough other others another each every either neither ' +
    'both all any some no none own same one two three four five six seven eight nine ten first second third ' +
    'someone anyone everyone nobody somebody anybody everybody something anything everything nothing'
  ).split(/\s+/),
);

/** Short and irregular adverbs that morphology alone cannot identify. */
const FUNCTION_WORD_ADVERBS = new Set(
  (
    'not no yes very too also now then often always never sometimes usually really quite rather almost ' +
    'already still even ever just merely simply actually basically literally together out down up off away ' +
    'back forth so yet else thus hence therefore however moreover furthermore meanwhile otherwise instead indeed ' +
    'perhaps maybe soon later again once twice well fast hard late early far near long high low ' +
    'alone abroad apart aside alike aloud anyway anyhow anywhere everywhere nowhere somehow somewhat upstairs ' +
    'downstairs overseas nevertheless nonetheless likewise'
  ).split(/\s+/),
);

function isBareFunctionWordNormalized(word: string, letters: number): boolean {
  return (
    DETERMINERS.has(word) ||
    COORDINATORS.has(word) ||
    SUBORDINATORS.has(word) ||
    PREPOSITIONS.has(word) ||
    FUNCTION_WORD_SUBORDINATORS.has(word) ||
    FUNCTION_WORD_PREPOSITIONS.has(word) ||
    FUNCTION_WORD_QUANTIFIERS.has(word) ||
    FUNCTION_WORD_PRONOUNS.has(word) ||
    FUNCTION_WORD_AUXILIARIES.has(word) ||
    FUNCTION_WORD_ADVERBS.has(word) ||
    (letters >= 5 &&
      !ADVERB_NOUN_EXCEPTIONS.has(word) &&
      (word.endsWith('ly') || word.endsWith('ward')))
  );
}

/** A bare function word is a selector surface that cannot be a complete answer:
 * no preposition, coordinator, subordinator, determiner, pronoun, auxiliary,
 * modal or adverb is an answerable noun phrase. Whole terms that merely contain
 * one of these words are unaffected because they are not bare. */
export function isBareFunctionWord(tok: TermToken | undefined): boolean {
  if (!isWord(tok)) return false;
  return isBareFunctionWordNormalized(tok.normalized, tok.letters);
}

/** The same test for an override surface that has no parsed token attached. */
export function isBareFunctionWordSurface(surface: string): boolean {
  const text = surface.trim();
  if (text.length === 0 || /\s/u.test(text)) return false;
  if (!/^\p{L}[\p{L}\p{M}'’ʼ-]*$/u.test(text)) return false;
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  return isBareFunctionWordNormalized(text.toLowerCase(), letters);
}

/** A plural noun with a recognisable noun stem. These are safe as the second
 * half of a compound even when they end in `-s`. */
function hasNounStemEvidence(tok: TermToken | undefined): boolean {
  if (!isWord(tok) || tok.acronym) return false;
  if (isStrongSingularNoun(tok) || isCompoundHeadToken(tok)) return true;
  if (!isPluralLike(tok)) return false;
  if (IRREGULAR_PLURALS.has(tok.normalized)) return true;
  const stem = tok.normalized.slice(0, -1);
  // `-ase` is a good singular enzyme head but a poor plural-stem test: it
  // would read `decreases`/`increases` as plural nouns. Singular `polymerase`
  // still earns noun status above.
  return NOUN_SUFFIX_RE.test(stem) || (COMPOUND_HEAD_SUFFIX_RE.test(stem) && !stem.endsWith('ase'));
}

function isCompoundHeadInContext(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  if (!isWord(tok) || !isBaseVerbShape(tok)) return false;
  // A base form immediately after a plural subject is that subject's
  // predicate (`Cells produce proteins`), not the first half of a compound
  // whose second half happens to look third-person.
  if (hasPluralSubjectBefore(toks, index)) return false;
  const prev = toks[index - 1];
  if (!isWord(prev) || !isNounLikeAt(toks, index - 1)) return false;
  const next = toks[index + 1];
  if (next === undefined) return false;
  return (
    isThirdPersonLike(next) ||
    isVerbForm(next) ||
    isSubordinator(next) ||
    isPreposition(next) ||
    isCoordinator(next) ||
    next.normalized === 'of' ||
    next.normalized === 'in'
  );
}

function hasAuxiliaryBefore(toks: readonly TermToken[], index: number): boolean {
  for (let i = index - 1; i >= Math.max(0, index - 2); i -= 1) {
    const tok = toks[i];
    if (isWord(tok) && SUBJECT_AUXILIARIES.has(tok.normalized)) return true;
    if (
      isWord(tok) &&
      !isSupportingDeterminer(toks, i) &&
      !isModifierToken(toks, i)
    ) {
      break;
    }
  }
  return false;
}

/** A base-form predicate immediately after a weak plural (`calcium pumps
 * restore`): the plural is the subject of the predicate, so the pair is a
 * complete noun phrase, not a clause. The predicate must have a visible
 * object or adverbial continuation; a bare adjective at the end of a clause
 * (`catalyst remains intact`) is a complement of the preceding 3sg verb, not
 * a base predicate that turns the pair into a compound subject. */
function isBasePredicateAfter(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  const next = toks[index + 1];
  if (!isWord(tok) || !isWord(next) || !eligibleWordTok(next)) return false;
  if (!gapIsWhitespace(tok.node, tok, next)) return false;
  // A spelled-out numeral is an object (`exports three sodium ions`), never a
  // base-form predicate.
  if (isNumeral(next)) return false;
  if (STOPWORDS.has(next.normalized)) return false;
  if (isModifierToken(toks, index + 1) || isAdverbToken(next)) return false;
  if (isVerbForm(next) || isThirdPersonLike(next)) return false;
  if (isStrongSingularNoun(next) || isPluralLike(next)) return false;
  // A compound head (`carbon`, `sodium`, `histone`) is an object, not a
  // predicate, even when a formula or another noun follows it.
  if (isCompoundHeadToken(next)) return false;
  const after = toks[index + 2];
  if (after === undefined) return false;
  if (!gapIsWhitespace(next.node, next, after)) return false;
  // A `-ate` word before a preposition is an object noun (`pyruvate into`),
  // not a base predicate; a real predicate before a PP (`concentrate in`) is
  // not needed to prove a compound subject.
  if (
    isPotentialNounHead(next) &&
    !PRODUCTIVE_VERB_RE.test(next.normalized) &&
    (isPreposition(after) ||
      isSupportingDeterminer(toks, index + 2) ||
      isModifierToken(toks, index + 2))
  ) {
    return false;
  }
  // `heat added`: a noun followed by a participle is a reduced relative, not
  // a base predicate with a past-participle continuation.
  if (isWord(after) && isVerbForm(after) && !isAdjectiveToken(after)) return false;
  if (isPreposition(after) || isAdverbToken(after)) return true;
  if (isSupportingDeterminer(toks, index + 2) || isNumeral(after)) return true;
  if (isModifierToken(toks, index + 2)) return true;
  // A chemistry formula or acronym after the candidate predicate is a
  // compound head (`histone H3`, `messenger RNA`), not the object of a base
  // verb.
  if (isChemistryToken(after)) return false;
  // A base-form predicate takes an acronym object (`chains produce ATP`);
  // without a base predicate, an acronym is the compound head it modifies
  // (`histone H3`, `messenger RNA`).
  if (isWord(after) && after.acronym && !isBaseVerbShape(next)) return false;
  if (isPotentialNounHead(after)) return true;
  // An unknown noun as the direct object at the end of the clause
  // (`transporters import sugar`) still proves a base predicate; otherwise a
  // compound subject would be read as a predicate and its first half emitted.
  if (isWord(after) && !STOPWORDS.has(after.normalized)) {
    const tail = toks[index + 3];
    if (tail === undefined || !isWord(tail)) return true;
  }
  // `restore ion gradients`: `ion` has no suffix but the following plural
  // head proves the object phrase.
  if (isWord(after) && !STOPWORDS.has(after.normalized)) {
    const objectHead = toks[index + 3];
    if (
      objectHead !== undefined &&
      (isPotentialNounHead(objectHead) ||
        isSupportingDeterminer(toks, index + 3) ||
        isModifierToken(toks, index + 3))
    ) {
      return true;
    }
  }
  return false;
}

/** A base-form word followed by a nominal object, with no requirement that
 * the object itself continue (`regulate apoptosis`). Used only to tell a
 * predicate apart from a compound modifier after a proven subject. */
function hasBaseObjectAhead(toks: readonly TermToken[], index: number): boolean {
  const next = toks[index + 1];
  if (!isWord(next) || !eligibleWordTok(next)) return false;
  // A word that opens the next sentence is not this predicate's object.
  if (next.sentenceStart) return false;
  if (STOPWORDS.has(next.normalized)) return false;
  if (isModifierToken(toks, index + 1) || isAdverbToken(next)) return false;
  if (isVerbForm(next)) return false;
  // A plural nominal object (`mutations`, `ions`) is also 3sg-shaped; noun
  // morphology decides, so `detects mutations` still has an object while
  // `increases with` remains a predicate with a PP.
  if (isThirdPersonLike(next)) return hasNounStemEvidence(next);
  if (isNumeral(next)) return true;
  return isPotentialNounHead(next) || isBasePredicateAfter(toks, index);
}

/**
 * A weak plural/3sg-shaped word followed by a base-form predicate that already
 * has its own object is the compound subject head, not a finite verb:
 * `Electron transport chains produce ATP`. The following base predicate owns
 * the clause, so the plural cannot also be its 3sg predicate. This reuses the
 * existing base-predicate and object signals; it adds no noun list.
 */
function isWeakPluralCompoundSubjectHead(
  toks: readonly TermToken[],
  index: number,
): boolean {
  const tok = toks[index];
  if (!isThirdPersonLike(tok) || hasNounStemEvidence(tok)) return false;
  // This is the name-led compound shape (`Electron transport chains`), not
  // every plural before a base predicate. The capitalized lead and the two
  // whitespace-joined lowercase words are the same name/compound signals the
  // extractor already uses.
  const modifier = toks[index - 1];
  const lead = toks[index - 2];
  if (
    !isWord(modifier) ||
    !isWord(lead) ||
    !/^\p{Lu}/u.test(lead.text) ||
    STOPWORDS.has(lead.normalized) ||
    !gapIsWhitespace(lead.node, lead, modifier) ||
    !gapIsWhitespace(modifier.node, modifier, tok)
  ) {
    return false;
  }
  const next = toks[index + 1];
  // The next word must be the plural head's own base-form predicate, not a
  // participle continuing a clause (`Krebs cycle finishes dismantling…`).
  if (!isWord(next) || isVerbForm(next) || !isBaseVerbShape(next) || !hasBaseObjectAhead(toks, index + 1)) {
    return false;
  }
  // A potential noun head is still a predicate when its own spelling has a
  // productive verb stem (`generate`) or when it takes a strong singular
  // object (`release energy`). `messenger RNA` has neither signal, so the
  // `synthesizes messenger RNA` clause keeps its verb reading.
  if (!isPotentialNounHead(next) || hasVerbStem(next)) return true;
  const object = toks[index + 2];
  return isWord(object) && isStrongSingularNoun(object);
}

/** True when a token is a finite third-person predicate in this position.
 *
 * This is position evidence, not a verb list. A plural-looking word with no
 * noun morphology is a predicate when a noun subject immediately precedes it
 * and it is followed by an object/complement rather than by a base-form
 * predicate or a noun-phrase boundary. `calcium pumps restore` is therefore a
 * compound subject plus predicate, while `sensor detects infrared` and
 * `catalyst remains intact` are clauses. */
function isSubjectToken(tok: TermToken | undefined): boolean {
  if (!isWord(tok)) return false;
  if (STOPWORDS.has(tok.normalized)) return false;
  if (DETERMINERS.has(tok.normalized) || PREPOSITIONS.has(tok.normalized)) return false;
  if (COORDINATORS.has(tok.normalized)) return false;
  if (isAdverbToken(tok)) return false;
  // `gradient`/`nutrient` end in an adjective suffix but are also strong
  // singular nouns; the strong noun reading wins in subject position.
  if (isModifierToken([tok], 0) && !isStrongSingularNoun(tok)) return false;
  if (isVerbForm(tok) || isThirdPersonLike(tok)) return false;
  return true;
}

const finiteVerbCache = new WeakMap<readonly TermToken[], Int8Array>();

export function isProvablyFiniteVerbAt(toks: readonly TermToken[], index: number): boolean {
  if (index < 0 || index >= toks.length) return false;
  let cache = finiteVerbCache.get(toks);
  if (cache === undefined) {
    cache = new Int8Array(toks.length);
    cache.fill(-1);
    finiteVerbCache.set(toks, cache);
  }
  const cached = cache[index];
  if (cached !== undefined && cached >= 0) return cached === 1;
  const result = computeProvablyFiniteVerbAt(toks, index);
  cache[index] = result ? 1 : 0;
  return result;
}

function computeProvablyFiniteVerbAt(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  if (!isThirdPersonLike(tok)) return false;
  // Positive noun morphology (`factors`, `junctions`) can make a plural
  // head, but only when followed by its own predicate or a phrase boundary.
  // `focuses parallel rays` is still a verb despite the `-us` stem.
  const evidence = hasNounStemEvidence(tok);
  const prev = toks[index - 1];
  const nameSubject = isNameCompoundSubject(toks, index);
  const compoundSubject =
    (isModifierToken(toks, index - 1) && isSubjectToken(toks[index - 2])) ||
    nameSubject;
  // A weak plural before a base predicate with its own object is a compound
  // subject head, not the name's predicate (`Electron transport chains
  // produce ATP`). Check this before the name verdict can claim the token.
  if (isWeakPluralCompoundSubjectHead(toks, index)) return false;
  // The name verdict owns the subject and predicate together. Once it says
  // this token is the predicate, no complement-shaped ambiguity may reinterpret
  // it as a base verb (`Nernst equation calculates membrane potential`).
  if (nameSubject) return true;
  // A base-form word after a plural subject is that subject's predicate
  // (`Cells produce proteins`), not the subject of the next word. Without
  // this guard the object `proteins` reads as a clause-final finite verb and
  // the sentence loses its only content blank.
  const prevIsPredicate =
    isWord(prev) && isBaseVerbShape(prev) && hasPluralSubjectBefore(toks, index - 1);
  // A formula is a complete subject (`cofactor NAD+ accepts electrons`); it
  // cannot be the object of a base-form predicate.
  if (
    (!isSubjectToken(prev) || prevIsPredicate) &&
    !isChemistryToken(prev) &&
    !compoundSubject
  ) {
    return false;
  }
  const next = toks[index + 1];
  // A plural-looking word before a noun-shaped base predicate in predicate
  // position is that predicate's subject head, not a finite verb of its own
  // (`Spindle fibers function`, `Motor proteins function`). Without this the
  // subject splits and its first word is exposed as a half-term.
  if (!evidence && isNounShapedPredicateAt(toks, index + 1)) return false;
  if (next !== undefined) {
    const boundary =
      isRelativePronoun(next) ||
      isSubordinator(next) ||
      isPreposition(next) ||
      isCoordinator(next);
    if (boundary) {
      if (evidence) {
        // `enzyme resides in`: the stem `reside` happens to end in the weak
        // `-ide` noun ending, but after a singular subject this is still a
        // 3sg predicate. A stronger noun stem (`inhibitors` -> `-or`) keeps
        // the compound reading.
        const prevStrong = isStrongSingularNoun(prev);
        const weakIde =
          isPluralLike(tok) &&
          !isStrongSingularNoun(tok) &&
          tok.normalized.slice(0, -1).endsWith('ide');
        if (prevStrong && weakIde) return true;
        return false;
      }
      // `in peat deposits beneath`: a plural object after a preposition is a
      // compound head followed by its own PP, not a 3sg predicate with a
      // subject. `sensor detects in` has no preceding preposition.
      if (isPreposition(toks[index - 2])) return false;
      // `constant increases with temperature`: a 3sg predicate followed by
      // its PP. A relative/subordinator boundary is still a noun position. A
      // coordinator after a productive 3sg stem (`apparatus modifies and`) is
      // still a predicate; a plural noun (`T cells and`) is not.
      if (isCoordinator(next)) return hasVerbStem(tok);
      return isPreposition(next);
    }
    if (evidence && (isBaseVerbShape(next) || isBasePredicateAfter(toks, index))) {
      return false;
    }
    if (isBasePredicateAfter(toks, index)) return false;
  }
  // A plural-looking word immediately before a 3sg predicate with its own
  // object is that predicate's subject, not another finite verb
  // (`the carrier proteins imports ...`). Without this guard the run split
  // before `proteins` and exposed `carrier` alone.
  if (
    next !== undefined &&
    isThirdPersonLike(next) &&
    (isNumeral(toks[index + 2]) || hasBaseObjectAhead(toks, index + 1))
  ) {
    return false;
  }
  // An adjective that is also a base verb (`open`) in predicate position
  // (`channels open`, `channels open during`, `channels open together`) makes
  // the preceding plural word the subject, not a finite verb. The set is a
  // closed ambiguity class, not the whole adjective inventory: `stores`
  // before `genetic` must stay a predicate.
  if (
    next !== undefined &&
    PREDICATE_ADJECTIVES.has(next.normalized) &&
    hasPluralSubjectBefore(toks, index + 1)
  ) {
    return false;
  }
  if (next === undefined) {
    const beforePair = toks[index - 2];
    if (beforePair !== undefined) {
      if (isPreposition(beforePair)) return false;
      // A 3sg/base predicate before the pair makes it an object (`exports
      // sodium ions`). A preceding participle is an attributive modifier
      // (`superconducting qubit`), not a predicate with an object.
      if (
        isWord(beforePair) &&
        !isVerbForm(beforePair) &&
        !isNameModifier(toks, index - 2) &&
        (isThirdPersonLike(beforePair) || isBaseVerbShape(beforePair))
      ) {
        return false;
      }
    }
    // A plural noun at the end of a clause with positive noun morphology
    // (`Gap junctions.`) is a term; a bare 3sg form (`catalyst remains.`) is
    // a finite predicate.
    return !evidence;
  }
  return true;
}

function isRelativePronoun(tok: TermToken | undefined): boolean {
  return tok !== undefined && RELATIVE_PRONOUNS.has(tok.normalized);
}

/** The one definition of pair-initial noun evidence. A name, acronym, or
 * noun-only ending is evidence anywhere. A compound-head spelling (`-ate`,
 * `-ase`, `-ide`, `-or`, `-ol`) is evidence only after a singular head:
 * those endings are also productive verbs (`generate`, `release`, `provide`,
 * `monitor`, `control`), and after a plural subject the verb reading wins
 * (`Cells generate glucose`, `Cells release energy`). */
function hasPairInitialNounEvidence(
  toks: readonly TermToken[],
  from: number,
  first: TermToken,
  second: TermToken,
): boolean {
  if (isCapitalizedTerm(first) || first.acronym || isStrongSingularNoun(first)) {
    return true;
  }
  if (isVerbForm(first) || isThirdPersonLike(first)) return false;
  // The same plural-subject definition the finite proof uses, so a name
  // compound and a possessive cannot mean different things to the pair path.
  if (hasPluralSubjectBefore(toks, from)) return false;
  // `kinase activity`, `sodium pump`: a compound-head first is a head after a
  // singular noun. `lactate dehydrogenase`: an `-ate` chemical noun needs the
  // compound head that follows it; `regulate glycolysis` is still a clause.
  return isCompoundHeadToken(first) ||
    (first.normalized.endsWith('ate') && isCompoundHeadToken(second));
}

/**
 * The one owner of "is this adjacent pair a verb-headed predicate rather than a
 * compound term?". `isProvenCompoundPair` consumes this verdict; no other pair
 * decision re-derives verbhood from a suffix.
 */
function isVerbHeadedPredicatePair(
  node: ParsedTextNode,
  toks: readonly TermToken[],
  from: number,
  to: number,
): boolean {
  if (to !== from + 1) return true;
  const first = toks[from];
  const second = toks[to];
  if (!isWord(first) || !isWord(second)) return true;
  // A finite third-person form at either edge is a predicate. A sentence-
  // initial capitalized participle before a strong noun is an attributive
  // modifier (`Facilitated diffusion`, `Damaged proteins`), not a predicate;
  // a following participle (`heat added`) is still a modifier.
  if (isThirdPersonLike(first)) return true;
  if (isVerbForm(first)) {
    if (!(first.sentenceStart && isStrongSingularNoun(second))) return true;
  }
  if (isVerbForm(second)) return true;
  if (isProvablyFiniteVerbAt(toks, to)) return true;
  // A base-form predicate after a plural subject (`Mitochondria release`)
  // is the clause predicate, not the second half of a compound. Reuse the
  // clause-predicate owner rather than re-deriving agreement here.
  if (isClausePredicateAt(toks, to)) return true;
  if (!isBaseVerbShape(first)) return false;
  const beforeFirst = toks[from - 1];
  // The single noun-evidence test decides whether this spelling is a head.
  if (hasPairInitialNounEvidence(toks, from, first, second)) return false;
  const subjectBefore =
    isWord(beforeFirst) && !isVerbForm(beforeFirst) && isNounLikeAt(toks, from - 1);
  // A base-form word after a plural subject is that subject's predicate:
  // English leaves a base verb uninflected after a plural (`Cells generate
  // glucose`), so the pair is a clause even when the object is a compound head
  // (`release energy`) or is followed by a 3sg-shaped compound noun that could
  // otherwise be read as the pair's own predicate.
  if (subjectBefore && isPluralLike(beforeFirst)) return true;
  // After a singular noun a base verb with a strong nominal object is a
  // clause (`the cell block glycolysis`). The nominal compounds that reach
  // here (`lactate dehydrogenase`, `kinase activity`) were already kept by
  // the noun-evidence test above.
  if (subjectBefore && isStrongSingularNoun(second)) return true;
  // A base-form word with its own object after a 3sg-looking compound subject
  // (`membrane pores regulate apoptosis`) is that subject's predicate, not a
  // second compound.
  if (
    from >= 2 &&
    hasVerbStem(first) &&
    hasBaseObjectAhead(toks, from) &&
    isThirdPersonLike(beforeFirst) &&
    isNounLikeAt(toks, from - 2)
  ) {
    return true;
  }
  // A base-form word before a bare plural is a predicate with a plural object
  // (`phosphorylate substrates`, `Entropy increases`). Noun evidence on the
  // plural, a preposition, or a plural phrase boundary keeps the pair nominal
  // (`in peat deposits`); the pair-initial noun evidence was settled above.
  // A productive technical verb keeps its predicate reading even after a
  // plural subject (`Protein kinases phosphorylate substrates`): that ending
  // class is unambiguous, so the subject is what the plural before it says it
  // is, not a modifier of a compound.
  if (
    isPluralLike(second) &&
    !hasNounStemEvidence(second) &&
    !isPreposition(beforeFirst) &&
    (!isPluralLike(beforeFirst) || PRODUCTIVE_VERB_RE.test(first.normalized))
  ) {
    return true;
  }
  // A clause-final base-form word after a noun is that noun's predicate
  // (`sequester calcium`), not a compound modifier.
  const afterSecond = toks[to + 1];
  const atBoundary =
    afterSecond === undefined || !gapIsWhitespace(second.node, second, afterSecond);
  if (atBoundary && isWord(beforeFirst) && isNounLikeAt(toks, from - 1)) return true;
  // An imperative at a sentence start followed by its object and a
  // prepositional phrase (`Incubate lysate with protease`) is a clause.
  if (first.sentenceStart && isPreposition(toks[to + 1])) return true;
  return false;
}

/** A pair of adjacent content words is a complete compound term unless the
 * pair proof's single predicate verdict rejects it. The pair proof is
 * deliberately independent of the first word's sentence role: `lactate
 * dehydrogenase` and `rice cultivation` are terms even when their first word
 * follows another noun or verb. This is what lets the full term enter the
 * shadow map so its halves cannot be blanked alone. */
type CompoundPairCache = {
  node: ParsedTextNode;
  entries: Map<number, boolean>;
};
const compoundPairCache = new WeakMap<readonly TermToken[], CompoundPairCache>();

function isProvenCompoundPair(
  node: ParsedTextNode,
  toks: readonly TermToken[],
  from: number,
  to: number,
  enforceThirdPersonDisambiguation = true,
): boolean {
  if (to !== from + 1) return false;
  let cache = compoundPairCache.get(toks);
  if (cache === undefined || cache.node !== node) {
    cache = { node, entries: new Map<number, boolean>() };
    compoundPairCache.set(toks, cache);
  }
  const key = from * 2 + (enforceThirdPersonDisambiguation ? 1 : 0);
  const cached = cache.entries.get(key);
  if (cached !== undefined) return cached;
  const result = computeProvenCompoundPair(
    node,
    toks,
    from,
    to,
    enforceThirdPersonDisambiguation,
  );
  cache.entries.set(key, result);
  return result;
}

function computeProvenCompoundPair(
  node: ParsedTextNode,
  toks: readonly TermToken[],
  from: number,
  to: number,
  enforceThirdPersonDisambiguation: boolean,
): boolean {
  if (to !== from + 1) return false;
  const first = toks[from];
  const second = toks[to];
  if (!isWord(first) || !isWord(second)) return false;
  if (!gapIsWhitespace(node, first, second)) return false;
  const firstName = /^\p{Lu}$/u.test(first.text);
  if (!eligibleWordTok(first) && !firstName) return false;
  if (!eligibleWordTok(second)) return false;
  if (STOPWORDS.has(first.normalized) || STOPWORDS.has(second.normalized)) return false;
  // A counted quantity (`three sodium`) is not a compound term; the term is
  // the noun it counts.
  if (isNumeral(first) || isNumeral(second)) return false;
  if (DETERMINERS.has(first.normalized) || PREPOSITIONS.has(first.normalized)) return false;
  // Every verb-headed rejection lives in the single predicate verdict.
  if (isVerbHeadedPredicatePair(node, toks, from, to)) return false;
  const secondStrong = second.letters >= 4 && hasNounStemEvidence(second);
  const firstModifier =
    isModifierToken(toks, from) || firstName || first.acronym;
  const secondPlural = isPluralLike(second);
  if (!secondStrong && !(firstModifier && !secondPlural) && !secondPlural) return false;
  if (secondPlural && !secondStrong) {
    const before = toks[from - 1];
    const after = toks[to + 1];
    const objectContext = before !== undefined && (isPreposition(before) || isVerbForm(before) || isThirdPersonLike(before) || isBaseVerbShape(before));
    if (!objectContext) {
      if (after === undefined) return false;
      if (!isRelativePronoun(after) && !isSubordinator(after) && !isBasePredicateAfter(toks, to)) {
        return false;
      }
    }
  }
  if (
    enforceThirdPersonDisambiguation &&
    requiresThirdPersonDisambiguation(node, toks, from, to)
  ) {
    return false;
  }
  return pairRightBoundary(toks, to);
}

/** A two-word term is complete only at a clause or noun-phrase boundary. A
 * following determiner/modifier/noun head means the pair is a prefix of a
 * longer term and would be a truncation. */
function pairRightBoundary(toks: readonly TermToken[], to: number): boolean {
  const last = toks[to] as TermToken;
  const next = toks[to + 1];
  if (next === undefined) return true;
  if (!gapIsWhitespace(last.node, last, next)) return true;
  if (
    isPreposition(next) ||
    isCoordinator(next) ||
    isSubordinator(next) ||
    isRelativePronoun(next)
  ) {
    return true;
  }
  if (isThirdPersonLike(next) || isVerbForm(next)) return true;
  if (isPotentialNounHead(next)) {
    // A plural compound subject followed by its `-ate` predicate is a
    // boundary (`rafts concentrate signaling proteins`); a noun head
    // (`activate adenylyl | cyclase`) is a continuation, not a predicate.
    if (isPluralLike(last) && isBasePredicateAfter(toks, to)) return true;
    return false;
  }
  if (isBaseVerbShape(next)) return true;
  if (isSupportingDeterminer(toks, to + 1) || isModifierToken(toks, to + 1)) return false;
  if (isWord(next) && !STOPWORDS.has(next.normalized)) return false;
  return true;
}

const RELATIVE_PRONOUNS = new Set('that which who whom whose where'.split(' '));

function isCompoundRightBoundary(toks: readonly TermToken[], index: number): boolean {
  const next = toks[index + 1];
  if (next === undefined) return true;
  const tok = toks[index] as TermToken;
  if (!gapIsWhitespace(tok.node, tok, next)) return true;
  if (isSubordinator(next) || isPreposition(next) || isCoordinator(next)) return true;
  if (RELATIVE_PRONOUNS.has(next.normalized)) return true;
  if (next.normalized === 'such' || next.normalized === 'as') return true;
  if (isSupportingDeterminer(toks, index + 1) || isModifierToken(toks, index + 1)) {
    return false;
  }
  if (isVerbForm(next) || isThirdPersonLike(next)) return true;
  // A plural noun head followed by a base-form word is a complete subject and
  // its predicate (`Sodium ions flow`, `Gap junctions seal`), not a truncated
  // compound. A following noun/determiner would be potential continuation.
  if (isBaseVerbShape(next) && (isPluralLike(tok) || isStrongSingularNoun(tok))) {
    return true;
  }
  if (isPotentialNounHead(next)) return false;
  // Another free content word after the pair means the two words are not a
  // closed term (`charlie delta foxtrot`); only punctuation/stopword tails
  // close a base-form compound here.
  if (isWord(next) && !STOPWORDS.has(next.normalized)) return false;
  return true;
}

/**
 * A second content word is a compound head when it cannot be a finite
 * predicate in this position. The structural tests are:
 *
 * - a clear verb form (`-ed`, `-ing`, irregular past) never compounds;
 * - a plural/3sg-looking word compounds only with noun-stem evidence, or
 *   when it is a weak plural followed by its own predicate/boundary;
 * - a base-form word compounds only after a singular head, without an
 *   auxiliary before that head, and only when the right edge is a clause
 *   boundary rather than another noun/determiner;
 * - a plural first head plus a base-form second is a subject + predicate,
 *   never a compound.
 */
function isCompoundSecond(
  toks: readonly TermToken[],
  firstHeadIndex: number,
  index: number,
  afterCompound: boolean,
): boolean {
  const tok = toks[index];
  if (isChemistryToken(tok)) return true;
  if (!isWord(tok) || !eligibleWordTok(tok)) return false;
  if (
    STOPWORDS.has(tok.normalized) ||
    (isModifierToken(toks, index) && !isStrongSingularNoun(tok))
  ) {
    return false;
  }
  if (tok.acronym) return isCompoundRightBoundary(toks, index);
  if (isVerbForm(tok)) return false;
  const first = toks[firstHeadIndex];
  if (!isWord(first)) return false;
  // Once a compound has been closed, only another positively noun-shaped
  // head can extend it. This is what stops `sodium pump exports` or
  // `dehydrogenase family catalyzes redox` from swallowing the predicate.
  if (afterCompound) {
    // A name-led weak plural head after a closed compound is still the
    // compound head when the next word is its base-form predicate with an
    // object (`Electron transport chains produce ATP`).
    if (isWeakPluralCompoundSubjectHead(toks, index)) return true;
    return (
      (isStrongSingularNoun(tok) || isCompoundHeadToken(tok)) &&
      isCompoundRightBoundary(toks, index)
    );
  }
  // A finite predicate cannot occur inside an `of`/`in` complement, so a
  // 3sg-looking word after the complement's head is a plural compound head
  // (`formation of peptide bonds`), not a predicate. Whether the completed
  // window is blankable is still decided by the trailing disambiguation rule.
  const headIntroducer = toks[firstHeadIndex - 1];
  if (
    isThirdPersonLike(tok) &&
    headIntroducer !== undefined &&
    (headIntroducer.normalized === 'of' || headIntroducer.normalized === 'in')
  ) {
    return isCompoundRightBoundary(toks, index);
  }
  if (isThirdPersonLike(tok)) {
    if (hasNounStemEvidence(tok)) return isCompoundRightBoundary(toks, index);
    // A name-led weak plural head is the compound head even when the first
    // head is singular (`Electron transport chains release energy`). The
    // helper reuses the base-predicate and object proofs above; it adds no
    // verb list.
    if (isWeakPluralCompoundSubjectHead(toks, index)) return true;
    if (isPluralLike(first) || isStrongSingularNoun(first)) return false;
    // A weak plural is only a compound head when it is followed by its own
    // base predicate (`calcium pumps restore`). A following preposition or
    // subordinator (`entropy decreases during`) is a clause boundary.
    return isBasePredicateAfter(toks, index);
  }
  if (isPluralLike(first)) return false;
  if ((isAdjectiveToken(tok) && !isStrongSingularNoun(tok)) || isAdverbToken(tok)) {
    return false;
  }
  if (hasAuxiliaryBefore(toks, firstHeadIndex)) return false;
  return isCompoundRightBoundary(toks, index);
}

function isAdjectiveToken(tok: TermToken | undefined): boolean {
  if (!isWord(tok) || tok.acronym) return false;
  if (STOPWORDS.has(tok.normalized)) return false;
  if (isVerbForm(tok)) return false;
  return ADJECTIVE_WORDS.has(tok.normalized) || ADJECTIVE_SUFFIX_RE.test(tok.normalized);
}

/** A hyphenated word before a head is a compound modifier (`Sodium-potassium
 * pumps`, `T-cell receptor`, `protein-coupled receptors`), not a head on its
 * own. A finite 3sg hyphenate (`co-precipitates`) is still a predicate; the
 * single-word proof rejects all hyphenates so an unprovable modifier cannot
 * be blanked alone. */
function isHyphenatedModifier(tok: TermToken | undefined): boolean {
  if (!isWord(tok) || tok.acronym) return false;
  if (!tok.text.includes('-')) return false;
  if (isThirdPersonLike(tok)) return false;
  return /\p{L}/u.test(tok.text);
}

export function isModifierToken(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  return isAdjectiveToken(tok) || isHyphenatedModifier(tok);
}

/**
 * The trailing `-s` ambiguity is not resolved by asking what the final word
 * means. It is resolved only by evidence elsewhere in the span:
 *
 * - a determiner occupies the first slot;
 * - the penultimate slot is provably adjectival (not a participle); or
 * - the span is contained in a longer proven term whose left edge is
 *   determiner-led.
 *
 * The last check deliberately ignores the ambiguity rule while proving the
 * longer term, so it can answer "is there a larger nominal frame here?"
 * without recursing through the same ambiguity decision.
 */
function hasLongerDeterminerLedTerm(
  node: ParsedTextNode,
  toks: readonly TermToken[],
  from: number,
  to: number,
): boolean {
  if (from <= 0) return false;
  if (!isSupportingDeterminer(toks, from - 1)) return false;
  for (let end = to + 1; end < toks.length; end += 1) {
    const tok = toks[end];
    if (!isWord(tok) && !isChemistryToken(tok)) break;
    if (!gapIsWhitespace(node, toks[end - 1] as TermToken, tok as TermToken)) break;
    if (isProvenNounPhrase(node.text, node, toks, from, end, false)) return true;
  }
  return false;
}

/** Stricter than general adjective detection: for this decision the
 * penultimate word must be adjective-shaped without the `-ary` ambiguity
 * shared by nouns such as `boundary`, `library`, and `dictionary`. */
const PROVABLE_ADJECTIVE_SUFFIX_RE =
  /(?:ive|ous|ical|ional|ular|ural|ial|ic|ant|ent|able|ible|less|ful|ish|like|ior|ile)$/u;

function isProvablyAdjectival(tok: TermToken | undefined): boolean {
  if (!isWord(tok) || tok.acronym) return false;
  if (STOPWORDS.has(tok.normalized) || isVerbForm(tok)) return false;
  if (ADJECTIVE_WORDS.has(tok.normalized)) return true;
  return PROVABLE_ADJECTIVE_SUFFIX_RE.test(tok.normalized) && !isStrongSingularNoun(tok);
}

function hasNominalDisambiguation(
  node: ParsedTextNode,
  toks: readonly TermToken[],
  from: number,
  to: number,
): boolean {
  if (isSupportingDeterminer(toks, from)) return true;
  // A span immediately after a clause predicate is that predicate's object
  // (`produces calcium ions`, `produce amino acids`), so its plural head is
  // nominal. The predicate, not the span, owns the subject-verb window.
  if (from > 0) {
    const lead = toks[from - 1] as TermToken;
    if (
      gapIsWhitespace(node, lead, toks[from] as TermToken) &&
      isClausePredicateAt(toks, from - 1)
    ) {
      return true;
    }
    // A counted object (`exports three sodium ions`) keeps the predicate as
    // the lead evidence even though a numeral sits between them. A chemistry
    // head (`6 O2 molecules`) stays a fragment of its quantity+head run.
    if (
      isWord(toks[from]) &&
      isNumeral(lead) &&
      from > 1 &&
      gapIsWhitespace(node, lead, toks[from] as TermToken) &&
      isClausePredicateAt(toks, from - 2)
    ) {
      return true;
    }
  }
  // A determiner immediately before the span (`The repair enzymes methylate`)
  // proves the plural head nominal when the span is a subject head immediately
  // followed by its base-form predicate. It does not rescue a clause such as
  // `The boundary collides with` or `The ribosome translates mRNA`, where the
  // trailing word is the predicate rather than the subject head.
  if (from > 0) {
    const lead = toks[from - 1] as TermToken;
    if (
      isSupportingDeterminer(toks, from - 1) &&
      gapIsWhitespace(node, lead, toks[from] as TermToken) &&
      !hasVerbStem(toks[to]) &&
      isBaseVerbShape(toks[to + 1]) &&
      hasBaseObjectAhead(toks, to)
    ) {
      return true;
    }
  }
  if (to > from && isProvablyAdjectival(toks[to - 1])) return true;
  // A name-led weak plural head followed by its own base predicate and object
  // is the nominal head of this span (`Electron transport chains produce
  // ATP`), even when the span begins with a name.
  if (isWeakPluralCompoundSubjectHead(toks, to)) return true;
  return hasLongerDeterminerLedTerm(node, toks, from, to);
}

/** True when a multiword span ends in a third-person-looking form and the
 * span contains no independent, non-lexical evidence that the final word is
 * nominal. Such a span is not blankable and its tokens must be shadowed. */
export function requiresThirdPersonDisambiguation(
  node: ParsedTextNode,
  toks: readonly TermToken[],
  from: number,
  to: number,
): boolean {
  if (to <= from) return false;
  if (!isThirdPersonLike(toks[to])) return false;
  return !hasNominalDisambiguation(node, toks, from, to);
}

/** An adjacent pair that the older structural pair proof would have accepted
 * before this disambiguation rule existed. It is exactly the shadow unit: a
 * rejected clause such as `boundary collides` must not re-expose either half.
 */
export function isAmbiguousThirdPersonPair(
  node: ParsedTextNode,
  toks: readonly TermToken[],
  from: number,
): boolean {
  if (!requiresThirdPersonDisambiguation(node, toks, from, from + 1)) return false;
  return isProvenCompoundPair(node, toks, from, from + 1, false);
}

function isNameModifier(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  if (!isWord(tok)) return false;
  const capitalized = /^\p{Lu}/u.test(tok.text);
  if (!capitalized && !tok.acronym) return false;
  if (STOPWORDS.has(tok.normalized) || DETERMINERS.has(tok.normalized)) return false;
  if (!tok.acronym && tok.letters < 2) return false;
  // Mid-sentence capitalisation or an acronym is a proper name. A
  // sentence-initial capital is a name only when the name-compound verdict
  // recognizes the whole subject; otherwise it is a subject head
  // (`Enzymes lower ...`, `Kinase autophosphorylates ...`).
  if (tok.acronym) return true;
  if (!tok.sentenceStart) return true;
  if (nameCompoundAt(toks, index)) return true;
  const next = toks[index + 1];
  if (!isWord(next)) return false;
  // `Gibbs free energy`: a sentence-initial name followed by an adjective.
  if (isAdjectiveToken(next)) return true;
  // `Gap junctions`: a name followed by a plural whose singular is a strong
  // noun. `Enzymes lower` is a subject and base verb, not a name.
  if (next.normalized.endsWith('s') && !next.normalized.endsWith('ss')) {
    const stem = next.normalized.slice(0, -1);
    return IRREGULAR_PLURALS.has(next.normalized) || NOUN_SUFFIX_RE.test(stem);
  }
  return false;
}

/** True when the predicate at `index` has a proven nominal object. This is
 * used only to prefer the object over a sentence-initial name subject; the
 * object proof is the same noun proof candidates use, not a guess from the
 * next word. */
function hasProvenObjectAfter(
  source: string,
  node: ParsedTextNode,
  toks: readonly TermToken[],
  predicate: number,
): boolean {
  const object = predicate + 1;
  if (!isWord(toks[object])) return false;
  // Two-word objects (`amino acids`) are complete terms; a modifier + 3sg head
  // (`equilibrium shifts`) is not, so `isProvenNounPhrase` decides first.
  if (isWord(toks[object + 1]) && isProvenNounPhrase(source, node, toks, object, object + 1)) {
    return true;
  }
  // A noun-shaped word followed by a 3sg-looking word is the head of a longer
  // object (`equilibrium shifts`), not a standalone object.
  if (isThirdPersonLike(toks[object + 1])) return false;
  return isProvenNounWord(source, node, toks, object);
}

/** True when the token at `index` is followed by a bare predicate with its
 * own object (`transporters move sugars`, `transporters use the sodium
 * gradient`). This is used only to decide that a longer run is ambiguous; it
 * does not prove the trailing word finite or nominal. */
export function hasBarePredicateWithObject(
  toks: readonly TermToken[],
  index: number,
): boolean {
  const verb = toks[index + 1];
  if (!isWord(verb)) return false;
  // Do not read across a sentence boundary (`sheets. Gap junctions ...`).
  if (verb.sentenceStart) return false;
  if (isNumeral(verb) || isThirdPersonLike(verb)) return false;
  // A base-form stopword (`use`) still takes an object; function words that
  // cannot be predicates are excluded before that fallback is considered.
  if (
    isPreposition(verb) ||
    isCoordinator(verb) ||
    isSubordinator(verb) ||
    isSupportingDeterminer(toks, index + 1) ||
    BLOCKING_STOPWORDS.has(verb.normalized)
  ) {
    return false;
  }
  // The object may be determiner-led (`use the sodium gradient`); skip the
  // determiner before testing for a noun head. A determiner-led object is
  // also evidence that a participle-shaped or modifier-shaped word is acting
  // as a predicate/reduced relative (`transporters need the gradient`,
  // `transporters activated the channel`), so those forms are safe to accept
  // for run shadowing here without changing the finite-verb proof.
  let objectIndex = index + 2;
  while (isSupportingDeterminer(toks, objectIndex)) objectIndex += 1;
  const determinerLedObject = objectIndex > index + 2;
  if ((isVerbForm(verb) || isModifierToken(toks, index + 1) || isAdverbToken(verb)) && !determinerLedObject) {
    return false;
  }
  const basePredicate =
    isBaseVerbShape(verb) ||
    BASE_VERB_STOPWORDS.has(verb.normalized) ||
    (STOPWORDS.has(verb.normalized) && verb.letters >= 3);
  if (!basePredicate && !determinerLedObject) return false;
  const object = toks[objectIndex];
  if (object !== undefined && !isWord(object) && !isChemistryToken(object)) return false;
  if (object !== undefined) {
    if (
      isPotentialNounHead(object) ||
      isNumeral(object) ||
      isChemistryToken(object)
    ) {
      return true;
    }
  }
  // A predicate followed by a prepositional or adverbial continuation
  // (`transporters rely on the gradient`) also marks the end of the run.
  return isBasePredicateAfter(toks, index);
}

export function isThirdPersonLike(tok: TermToken | undefined): boolean {
  if (!isWord(tok)) return false;
  const word = tok.normalized;
  if (!word.endsWith('s') || word.endsWith('ss') || /(?:us|is|as|ics|os)$/.test(word)) return false;
  // `news`, `means`, `series` are singular; the closed set is short and these
  // words are not useful technical verbs.
  if (/^(?:news|means|series|species|lens|diabetes|measles|rabies|herpes|scabies)$/u.test(word)) {
    return false;
  }
  return true;
}

function isVerbForm(tok: TermToken | undefined): boolean {
  if (!isWord(tok)) return false;
  const word = tok.normalized;
  // `during` is a preposition, not a participle; treating it as a verb form
  // hid the base predicate in `clusters expand during ...` and made the plural
  // head look finite.
  if (PREPOSITIONS.has(word)) return false;
  return (
    (word.endsWith('ing') && word.length > 4) ||
    (word.endsWith('ed') && word.length > 3) ||
    IRREGULAR_PAST.has(word)
  );
}

/** A past participle used attributively before a noun (`sorted array`,
 * `completed actions`). It is a verb form morphologically, but it is not a
 * finite predicate here, and the noun head that follows owns the term. This
 * is deliberately limited to past-participle spellings; an `-ing` form is
 * left to the existing predicate/compound rules. */
function isAttributiveParticipleAt(
  toks: readonly TermToken[],
  index: number,
  headIndex: number,
): boolean {
  const tok = toks[index];
  if (!isWord(tok) || !isVerbForm(tok)) return false;
  if (isProvablyFiniteVerbAt(toks, index)) return false;
  // Only the immediate noun head is licensed. A phrase such as
  // `unfolded protein response` keeps its existing compound proof; this
  // modifier rule exists for `sorted array` and `completed actions`.
  if (headIndex !== index + 1) return false;
  const next = toks[headIndex];
  if (next === undefined || !isWord(next)) return false;
  if (STOPWORDS.has(next.normalized) || DETERMINERS.has(next.normalized)) return false;
  if (isVerbForm(next) || isThirdPersonLike(next) || isAdverbToken(next)) return false;
  if (isModifierToken(toks, index + 1) && !isStrongSingularNoun(next)) return false;
  return tok.normalized.endsWith('ed') || IRREGULAR_PAST.has(tok.normalized);
}

function isStrongSingularNoun(tok: TermToken | undefined): boolean {
  if (!isWord(tok) || tok.acronym) return false;
  if (STOPWORDS.has(tok.normalized) || isVerbForm(tok) || isThirdPersonLike(tok)) return false;
  if (ADJECTIVE_WORDS.has(tok.normalized)) return false;
  return NOUN_SUFFIX_RE.test(tok.normalized);
}

function isPluralLike(tok: TermToken | undefined): boolean {
  if (!isWord(tok)) return false;
  const word = tok.normalized;
  if (IRREGULAR_PLURALS.has(word)) return true;
  if (!word.endsWith('s') || word.endsWith('ss')) return false;
  if (/(?:us|is|as|ics|os)$/.test(word)) return false;
  return true;
}

function isCompoundHeadToken(tok: TermToken | undefined): boolean {
  if (!isWord(tok) || tok.acronym) return false;
  if (STOPWORDS.has(tok.normalized) || isVerbForm(tok) || isThirdPersonLike(tok)) return false;
  return COMPOUND_HEAD_SUFFIX_RE.test(tok.normalized);
}

/** True when a token after a past/participial form can start a new object
 * phrase. `researchers purified recombinant protein` is a finite predicate
 * followed by an object; `removes damaged cells` is a participle modifying
 * the next noun, so its head is not a standalone term. */
function canStartAfterVerbForm(toks: readonly TermToken[], index: number): boolean {
  const before = toks[index - 1];
  if (!isWord(before)) return false;
  // The verb form itself must have a subject-like noun immediately before it.
  const subject = toks[index - 2];
  if (!isWord(subject)) return false;
  return isNounLikeAt(toks, index - 2);
}

/** Evidence that a word is a noun without looking left: acronym, a strong
 * singular or plural ending, or a compound-head ending. */
function hasIntrinsicNounEvidence(tok: TermToken | undefined): boolean {
  if (!isWord(tok)) return false;
  return (
    tok.acronym ||
    isStrongSingularNoun(tok) ||
    isPluralLike(tok) ||
    isCompoundHeadToken(tok)
  );
}

function isImperativeShape(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  const next = toks[index + 1];
  if (!isWord(tok)) return false;
  if (!tok.sentenceStart) return false;
  if (!isWord(next)) return false;
  if (DETERMINERS.has(next.normalized) || isNumeral(next)) return true;
  if (BLOCKING_STOPWORDS.has(next.normalized) && !LINKING_VERBS.has(next.normalized)) {
    return true;
  }
  // `Check for the P`: a sentence-initial word with no intrinsic noun evidence
  // followed by a preposition or adverb is an imperative, not a subject. A
  // real subject (`Water for the reaction`) carries noun morphology.
  if (
    (isPreposition(next) || isAdverbToken(next)) &&
    !hasIntrinsicNounEvidence(tok)
  ) {
    return true;
  }
  // `Define entropy`: a sentence-initial non-noun followed by a strong noun
  // is an imperative. A real subject (`Rubisco fixes`, `Energy is`) is either
  // a strong noun itself or is followed by a predicate.
  if (isStrongSingularNoun(next)) {
    return !isStrongSingularNoun(tok) && !isPluralLike(tok) && !tok.acronym;
  }
  return false;
}

/** True when a predicate appears earlier in the same sentence. A coordinated
 * third-person form then continues the predicate (`consumes ... and
 * produces ...`), rather than starting a new noun phrase. */
type PredicateBeforeIndex = {
  prevSentenceStart: Int32Array;
  predicatePrefix: Int32Array;
  complete: boolean;
};
const predicateBeforeCache = new WeakMap<readonly TermToken[], PredicateBeforeIndex>();

/** For each index: the nearest sentence-start token before it, and the count
 * of predicate-shaped tokens strictly before it. A backward scan for an
 * earlier predicate stops at the sentence start, so on one long
 * unpunctuated sentence every query rescans the sentence prefix; the prefix
 * counts answer the same question in O(1) after one O(n) pass. The entry is
 * published before filling with `complete: false`: the finite-verb proof the
 * fill calls must never re-enter the index build, and a re-entrant query
 * falls back to the direct scan instead of reading partial counts. */
function predicateBeforeIndexFor(toks: readonly TermToken[]): PredicateBeforeIndex {
  let cached = predicateBeforeCache.get(toks);
  if (cached !== undefined) return cached;
  cached = {
    prevSentenceStart: new Int32Array(toks.length),
    predicatePrefix: new Int32Array(toks.length + 1),
    complete: false,
  };
  predicateBeforeCache.set(toks, cached);
  let sentenceStart = -1;
  for (let i = 0; i < toks.length; i += 1) {
    cached.prevSentenceStart[i] = sentenceStart;
    const tok = toks[i] as TermToken;
    const predicate =
      isProvablyFiniteVerbAt(toks, i) || (isVerbForm(tok) && !isAdjectiveToken(tok));
    cached.predicatePrefix[i + 1] = (cached.predicatePrefix[i] as number) + (predicate ? 1 : 0);
    if (tok.sentenceStart) sentenceStart = i;
  }
  cached.complete = true;
  return cached;
}

function hasPredicateBefore(toks: readonly TermToken[], index: number): boolean {
  if (index <= 0) return false;
  const cached = predicateBeforeIndexFor(toks);
  if (!cached.complete) {
    for (let i = index - 1; i >= 0; i -= 1) {
      const tok = toks[i] as TermToken;
      if (tok.sentenceStart) break;
      if (isProvablyFiniteVerbAt(toks, i)) return true;
      if (isVerbForm(tok) && !isAdjectiveToken(tok)) return true;
    }
    return false;
  }
  const bound = (cached.prevSentenceStart[index] as number) + 1;
  return (cached.predicatePrefix[index] as number) - (cached.predicatePrefix[bound] as number) > 0;
}

function hasNounSupport(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  if (!isWord(tok)) return false;
  if (index <= 0) {
    if (tok.sentenceStart) return !isImperativeShape(toks, index);
    // A text node can begin mid-sentence after emphasis or a link, so there is
    // no left context to prove nounhood: require intrinsic noun evidence
    // (`**did** stick` must not make `stick` a noun).
    return hasIntrinsicNounEvidence(tok);
  }
  const prev = toks[index - 1] as TermToken;
  // A third-person form coordinated with an earlier predicate is the second
  // verb of the clause (`consumes oxygen and produces carbon dioxide`), not a
  // plural noun.
  if (
    isThirdPersonLike(tok) &&
    (prev.normalized === 'and' || prev.normalized === 'or') &&
    hasPredicateBefore(toks, index - 1)
  ) {
    return false;
  }
  if (!gapIsWhitespace(tok.node, prev, tok)) return tok.sentenceStart;
  if (isSupportingDeterminer(toks, index - 1)) return true;
  if (isNumeral(prev) || isPreposition(prev) || isCoordinator(prev)) return true;
  if (isSubordinator(prev)) return true;
  if (isModifierToken(toks, index - 1)) return true;
  if (isNameModifier(toks, index - 1)) {
    // An acronym is a name modifier for a following noun (`ATP synthase`)
    // but not for a following 3sg/base verb (`DNA stores`).
    if (prev.acronym && (isThirdPersonLike(tok) || isVerbForm(tok))) return false;
    return true;
  }
  if (prev.normalized.endsWith('ly') && prev.letters > 3) return false;
  if (isVerbForm(prev)) {
    return (
      isAttributiveParticipleAt(toks, index - 1, index) ||
      canStartAfterVerbForm(toks, index - 1)
    );
  }
  if (isNounLikeAt(toks, index - 1)) return false;
  if (BLOCKING_STOPWORDS.has(prev.normalized)) return false;
  // A verb-like stopword (`moves`, `carry`, `uses`) or an unknown predicate
  // opens the object phrase.
  return true;
}

/** Noun-likeness is recursively defined (a head is supported by the token before
 * it), so an uncached walk over a long unpunctuated run doubles at every step.
 * Tokens are immutable and live for one extraction; cache per token array. */
const nounLikeCache = new WeakMap<readonly TermToken[], Map<number, boolean>>();

function isNounLikeAt(toks: readonly TermToken[], index: number): boolean {
  let cache = nounLikeCache.get(toks);
  if (cache === undefined) {
    cache = new Map();
    nounLikeCache.set(toks, cache);
  }
  const cached = cache.get(index);
  if (cached !== undefined) return cached;
  const result = computeNounLikeAt(toks, index);
  cache.set(index, result);
  return result;
}

function computeNounLikeAt(toks: readonly TermToken[], index: number): boolean {
  const tok = toks[index];
  if (!isWord(tok) || !eligibleWordTok(tok)) return false;
  if (isVerbForm(tok)) return false;
  if (isAdjectiveToken(tok) || isHyphenatedModifier(tok)) return false;
  if (isThirdPersonLike(tok)) {
    // A plural noun needs positive support: a determiner/adjective/numeral/
    // preposition or a predicate boundary. After another noun this shape is
    // a subject-verb window (`enzyme methylates`, `channel proteins`), not a
    // compound.
    if (isStrongSingularNoun(tok)) return true;
    return hasNounSupport(toks, index);
  }
  if (isStrongSingularNoun(tok)) return true;
  if (isPluralLike(tok)) return hasNounSupport(toks, index);
  // A bare singular can close a compound (`sodium pump exports`, `histone
  // mark that`, `energy currency of`), which then lets the following
  // predicate be rejected as a new phrase.
  if (isCompoundHeadInContext(toks, index)) return true;
  // A bare singular is a noun only in a noun-requiring position.
  return hasNounSupport(toks, index);
}

/**
 * Two tokens sit side by side on one line. A line break inside a paragraph
 * renders as a space, but a phrase across it joins separate lines, such as
 * the end of one `Term: definition` line and the next line's term.
 */
export function gapIsWhitespace(node: ParsedTextNode, a: TermToken, b: TermToken): boolean {
  const between = node.text.slice(a.end - node.range.start, b.start - node.range.start);
  return /^[^\S\n]+$/.test(between);
}

function canStartAt(
  node: ParsedTextNode,
  toks: readonly TermToken[],
  index: number,
  isCueBoundary?: (tok: TermToken) => boolean,
): boolean {
  if (index <= 0) return true;
  const prev = toks[index - 1] as TermToken;
  const tok = toks[index] as TermToken;
  if (!gapIsWhitespace(node, prev, tok)) return true;
  // The concept after a definition cue (`P means photosynthesis`, `this is
  // called osmosis`) is a fresh nominal expression, even when the cue itself
  // is not an ordinary stopword.
  if (isCueBoundary?.(prev)) return true;
  // A proven finite predicate (the proof requires a subject before it) opens
  // its object or complement (`Glycolysis splits | glucose`). The
  // sentence-start guard keeps a sentence-initial noun that also looks like a
  // verb (`Cells decarboxylate`) from being read as its own predicate.
  if (!prev.sentenceStart && isProvablyFiniteVerbAt(toks, index - 1)) {
    return true;
  }
  // A copula/result link opens its nominal complement (`concept is |
  // osmosis`, `the result becomes | energy`). The noun proof still decides
  // whether the complement is a noun rather than an adjective.
  if (LINKING_VERBS.has(prev.normalized)) return true;
  // The second word of a proven compound cannot start its own span; the
  // full term owns both halves (`rice cultivation`, not `cultivation in the
  // valley`).
  if (isWord(prev) && isProvenCompoundPair(node, toks, index - 1, index)) return false;
  if (isSupportingDeterminer(toks, index - 1)) return true;
  if (isNumeral(prev) || isPreposition(prev) || isCoordinator(prev)) return true;
  if (isSubordinator(prev)) return true;
  // A modifier cannot begin a new term in the middle of a content-word run
  // (`calcium calmodulin dependent kinase II`): the preceding word is part of
  // the same compound, so starting at `dependent` would truncate it. A
  // determiner, preposition, numeral, coordinator or predicate before the
  // modifier is a real phrase boundary and was handled above.
  if (
    isModifierToken(toks, index) &&
    isWord(prev) &&
    !STOPWORDS.has(prev.normalized) &&
    !isVerbForm(prev) &&
    !isThirdPersonLike(prev)
  ) {
    return false;
  }
  if (isModifierToken(toks, index - 1) || isNameModifier(toks, index - 1)) return false;
  // The object of a base-form predicate after a plural subject (`pumps
  // restore ion gradients`, `Cells need energy`) is a fresh noun phrase. This
  // precedes the participle test because an `-ed` spelling alone does not make
  // a base verb (`need`, `feed`, `proceed`) a past participle.
  if (
    isBaseVerbShape(prev) &&
    hasPluralSubjectBefore(toks, index - 1) &&
    isPotentialNounHead(tok)
  ) {
    return true;
  }
  if (isVerbForm(prev)) return canStartAfterVerbForm(toks, index - 1);
  // A word after an ordinary content word is a continuation of the same
  // nominal expression (`transport | chain`, `charlie | delta`), not a new
  // term. Predicates and function words above are real boundaries.
  if (
    isWord(prev) &&
    !STOPWORDS.has(prev.normalized) &&
    !isPreposition(prev) &&
    !isCoordinator(prev) &&
    !isSubordinator(prev) &&
    !isVerbForm(prev) &&
    !isThirdPersonLike(prev)
  ) {
    return false;
  }
  // A chemistry head is a complete subject; a 3sg form after it is a
  // predicate (`NAD+ accepts electrons`), not a new term.
  if (isChemistryToken(prev) && isThirdPersonLike(tok)) return false;
  // A base-form word after a 3sg-looking word that is itself preceded by a
  // noun is the predicate of a compound subject (`membrane pores | regulate`),
  // so it cannot start a new term either.
  if (
    index >= 2 &&
    hasVerbStem(tok) &&
    hasBaseObjectAhead(toks, index) &&
    isThirdPersonLike(prev) &&
    isNounLikeAt(toks, index - 2)
  ) {
    return false;
  }
  if (isNounLikeAt(toks, index - 1)) return false;
  // `... pumps restore ion gradients`, `Sodium ions flow inward`: a base-form
  // predicate after a likely plural subject is a clause, not a new noun
  // phrase. The one structurally distinct continuation is a known noun
  // compound whose first word has positive noun shape (`fixes carbon dioxide`,
  // `exports sodium ions`); a productive verb-shape word (`phosphorylate`,
  // `lower`) is still a predicate.
  if (
    isBaseVerbShape(tok) &&
    hasPluralSubjectBefore(toks, index) &&
    !hasVerbStem(prev)
  ) {
    const continuesCompound =
      (isCompoundHeadToken(tok) || isStrongSingularNoun(tok) || tok.acronym) &&
      isPotentialNounHead(toks[index + 1]);
    if (!continuesCompound) return false;
  }
  if (BLOCKING_STOPWORDS.has(prev.normalized)) return false;
  // A verb-like stopword or an unknown predicate opens a new noun phrase.
  return true;
}

function rightEdgeAllows(
  node: ParsedTextNode,
  toks: readonly TermToken[],
  to: number,
): boolean {
  const next = toks[to + 1];
  if (next === undefined) return true;
  const last = toks[to] as TermToken;
  if (!gapIsWhitespace(node, last, next)) return true;
  if (isCoordinator(next) || isPreposition(next)) {
    // `of` and `in` extend the term; a window ending before them is only a
    // complete prefix when the complement is determiner-led (`total heat
    // content` before `of a system`). A bare complement makes the shorter
    // window a truncated term.
    if (next.normalized === 'of' || next.normalized === 'in') {
      const after = toks[to + 2];
      if (after === undefined) return false;
      if (isSupportingDeterminer(toks, to + 2)) return true;
      return false;
    }
    return true;
  }
  if (isSupportingDeterminer(toks, to + 1)) return false;
  if (isModifierToken(toks, to + 1)) return false;
  if (isThirdPersonLike(next)) {
    // Only a positionally proven predicate closes the phrase here, except
    // when the phrase ends in an adjective-shaped nominal head
    // (`loop invariant states`, `equilibrium constant depends`). The final
    // adjective is what makes `loop invariant` the term instead of the
    // predicate `invariant states`.
    if (isProvablyFiniteVerbAt(toks, to + 1)) return true;
    if (isWord(last) && isAdjectiveToken(last) && !hasNounStemEvidence(next)) return true;
    // A 3sg form with a following predicate of its own is the subject of that
    // predicate (`... membrane pores regulate`), so closing would truncate the
    // term into `Mitochondrial outer membrane`.
    return false;
  }
  // A plural head immediately before a noun-shaped base predicate is that
  // predicate's subject, so the subject window is complete (`Spindle fibers |
  // function during mitosis`) even though `function` is noun-shaped and would
  // otherwise read as a compound head that continues the term.
  if (isPluralLike(last) && isNounShapedPredicateAt(toks, to + 1)) return true;
  // A name-led weak plural compound subject is complete before its base
  // predicate (`Electron transport chains | release energy`), including when
  // the predicate spelling is also a compound-head shape (`release`).
  if (isWeakPluralCompoundSubjectHead(toks, to)) return true;
  if (isPotentialNounHead(next)) {
    // A plural noun head followed by a productive technical predicate closes
    // the noun phrase (`protein kinases | phosphorylate substrates`); an
    // ordinary `-ate` noun (`citrate`) continues the compound instead. A
    // plain `-ate` predicate with its own object (`rafts concentrate
    // signaling proteins`) is also a boundary.
    if (
      isPluralLike(last) &&
      isBaseVerbShape(next) &&
      (PRODUCTIVE_VERB_RE.test(next.normalized) || isBasePredicateAfter(toks, to))
    ) {
      return true;
    }
    return false;
  }
  // A content word that is not a predicate continues the nominal expression.
  // Ending before it truncates the term (`end of the electron | transport
  // chain`), so this window is not complete. A base-form predicate after a
  // plural subject (`processes include`) is a clause boundary, not a
  // continuation.
  if (
    isWord(next) &&
    !STOPWORDS.has(next.normalized) &&
    !isPreposition(next) &&
    !isCoordinator(next) &&
    !isSubordinator(next) &&
    !isAdverbToken(next)
  ) {
    const predicate =
      isVerbForm(next) ||
      isThirdPersonLike(next) ||
      (isBaseVerbShape(next) && hasPluralSubjectBefore(toks, to + 1));
    if (!predicate) return false;
  }
  // A following predicate/participle/unknown word closes the noun phrase.
  return true;
}

/**
 * A span is blankable only when every token fits the closed noun-phrase
 * grammar and no token is a possible finite/non-finite verb form outside a
 * noun-requiring position.
 */
/**
 * Extraction asks the same window proof several times: once for frequency,
 * once for shadowing, once for the candidate, and again for ambiguity checks.
 * A token array is immutable for its lifetime, and the proof depends only on
 * that array and the two indexes, so memoize per array. The key packs
 * `(from, to, enforceThirdPersonDisambiguation)` without allocating strings.
 */
type NounPhraseProofCache = {
  source: string;
  node: ParsedTextNode;
  entries: Map<number, boolean>;
};
const nounPhraseProofCache = new WeakMap<readonly TermToken[], NounPhraseProofCache>();

export function isProvenNounPhrase(
  source: string,
  node: ParsedTextNode,
  toks: readonly TermToken[],
  from: number,
  to: number,
  enforceThirdPersonDisambiguation = true,
): boolean {
  if (from < 0 || to <= from || to >= toks.length) return false;
  let cache = nounPhraseProofCache.get(toks);
  if (cache === undefined || cache.source !== source || cache.node !== node) {
    cache = { source, node, entries: new Map<number, boolean>() };
    nounPhraseProofCache.set(toks, cache);
  }
  const key =
    (from * (toks.length + 1) + to) * 2 +
    (enforceThirdPersonDisambiguation ? 1 : 0);
  const cached = cache.entries.get(key);
  if (cached !== undefined) return cached;
  const result = proveNounPhrase(
    source,
    node,
    toks,
    from,
    to,
    enforceThirdPersonDisambiguation,
  );
  cache.entries.set(key, result);
  return result;
}

function proveNounPhrase(
  source: string,
  node: ParsedTextNode,
  toks: readonly TermToken[],
  from: number,
  to: number,
  enforceThirdPersonDisambiguation: boolean,
): boolean {
  if (from < 0 || to <= from || to >= toks.length) return false;
  const first = toks[from] as TermToken;
  const last = toks[to] as TermToken;
  if (!isWord(first) || !(isWord(last) || isChemistryToken(last))) return false;
  if (startsInsideProperName(toks, from)) return false;
  if (isProperNamePhrase(toks, from, to)) return true;
  // A determiner-led noun + adjective-shaped head (`loop invariant`,
  // `action potential`, `equilibrium constant`) is a nominal compound, not a
  // noun followed by a predicate. The right edge must still be a predicate or
  // term boundary, and the first token must already be noun-supported.
  if (
    to === from + 1 &&
    from > 0 &&
    isSupportingDeterminer(toks, from - 1) &&
    isNounLikeAt(toks, from) &&
    isAdjectiveToken(toks[to]) &&
    rightEdgeAllows(node, toks, to)
  ) {
    return true;
  }
  // A capitalized name word can be shorter than the ordinary three-letter
  // content floor (`Le Chatelier`); the name verdict below still decides
  // whether the span is a subject.
  if (startsInsideName(toks, from)) return false;
  // A span that starts at a name but stops before its head is a prefix, not
  // a term: `Van der` and `Van der Waals` are fragments of `Van der Waals
  // force`, and `Watson and Crick` is a fragment of `Watson and Crick model`.
  const nameSpan = nameSpanAt(toks, from);
  if (nameSpan !== null && to < nameSpan.head) return false;
  // A name run that ends on its head is the modifier prefix of a longer
  // compound subject when the next word continues that compound and carries
  // its own predicate:
  //
  //   Electron transport | chain produces
  //   Electron transport | chains produce
  //
  // The fragment is not a term, so no sub-span of it may be blanked. Two
  // base-form verbs cannot be adjacent (`chain produces`), so the singular
  // middle word is a noun head; in the plural shape a productive 3sg verb
  // (`calculates`) is the name's predicate, while a non-productive plural
  // (`chains`) before a base predicate is the compound head.
  if (nameSpan !== null && to === nameSpan.head) {
    const next = toks[nameSpan.head + 1];
    if (
      nameSpan.predicate === null &&
      isBaseVerbShape(next) &&
      isProvablyFiniteVerbAt(toks, nameSpan.head + 2)
    ) {
      return false;
    }
    if (
      nameSpan.head === from + 1 &&
      isBaseVerbShape(toks[nameSpan.head]) &&
      isPluralLike(next) &&
      !hasVerbStem(next) &&
      isBasePredicateAfter(toks, nameSpan.head + 1)
    ) {
      return false;
    }
  }
  // An exact name run is a complete term. When the predicate has a proven
  // object, the object may still win selection (`Watson and Crick model moves
  // glucose`), but no proper sub-span of the name is ever blankable. This also
  // covers a name led by a lowercase particle (`de la Cruz model`) and a
  // plural head (`Van der Waals interactions`), both of which the ordinary
  // first-word proof rejects.
  if (
    nameSpan !== null &&
    nameSpan.head === to &&
    (nameSpan.predicate === null ||
      !hasProvenObjectAfter(source, node, toks, nameSpan.predicate))
  ) {
    return true;
  }
  const firstName = isNameWord(first) || /^\p{Lu}$/u.test(first.text);
  const ordinalModifierFirst = ORDINAL_MODIFIERS.has(first.normalized) && to > from;
  if (!eligibleWordTok(first) && !firstName && !ordinalModifierFirst) return false;
  if (isWord(last) && !eligibleWordTok(last) && !isChemistryToken(last)) return false;
  if (
    (STOPWORDS.has(first.normalized) && !ordinalModifierFirst) ||
    STOPWORDS.has(last.normalized)
  ) {
    return false;
  }
  if (PREPOSITIONS.has(first.normalized) || COORDINATORS.has(first.normalized)) return false;
  // An infinitive marker directly before a two-word base-verb + object span
  // (`to release energy`) makes the span a predicate, not a term. This runs
  // before the two-word compound shortcut because a verb + object is not a
  // compound noun. A true noun after `to` (`to energy`) carries noun
  // morphology on its first token and is unaffected.
  const previous = toks[from - 1];
  if (
    to === from + 1 &&
    previous !== undefined &&
    isWord(previous) &&
    previous.normalized === 'to' &&
    gapIsWhitespace(node, previous, first) &&
    isBaseVerbShape(first) &&
    isPotentialNounHead(last)
  ) {
    return false;
  }
  // The name verdict owns the whole subject span, including multiword names.
  // A sentence-initial subject is a fallback when its predicate takes no
  // proven object; against a proven object, the object remains the concept.
  const nameCompound = nameCompoundAt(toks, from);
  if (
    nameCompound !== null &&
    nameCompound.head === to &&
    nameCompound.predicate === to + 1
  ) {
    if (from === 0 && hasProvenObjectAfter(source, node, toks, to + 1)) {
      // Keep the established object-first eponyms (`Ames test detects`,
      // `Krebs cycle produces`), but a newly recognized single-word name is
      // the term even when its predicate takes an object. This is what keeps
      // `Calvin cycle`, `Cori cycle`, `Urea cycle`, `Golgi apparatus`,
      // `Benedict test` and `Warburg effect` blankable.
      const first = toks[from];
      if (
        nameCompound.head === from + 1 &&
        isWord(first) &&
        !OBJECT_FIRST_NAME_WORDS.has(first.normalized)
      ) {
        return true;
      }
      return false;
    }
    return true;
  }
  if (
    to === from + 1 &&
    isProvenCompoundPair(node, toks, from, to, enforceThirdPersonDisambiguation)
  ) {
    return true;
  }
  // A pair whose first token is the clause predicate is a clause, not a term.
  // The compound shortcut above already uses the pair verdict; falling through
  // to the per-token finite proof would let `produces ATP` back in through the
  // weaker route. A capitalized name (`Krebs cycle`) is not a clause predicate
  // here, so it still reaches the noun-phrase grammar below.
  if (to === from + 1 && isClausePredicateAt(toks, from)) {
    return false;
  }
  // A span that starts on the predicate of a preceding plural subject is a
  // clause tail, not a term (`function in transport`). Only the closed set of
  // noun-shaped predicates is rejected here: an ordinary `-s`-shaped word
  // before a noun (`regulates blood sugar`) is not proof of a subject, and its
  // object stays blankable.
  if (isWord(first) && isNounShapedPredicateAt(toks, from)) return false;
  // The remaining fall-through checks are a conjunction of pure predicates,
  // so their order cannot change the verdict. The span-wide scans run last:
  // `rightEdgeAllows` and `canStartAt` decide from the edge tokens, and the
  // grammar below usually rejects at its second token, while the
  // finite-predicate scan touches every token in the span.
  if (!canStartAt(node, toks, from)) return false;
  if (!rightEdgeAllows(node, toks, to)) return false;
  // An imperative verb opening the sentence followed by its object and a
  // prepositional phrase (`Incubate lysate with protease`) is a clause, not
  // a term. A sentence-initial compound followed by its predicate (`Lactate
  // dehydrogenase converts`) is still a term.
  if (
    first.sentenceStart &&
    isBaseVerbShape(first) &&
    !hasNounStemEvidence(first) &&
    isPreposition(toks[to + 1])
  ) {
    return false;
  }
  if (isModifierToken(toks, to) && !isStrongSingularNoun(last)) return false;

  let seenHead = false;
  let hasAnyHead = false;
  let allowedAdjective = true;
  let afterConnector = false;
  let firstHeadIndex = from;
  let compoundSeen = false;
  let i = from;
  while (i <= to) {
    const tok = toks[i] as TermToken;
    if (isChemistryToken(tok)) {
      // A formula can complete a term (`histone H3`) but cannot start one or
      // be followed by more words; those shapes are handled by atomic
      // chemistry candidates instead.
      if (!seenHead || i !== to) return false;
      i += 1;
      continue;
    }
    if (!isWord(tok)) return false;
    // An ordinal before a content head is a quantity modifier, not the term
    // (`second derivative test`). It cannot be the final token.
    if (ORDINAL_MODIFIERS.has(tok.normalized) && i < to) {
      i += 1;
      continue;
    }
    if (
      STOPWORDS.has(tok.normalized) &&
      !DETERMINERS.has(tok.normalized) &&
      tok.normalized !== 'of' &&
      tok.normalized !== 'in'
    ) {
      return false;
    }
    if (tok.normalized === 'of' || tok.normalized === 'in') {
      if (!seenHead || i === to) return false;
      // Once a compound has closed, a following complement belongs to the
      // sentence, not to that compound: `energy currency of the cell` keeps
      // `energy currency` as the term. A non-compound relational head
      // (`site of aerobic respiration`, `part of the universe`) still extends.
      if (compoundSeen) return false;
      if (!isWord(toks[i + 1] as TermToken)) return false;
      // The complement is a fresh noun phrase: its first head must use the
      // ordinary head proof, not the compound-head rule.
      seenHead = false;
      compoundSeen = false;
      afterConnector = true;
      allowedAdjective = true;
      i += 1;
      continue;
    }
    if (DETERMINERS.has(tok.normalized)) {
      if (!afterConnector) return false;
      afterConnector = false;
      i += 1;
      continue;
    }
    if (seenHead && isCompoundSecond(toks, firstHeadIndex, i, compoundSeen)) {
      compoundSeen = true;
      i += 1;
      continue;
    }
    // A past participle modifying the following noun (`sorted array`,
    // `completed actions`) is a modifier, not the predicate of the span.
    if (!seenHead && isAttributiveParticipleAt(toks, i, to)) {
      i += 1;
      continue;
    }
    if (isModifierToken(toks, i) || (isNameModifier(toks, i) && !seenHead)) {
      // A hyphenated participle is structurally a compound modifier for
      // sentence analysis, but it is still a non-finite verb form and cannot
      // be part of a blankable term (`protein-coupled receptors`).
      if (isVerbForm(tok)) return false;
      const adjectiveHead =
        i === to &&
        i > from &&
        isAdjectiveToken(tok) &&
        isNounLikeAt(toks, i - 1);
      if (!allowedAdjective && !adjectiveHead) return false;
      // A name/acronym can introduce a single head; a modifier must still
      // leave room for a head at the end. A noun + adjective-shaped head
      // (`loop invariant`, `action potential`, `equilibrium constant`) is the
      // exception: the adjective is the nominal head after a proven noun.
      if (isModifierToken(toks, i) && i === to) {
        if (!(i > from && isAdjectiveToken(tok) && isNounLikeAt(toks, i - 1))) {
          return false;
        }
      }
      i += 1;
      continue;
    }
    if (!seenHead) {
      if (!isNounLikeAt(toks, i)) return false;
      // After a connector the complement has a new head; compound checks
      // must use that head, not the pre-connector noun.
      firstHeadIndex = i;
      seenHead = true;
      hasAnyHead = true;
      allowedAdjective = false;
      afterConnector = false;
      i += 1;
      continue;
    }
    return false;
  }
  // A span containing a finite predicate in any position is a clause, never
  // a term (`ATP synthase produces ATP`, `sensor detects`).
  for (let i = from; i <= to; i += 1) {
    if (isProvablyFiniteVerbAt(toks, i)) return false;
  }
  if (
    enforceThirdPersonDisambiguation &&
    requiresThirdPersonDisambiguation(node, toks, from, to)
  ) {
    return false;
  }
  return (
    hasAnyHead &&
    seenHead &&
    (isWord(toks[to] as TermToken) || isChemistryToken(toks[to] as TermToken)) &&
    (!isWord(toks[to] as TermToken) ||
      !isModifierToken(toks, to) ||
      isStrongSingularNoun(toks[to] as TermToken) ||
      (to > from &&
        isAdjectiveToken(toks[to]) &&
        isNounLikeAt(toks, to - 1)))
  );
}

/** A single word is blankable only when it can start a noun phrase, is a noun
 * in that position, and is not the head of a longer term at this occurrence. */
export function isProvenNounWord(
  source: string,
  node: ParsedTextNode,
  toks: readonly TermToken[],
  index: number,
  isCueBoundary?: (tok: TermToken) => boolean,
): boolean {  const tok = toks[index];
  if (!isWord(tok) || !eligibleWordTok(tok)) return false;
  if (startsInsideProperName(toks, index)) return false;
  // A hyphenated proper name can be a complete term on its own when the
  // finite predicate follows it (`Estates-General was ...`). Ordinary
  // sentence-initial capitalized nouns are not names here; that distinction
  // is what keeps `Glycolysis splits glucose` from losing its object.
  if (
    isProperNameAtom(tok) &&
    (tok.text.includes('-') || CAPITALIZED_ORDINAL_NAMES.has(tok.normalized)) &&
    isNamePredicateAt(toks, index + 1)
  ) {
    return true;
  }
  if (startsInsideName(toks, index)) return false;
  if (STOPWORDS.has(tok.normalized)) return false;

  if (isVerbForm(tok)) return false;
  if (isAdverbToken(tok)) return false;
  if (isHyphenatedModifier(tok)) return false;
  if (isAdjectiveToken(tok) && !isStrongSingularNoun(tok)) return false;
  // A proven finite predicate is never a standalone noun blank. This is the
  // same owner the clause and pair proofs consume, so `regulates` in a
  // possessive sentence cannot slip through as a word candidate.
  if (isProvablyFiniteVerbAt(toks, index)) return false;
  // A word immediately before a plural subject head and its own predicate is a
  // modifier half of that subject, never a standalone term (`spindle fibers
  // are`, `spindle fibers function.`). The whole phrase is the term; when the
  // noun proof cannot span it, the fragment must stay unblanked.
  if (isPluralSubjectHeadAt(toks, index + 1)) return false;
  if (!canStartAt(node, toks, index, isCueBoundary)) return false;
  if (!isNounLikeAt(toks, index)) return false;
  const next = toks[index + 1];
  if (next !== undefined && isCueBoundary?.(next)) return true;
  if (
    next !== undefined &&
    tok.sentenceStart &&
    isPluralLike(tok) &&
    isWord(next) &&
    gapIsWhitespace(node, tok, next) &&
    !LINKING_VERBS.has(next.normalized) &&
    !isSupportingDeterminer(toks, index + 1) &&
    !isPreposition(next) &&
    !isCoordinator(next) &&
    !isVerbForm(next) &&
    !isNounLikeAt(toks, index + 1)
  ) {
    return false;
  }
  if (next !== undefined && gapIsWhitespace(node, tok, next)) {
    // A head followed by `of` is postmodified, not a complete term (`end of
    // the electron transport chain`, `part of the universe`). Either a longer
    // proven phrase owns it or it stays unblanked.
    if (next.normalized === 'of') return false;
    if (isSupportingDeterminer(toks, index + 1)) return false;
    if (isModifierToken(toks, index + 1)) return false;
    // A 3sg-looking neighbour followed by its own base-form predicate is the
    // head of the longer noun phrase, so this word is its modifier or prefix
    // (`committee | members preside`), never a standalone term.
    const afterNext = toks[index + 2];
    if (
      isThirdPersonLike(next) &&
      isWord(afterNext) &&
      isBaseVerbShape(afterNext) &&
      !isVerbForm(afterNext)
    ) {
      return false;
    }
    // Regular participles are attributive modifiers here (`heat added`), so
    // the bare head before them is only a fragment. Irregular past forms are
    // treated as finite predicates (`cat sat`), which still lets the subject
    // noun stand alone. `isVerbForm` excludes preposition-shaped `-ing` words
    // (`during`), which are phrase boundaries, not participles.
    if (
      isWord(next) &&
      (isVerbForm(next)
        ? !IRREGULAR_PAST.has(next.normalized)
        : NOUN_FOLLOWED_BY_PARTICIPLE.has(next.normalized))
    ) {
      return false;
    }
    if (isNounLikeAt(toks, index + 1)) return false;
    // A content word that is not a predicate continues the nominal phrase:
    // `electron | transport chain`, `plus | sign means`. The single word is a
    // prefix of that phrase, never a standalone term.
    if (
      isWord(next) &&
      !STOPWORDS.has(next.normalized) &&
      !isPreposition(next) &&
      !isCoordinator(next) &&
      !isSubordinator(next) &&
      !isAdverbToken(next)
    ) {
      const predicate =
        isVerbForm(next) ||
        isThirdPersonLike(next) ||
        (isBaseVerbShape(next) && hasPluralSubjectBefore(toks, index + 1));
      if (!predicate) return false;
    }
    // A following compound head means this word is a fragment of the longer
    // term, unless the next word is a predicate/unknown.
  }
  return true;
}

/**
 * Maximal runs of adjacent content words that end in a third-person-looking
 * token which cannot be proved finite. The run is the nominal window for that
 * ambiguity: `mitochondrial outer membrane pores`, `ribosomal protein gene
 * clusters`. When the complete window cannot be proved blankable, nothing
 * inside it may be blanked either, so callers shadow every window and token in
 * the run.
 */
export function enumerateNominalAmbiguityRuns(
  node: ParsedTextNode,
  toks: readonly TermToken[],
): PhraseWindow[] {
  const out: PhraseWindow[] = [];
  // Run starts for the backward scan below, computed in one forward pass:
  // the scan from `to` steps to each previous token while that token is a
  // whitespace-joined eligible word/formula that is not a determiner.
  const runStart = new Int32Array(toks.length);
  for (let i = 1; i < toks.length; i += 1) {
    const prev = toks[i - 1] as TermToken;
    const extendsRun =
      gapIsWhitespace(node, prev, toks[i] as TermToken) &&
      (isWord(prev) || isChemistryToken(prev)) &&
      (eligibleWordTok(prev) || /^\p{Lu}$/u.test(prev.text)) &&
      !isSupportingDeterminer(toks, i - 1);
    runStart[i] = extendsRun ? (runStart[i - 1] as number) : i;
  }
  for (let to = 1; to < toks.length; to += 1) {
    const tok = toks[to] as TermToken;
    if (!isThirdPersonLike(tok)) continue;
    if (isProvablyFiniteVerbAt(toks, to)) continue;
    // Only the subject-head ambiguity needs silencing: a plural head followed
    // by a base predicate and its object (`pores regulate apoptosis`). A
    // predicate with an object is a clause, not a compound window.
    if (!hasBaseObjectAhead(toks, to)) continue;
    const afterTok = toks[to + 1];
    // `... presentation activates T cells`: a capitalised letter or acronym
    // starts a compound name, so this is a predicate, not a plural head.
    if (
      afterTok !== undefined &&
      (afterTok.acronym || (afterTok.text.length === 1 && /^\p{Lu}$/u.test(afterTok.text)))
    ) {
      continue;
    }
    const from = runStart[to] as number;
    if (from === to) continue;
    // A full window that the disambiguation proof accepts (`Tight junctions`:
    // adjectival penultimate slot) is blankable as a whole and needs no
    // silencing; only the windows that fail the proof shadow their fragments.
    if (!requiresThirdPersonDisambiguation(node, toks, from, to)) continue;
    // `The repair enzymes methylate ...` is a determiner-led noun phrase; the
    // term inside it (`repair enzymes`) is proven nominal and stays blankable.
    const lead = from > 0 ? toks[from - 1] : undefined;
    if (
      lead !== undefined &&
      isWord(lead) &&
      isSupportingDeterminer(toks, from - 1) &&
      gapIsWhitespace(node, lead, toks[from] as TermToken)
    ) {
      continue;
    }
    out.push({ from, to, contentCount: to - from + 1 });
  }
  return out;
}

/**
 * True when a token is a clause predicate in this position: a proved finite
 * verb, a 3sg word in subject position with a nominal object, or a base-form
 * predicate after a plural subject. This is deliberately narrower than
 * `isClauseBoundaryAt`: verb forms used attributively (`unfolded protein`)
 * or as nouns (`membrane trafficking`) are not predicates here.
 */
export function isClausePredicateAt(
  toks: readonly TermToken[],
  index: number,
): boolean {
  const tok = toks[index];
  if (!isWord(tok)) return false;
  // A numeral, bare function word or adverb is never a clause predicate.
  // STOPWORDS also carries common academic verbs (`calculates`, `describes`,
  // `predicts`); those are predicates, so the boundary test must not use the
  // content-stopword set.
  if (isNumeral(tok) || isBareFunctionWord(tok) || isAdverbToken(tok)) return false;
  // A name-led weak plural before a base predicate with its own object is a
  // compound subject head, not the clause predicate.
  if (isWeakPluralCompoundSubjectHead(toks, index)) return false;
  if (isProvablyFiniteVerbAt(toks, index)) return true;
  if (isNodeInitialPredicateAt(toks, index)) return true;
  // The closed set of noun-shaped base predicates is the clause predicate at
  // the end of its clause (`Spindle fibers function.`), so a card or phrase
  // window that stops before it is a modifier half, not a subject.
  if (isNounShapedPredicateAt(toks, index)) return true;
  // `water cycle drives weather systems`: a 3sg word after a subject and
  // before a nominal object is the predicate even when the conservative
  // finite proof reads `drives weather` as a base predicate with an object.
  // A following third-person word (`proteins imports`) or modifier (`channels
  // open`) is not this shape.
  if (isThirdPersonLike(tok)) {
    const prev = toks[index - 1];
    const next = toks[index + 1];
    if (
      isWord(prev) &&
      isSubjectToken(prev) &&
      next !== undefined &&
      isPotentialNounHead(next) &&
      !isThirdPersonLike(next) &&
      !isVerbForm(next)
    ) {
      return true;
    }
  }
  // `Entropy increases when ...`: a 3sg-shaped word followed by a subordinator
  // and preceded by a subject closes the nominal run even when the finite
  // proof is conservative.
  if (
    toks[index + 1] !== undefined &&
    isSubordinator(toks[index + 1] as TermToken) &&
    isWord(toks[index - 1]) &&
    isSubjectToken(toks[index - 1])
  ) {
    return true;
  }
  if (
    hasPluralSubjectBefore(toks, index) &&
    !isStrongSingularNoun(tok) &&
    !isPluralLike(tok)
  ) {
    const next = toks[index + 1];
    // `channels open during`, `channels open together`, `Enzymes lower
    // activation energy`: a base-form predicate after a plural subject, with
    // an object, preposition, adverb or clause end following.
    if (next === undefined) return true;
    if (
      isPreposition(next) ||
      isAdverbToken(next) ||
      (isWord(next) && STOPWORDS.has(next.normalized))
    ) {
      return true;
    }
    // A base-form predicate with an object is still the clause predicate when
    // the object is an acronym or formula (`chains produce ATP`), not only an
    // ordinary noun head.
    if (isBaseVerbShape(tok) && hasBaseObjectAhead(toks, index)) return true;
    if (
      isPotentialNounHead(next) &&
      !next.acronym &&
      !isChemistryToken(next)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * A token that ends a nominal run because it is a predicate rather than part
 * of the noun phrase. This adds attributive/nominal verb forms to the
 * predicate test above; those are not predicates by themselves, but they do
 * terminate a candidate run. `Enzymes lower activation energy` splits before
 * `lower`; `sodium pump activity` does not split because `pump` is not a
 * predicate there.
 */
function isClauseBoundaryAt(
  toks: readonly TermToken[],
  index: number,
): boolean {
  if (isClausePredicateAt(toks, index)) return true;
  const tok = toks[index];
  return isWord(tok) && isVerbForm(tok);
}

/**
 * Maximal nominal runs: adjacent content words (with the two term connectors
 * `of` and `in`) that no predicate interrupts. A run is the unit of
 * completeness: if the whole run is not a proven term, no prefix, tail or
 * interior sub-span of it may be blanked. This is what keeps
 * `calcium calmodulin dependent kinase II`, `long term potentiation`,
 * `carrier proteins`, `motor proteins` and `potassium channels` from
 * leaking a truncated piece. Clause predicates and phrase boundaries split a
 * run, so an independent term after a verb (`activation energy` in `Enzymes
 * lower activation energy`) remains its own run.
 */
export function enumerateNominalRuns(
  node: ParsedTextNode,
  toks: readonly TermToken[],
): PhraseWindow[] {
  const out: PhraseWindow[] = [];
  let from = -1;
  let lastContent = -1;
  const flush = (): void => {
    if (from >= 0 && lastContent > from) {
      out.push({ from, to: lastContent, contentCount: lastContent - from + 1 });
    }
    from = -1;
    lastContent = -1;
  };
  for (let i = 0; i < toks.length; i += 1) {
    const tok = toks[i] as TermToken;
    if (isClauseBoundaryAt(toks, i)) {
      flush();
      continue;
    }
    const content =
      (isWord(tok) && eligibleWordTok(tok)) || isChemistryToken(tok);
    const connector =
      isWord(tok) && (tok.normalized === 'of' || tok.normalized === 'in');
    if (!content && !connector) {
      flush();
      continue;
    }
    if (from >= 0 && !gapIsWhitespace(node, toks[i - 1] as TermToken, tok)) {
      flush();
    }
    if (from < 0) from = i;
    if (content) lastContent = i;
  }
  flush();
  return out;
}

/**
 * Windows that the closed noun-phrase grammar accepts but that are still not
 * blankable because their final token could be a third-person predicate and
 * nothing proves it nominal (see `requiresThirdPersonDisambiguation`).
 *
 * This enumeration is deliberately separate from `enumeratePhrases`, which
 * only yields proven windows. A rejected window such as `concentration of
 * sodium ions` must shadow its own prefixes: `concentration of sodium` is a
 * truncation of it exactly as `boundary` would be of `boundary collides`, and
 * the same rule has to hold for every longer window, not only for pairs.
 */
export function enumerateAmbiguousTermWindows(
  node: ParsedTextNode,
  toks: readonly TermToken[],
  maxLen: number,
): PhraseWindow[] {
  const out: PhraseWindow[] = [];
  if (maxLen < 2) return out;
  for (let from = 0; from < toks.length; from += 1) {
    const first = toks[from] as TermToken;
    if (!isWord(first) || !eligibleWordTok(first)) continue;
    let content = 1;
    for (let to = from + 1; to < toks.length && to <= from + maxLen - 1; to += 1) {
      const prev = toks[to - 1] as TermToken;
      const tok = toks[to] as TermToken;
      if (!gapIsWhitespace(node, prev, tok)) break;
      if (!isWord(tok) && !isChemistryToken(tok)) break;
      if (isChemistryToken(tok) || eligibleWordTok(tok)) content += 1;
      if (
        content >= 2 &&
        // `requiresThirdPersonDisambiguation` is false for every window whose
        // last token is not third-person-like, so check that first: on a long
        // unpunctuated run it spares a full phrase proof per window.
        isThirdPersonLike(tok) &&
        isProvenNounPhrase(node.text, node, toks, from, to, false) &&
        requiresThirdPersonDisambiguation(node, toks, from, to)
      ) {
        // A complete name span is not an ambiguous truncation, even when its
        // head is plural and looks third-person (`Van der Waals interactions`).
        const span = nameSpanAt(toks, from);
        if (span !== null && span.head === to) continue;
        out.push({ from, to, contentCount: content });
      }
      if (isChemistryToken(tok)) break;
    }
  }
  return out;
}

/** Enumerate windows that could become terms. Proof is applied separately so
 * this module remains the single owner of eligibility. */
export function enumeratePhrases(
  node: ParsedTextNode,
  toks: TermToken[],
  maxLen: number,
): PhraseWindow[] {
  const out: PhraseWindow[] = [];
  if (maxLen < 2) return out;
  const seen = new Set<string>();
  const push = (from: number, to: number, contentCount: number): void => {
    const key = `${from}:${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ from, to, contentCount });
  };
  for (let i = 0; i < toks.length; i += 1) {
    const first = toks[i] as TermToken;
    // A name may begin with a lowercase particle (`de la Cruz model`). The
    // particle is too short for the ordinary content floor, but the name
    // verdict on the complete run is the proof.
    const particleLedName = isNameParticle(first) && isNameRunStart(toks, i);
    const nextNameAtom = toks[i + 1];
    const capitalizedOrdinalName =
      /^\p{Lu}/u.test(first.text) &&
      CAPITALIZED_ORDINAL_NAMES.has(first.normalized) &&
      isWord(nextNameAtom) &&
      isProperNameAtom(nextNameAtom) &&
      gapIsWhitespace(first.node, first, nextNameAtom);
    const ordinalModifierStart = ORDINAL_MODIFIERS.has(first.normalized);
    if (
      !isWord(first) ||
      (!eligibleWordTok(first) &&
        !isNameWord(first) &&
        !particleLedName &&
        !capitalizedOrdinalName &&
        !ordinalModifierStart)
    ) {
      continue;
    }
    if (DETERMINERS.has(first.normalized) || PREPOSITIONS.has(first.normalized)) continue;
    if (STOPWORDS.has(first.normalized) && !capitalizedOrdinalName && !ordinalModifierStart) continue;
    // A numeral introduces a quantity phrase (`three sodium ions`); the
    // compound itself starts at the following head. Starting a term on the
    // numeral is what produced the `three sodium` truncation. A capitalized
    // ordinal is a name atom (`Third Estate`), and a lowercase ordinal is a
    // modifier (`second derivative test`), not a quantity.
    if (isNumeral(first) && !capitalizedOrdinalName && !ordinalModifierStart) continue;
    if (!particleLedName && !capitalizedOrdinalName && !canStartAt(first.node, toks, i)) continue;
    let content = 1;
    for (let j = i + 1; j < toks.length && j <= i + maxLen - 1; j += 1) {
      const tok = toks[j] as TermToken;
      if (!gapIsWhitespace(node, toks[j - 1] as TermToken, tok)) break;
      if (!isWord(tok) && !isChemistryToken(tok)) break;
      if (isChemistryToken(tok) || eligibleWordTok(tok)) content += 1;
      if (
        content >= 2 &&
        !(ordinalModifierStart && !capitalizedOrdinalName && j === i + 1) &&
        isProvenNounPhrase(node.text, node, toks, i, j)
      ) {
        push(i, j, content);
      }
      // A formula ends the term. Continuing would admit `H3 protein` or a
      // chemistry token followed by an arbitrary predicate.
      if (isChemistryToken(tok)) break;
    }
  }
  // A compound pair can start after another noun or verb (`lactate
  // dehydrogenase`), where the ordinary `canStartAt` rule would suppress the
  // window. The pair proof is independent of that sentence role so the full
  // term exists to shadow both halves.
  for (let i = 0; i + 1 < toks.length; i += 1) {
    if (i + 1 > i + maxLen - 1) continue;
    if (!isProvenCompoundPair(node, toks, i, i + 1)) continue;
    const a = toks[i] as TermToken;
    const b = toks[i + 1] as TermToken;
    const content = (eligibleWordTok(a) ? 1 : 0) + (eligibleWordTok(b) ? 1 : 0);
    push(i, i + 1, content);
  }
  return out;
}

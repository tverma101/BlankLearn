import type { Candidate, CandidateKind, ClozeWarning, GenerationInput, ProtectedSpan, SourceRange } from './types.js';
import type { CandidateExtraction, ParsedDocument, ParsedTextNode } from './internal.js';
import { resolveDifficulty } from './difficulty.js';
import {
  hasDefinitionCue,
  isDefinitionCueBoundary,
  nonSubstantiveReason,
} from './substantive.js';
import { buildRangeIndex, rangeKeyOf, type RangeIndex } from './ranges.js';
import { MAX_CANDIDATES, MAX_SOURCE_BYTES } from './constants.js';
import { COMMON_CLAUSE_VERBS, isSentenceEndDot } from './illustrative.js';
import {
  STOPWORDS,
  TERM_SHADOW_MAX_WORDS,
  isCapitalizedTerm,
  eligibleWordTok,
  gapIsWhitespace,
  isProvenNounWord,
  isProvenNounPhrase,
  isProvenNameSubject,
  enumerateNameRuns,
  enumerateAmbiguousTermWindows,
  enumerateNominalAmbiguityRuns,
  enumeratePhrases,
  enumerateNominalRuns,
  hasBarePredicateWithObject,
  isAdverbToken,
  isBareFunctionWord,
  isModifierToken,
  isSupportingDeterminer,
  isThirdPersonLike,
  requiresThirdPersonDisambiguation,
  type TermToken,
  type TermTokenClass,
} from './term-proof.js';

/**
 * Candidate extraction over a parsed document.
 *
 * Every candidate lies wholly inside a single prose text node (atomic math
 * candidates are the sole exception: they coincide with a math protected
 * span and are only eligible when difficulty/options enable math) and never
 * partially overlaps a protected span. Scoring is a transparent additive
 * heuristic: base score per kind plus context bonuses (strong / emphasis /
 * heading / link / table), term bonuses (acronym, capitalised mid-sentence
 * term, repeated term, definition context, long content word). Selection
 * (see select.ts) applies the resolved minimum score.
 */

// Compatibility re-export: upstream study/card extraction imports STOPWORDS
// from this module, while the parsed term grammar owns the canonical set.
export { STOPWORDS };

const UNITS = new Set(
  (
    'm cm mm km nm µm μm kg g mg µg μg lb lbs oz s ms sec secs second seconds min mins minute minutes h hr hrs hour hours ' +
    'day days week weeks month months year years yr yrs l ml liter liters litre litres mol mols pa n j w hz khz mhz k cal kcal ev atm psi mph kph ' +
    'ft foot feet in inch inches yd yard yards mi mile miles percent degree degrees mv cm² cm³ m² m³ mm² km² ' +
    // Spelled-out unit names ("5 kilograms", "5 meters") and concentration
    // adjectives ("5 to 10 millimolar") are quantities too; admitting a
    // spelled form only affects the word right after a number.
    'kilogram kilograms gram grams milligram milligrams microgram micrograms nanogram nanograms ' +
    'meter meters metre metres centimeter centimeters centimetre centimetres millimeter millimeters millimetre millimetres ' +
    'kilometer kilometers kilometre kilometres nanometer nanometers micrometer micrometers inch ' +
    'milliliter milliliters millilitre millilitres microliter microliters newton newtons pascal pascals hertz volts watts amperes ohms ' +
    'calorie calories kilocalorie kilocalories millimolar micromolar nanomolar molar millimoles micromoles'
  ).split(/\s+/),
);

// Base symbols for quantity units. The prefix loop below handles SI forms
// such as `mV`, `kHz`, `µg`, and `kg` without listing every combination.
const UNIT_BASES = new Set([
  ...UNITS,
  'v', 'f', 'c', 'a', 'ohm', 'ω', 'sv', 's', 'w', 'j', 'hz', 'pa', 'n', 't',
  'da', 'ev', 'l', 'm', 'g', 'k', 'mol', 'cd', 'lm', 'lx', 'bq', 'gy', 'kat',
  'bar', 'atm', 'psi', 'torr', 'rpm', 'ppm', 'ppb', 'deg', 'wb', 'wh', 'ah',
]);
const SI_PREFIXES = [
  'da', 'Y', 'Z', 'E', 'P', 'T', 'G', 'M', 'k', 'h', 'd', 'c', 'm',
  'µ', 'μ', 'n', 'p', 'f', 'a', 'z', 'y',
];

const ELEMENTS = new Set(
  (
    'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'
  ).split(/\s+/),
);

// Single-element formulas that are plausible with a stoichiometric digit (O2, H2, N2, ...).
const SINGLE_SEGMENT_OK = new Set(['H', 'C', 'N', 'O', 'F', 'P', 'S', 'Cl', 'Br', 'I']);

// Groups: 1 = parenthesised chemistry (Ca(OH)2), 2 = number, 3 = word-ish token.
// Fractions come before plain decimals so `3/4` is one number token, not `3`
// followed by `4`.
const TOKEN_RE =
  /((?:[A-Z][a-z]?\d*)+\((?:[A-Z][a-z]?\d*)+\)\d*)|(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+\/\d+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+)|([\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’ʼ-][\p{L}\p{M}\p{N}]+)*(?:[+＋⁺]|[−⁻][\u00B9\u00B2\u00B3\u2070-\u2079]*\d*)?)/gu;

/** Charge-bearing tokens are atomic: `NAD+`, `K+`, `Ca2+`, `O2−`. A blank
 * must never stop before the charge and leave `+` visible in the answer. */
const CHARGE_SUFFIX_RE = /[+＋⁺−⁻]$/u;
/** Bare modifiers that read as a comparison, not the fact being tested. They
 * are not in the noun-proof adverb list because `-er` is also a noun suffix
 * (`buffer`, `receptor`), so only the closed bare-adverb shapes are rejected. */
const BARE_MODIFIER_WORDS = new Set([
  'faster', 'slower', 'quicker', 'sooner', 'better', 'worse', 'higher', 'lower',
  'greater', 'lesser', 'larger', 'smaller', 'earlier', 'later', 'stronger',
  'weaker', 'closer', 'farther', 'further',
]);
/** Personal titles (`Prof. Lee`, `Dr. Smith`): the title alone is never the
 * fact being tested, even though the proof accepts it as a noun. Titles that
 * are also study terms (Br, Fr, gen, rep, doctor) are left out. */
const TITLE_WORDS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sir', 'madam', 'atty', 'capt', 'sgt', 'supt',
]);
/** All-caps gene/protein symbols such as `GLUT4` are names, not arbitrary
 * alphanumeric debris. `Word2` deliberately remains mixed/ineligible. */
const GENE_SYMBOL_RE = /^\p{Lu}{2,}\d+[A-Za-z]*$/u;
/** A spaceless run in a CJK script longer than this is a clause, not a term. */
const OVERLONG_SPACELESS_CJK_RE =
  /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}]+$/u;
const MAX_SPACELESS_CJK_CHARS = 12;
/** Scripts written without spaces between words. Splitting them needs ICU
 * segmentation, which is locale-dependent and would break determinism, so
 * their runs stay ineligible; D7 explains that instead of staying silent. */
const SPACELESS_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const LETTER_RE = /\p{L}/u;
const SPACELESS_WARNING_MESSAGE =
  "Blanks need spaces between words, so Chinese, Japanese and Thai text can't be blanked automatically yet.";
/** A capitalised single word (initial upper, rest lower): the shape of a
 * determiner-less sentence subject (`Chloroplast converts ...`). */
const CAPITALISED_WORD_RE = /^\p{Lu}\p{Ll}+$/u;

/** True when the source span holds a real sentence terminator. A dot that ends
 * an abbreviation (`e.g.`, `Dr.`) is not one unless it closes the span, so
 * `... sunlight e.g. energy in plants` stays a fragment while
 * `... sunlight into vitamin C.` is a sentence. */
function hasSentenceTerminator(source: string, from: number, to: number): boolean {
  for (let i = from; i < to; i += 1) {
    const ch = source[i] as string;
    if (ch === '!' || ch === '?') return true;
    if (ch === '.' && (isSentenceEndDot(source, i) || /^["'”’)\]\s]*$/u.test(source.slice(i + 1, to)))) return true;
  }
  return false;
}

/** True when the text before `index` ends in an abbreviation dot (`e.g. |energy`). */
function followsAbbreviationDot(source: string, index: number): boolean {
  let previous = index - 1;
  while (previous >= 0 && /["'”’)\]\s]/u.test(source[previous] as string)) previous -= 1;
  return source[previous] === '.' && !isSentenceEndDot(source, previous);
}

type TokClass = TermTokenClass;
type Tok = TermToken;

type PendingCandidate = Omit<Candidate, 'candidateId' | 'occurrence'>;

function countMatches(text: string, re: RegExp): number {
  return (text.match(re) ?? []).length;
}

type ElementSeg = { symbol: string; digits: string };

function parseSegments(token: string): ElementSeg[] | null {
  const segs: ElementSeg[] = [];
  const re = /([A-Z][a-z]?)(\d*)/gy;
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(token)) !== null) {
    if (m.index !== pos) return null;
    segs.push({ symbol: m[1] as string, digits: m[2] as string });
    pos = re.lastIndex;
    if (pos >= token.length) break;
  }
  return pos === token.length && segs.length > 0 ? segs : null;
}

function allElements(segs: ElementSeg[] | null): boolean {
  return segs !== null && segs.every((s) => ELEMENTS.has(s.symbol));
}

/**
 * Conservative chemistry check: the token must segment entirely into real
 * element symbols and either carry a stoichiometric digit (H2O, CO2,
 * Fe2(SO4)3) or be a multi-element symbol with a two-letter element (NaCl,
 * HCl). Plain capitalised words and acronyms do not qualify.
 */
function validateChemistry(token: string): boolean {
  const parenAt = token.indexOf('(');
  if (parenAt >= 0) {
    const m = /^((?:[A-Z][a-z]?\d*)+)\(((?:[A-Z][a-z]?\d*)+)\)(\d*)$/.exec(token);
    if (!m) return false;
    return allElements(parseSegments(m[1] as string)) && allElements(parseSegments(m[2] as string));
  }
  const segs = parseSegments(token);
  if (!allElements(segs) || segs === null) return false;
  const hasDigit = /\d/.test(token);
  if (segs.length >= 2) return hasDigit || segs.some((s) => s.symbol.length === 2);
  return hasDigit && SINGLE_SEGMENT_OK.has((segs[0] as ElementSeg).symbol);
}

// Parsed text nodes are immutable for the life of one generation. Candidate
// extraction, card records, fact seeds and object seeds all tokenize the same
// node; caching by node identity removes that repeated scan on 100 KiB input
// without making token arrays globally reachable across requests.
const TOKEN_CACHE = new WeakMap<ParsedTextNode, Tok[]>();

/**
 * Verbs a determiner-less subject may be followed by (D6): the shared common
 * clause verbs plus everyday science predicates. Used only by the bare-subject
 * rule, so the phrase proof and card definitions keep their closed set.
 */
const BARE_SUBJECT_VERBS = new Set([
  'activate', 'catalyse', 'catalyze', 'control', 'cushion', 'decompose', 'destroy', 'detect', 'digest', 'encode',
  'filter', 'infect', 'inhibit', 'link', 'protect', 'prevent', 'pump', 'regulate', 'remove', 'secrete', 'sense',
  'signal', 'stimulate', 'support', 'synthesise', 'synthesize', 'transmit', 'trap'
]);

const PROSE_BLOCK_TYPES = new Set(['paragraph', 'list-item', 'blockquote', 'table-cell']);

/** Prose blocks written mostly (by letters) in a script without spaces between words (D7). */
function mostlySpacelessProseBlocks(parsed: ParsedDocument): ParsedDocument['blocks'] {
  if (!parsed.textNodes.some((node) => SPACELESS_SCRIPT_RE.test(node.text))) return [];
  const counts = new Map<string, { letters: number; spaceless: number }>();
  for (const node of parsed.textNodes) {
    const count = counts.get(node.blockId) ?? { letters: 0, spaceless: 0 };
    for (const ch of node.text) {
      if (!LETTER_RE.test(ch)) continue;
      count.letters += 1;
      if (SPACELESS_SCRIPT_RE.test(ch)) count.spaceless += 1;
    }
    counts.set(node.blockId, count);
  }
  return parsed.blocks.filter((block) => {
    if (!PROSE_BLOCK_TYPES.has(block.type)) return false;
    const count = counts.get(block.blockId);
    return count !== undefined && count.letters >= 4 && count.spaceless * 2 > count.letters;
  });
}

function spacelessWarning(block: ParsedDocument['blocks'][number]): ClozeWarning {
  return { code: 'SPACELESS_SCRIPT', message: SPACELESS_WARNING_MESSAGE, range: { start: block.range.start, end: block.range.end } };
}

/**
 * The SPACELESS_SCRIPT warning for a source that ended with no blank at all,
 * when its prose is mostly in a spaceless script: a short clause-like run can
 * pass extraction and still never become a blank, which would otherwise leave
 * the learner with a bare NO_USABLE_BLANKS.
 */
export function spacelessScriptWarning(parsed: ParsedDocument): ClozeWarning | null {
  const block = mostlySpacelessProseBlocks(parsed)[0];
  return block === undefined ? null : spacelessWarning(block);
}

function isBareSubjectVerb(tok: Tok): boolean {
  const word = tok.normalized;
  const stem = /s$/u.test(word) && !/ss$/u.test(word) ? word.slice(0, -1) : word;
  return COMMON_CLAUSE_VERBS.has(word) || COMMON_CLAUSE_VERBS.has(stem) || BARE_SUBJECT_VERBS.has(word) || BARE_SUBJECT_VERBS.has(stem);
}

export function tokenizeNode(node: ParsedTextNode): Tok[] {
  const cached = TOKEN_CACHE.get(node);
  if (cached !== undefined) return cached;
  const toks: Tok[] = [];
  const raw = node.text;
  for (const m of raw.matchAll(TOKEN_RE)) {
    const text = m[0];
    if (!text) continue;
    const localStart = m.index ?? 0;
    const letters = countMatches(text, /\p{L}/gu);
    const digits = countMatches(text, /\p{Nd}/gu);
    const charged = CHARGE_SUFFIX_RE.test(text);
    const uncharged = charged ? text.slice(0, -1) : text;
    let cls: TokClass;
    if (m[1] !== undefined) {
      cls = validateChemistry(text) ? 'chemistry' : 'mixed';
    } else if (m[2] !== undefined) {
      cls = 'number';
    } else if (digits === 0) {
      cls = charged ? 'chemistry' : 'word';
    } else {
      cls = validateChemistry(uncharged) ? 'chemistry' : charged ? 'chemistry' : 'mixed';
    }
    if (cls === 'mixed' && GENE_SYMBOL_RE.test(uncharged)) cls = 'word';
    // Look backward only over the gap and the optional closing quote/bracket
    // run. Slicing and regex-replacing the whole prefix per token is quadratic
    // on a single huge paragraph.
    let sentenceStart = true;
    let previous = localStart - 1;
    while (previous >= 0 && /\s/u.test(raw[previous] as string)) previous -= 1;
    if (previous >= 0) {
      if (/["'”’)\]]/u.test(raw[previous] as string)) {
        while (previous >= 0 && /["'”’)\]]/u.test(raw[previous] as string)) previous -= 1;
        sentenceStart = false;
        if (previous >= 0) {
          sentenceStart = '.!?;:'.includes(raw[previous] as string);
        }
      } else {
        sentenceStart = '.!?;:'.includes(raw[previous] as string);
      }
    }
    const bare = uncharged.replace(/['’ʼ-]/gu, '');
    const acronym =
      cls === 'word' &&
      letters >= 2 &&
      (/^\p{Lu}+$/u.test(bare) || GENE_SYMBOL_RE.test(uncharged));
    toks.push({
      text,
      start: node.range.start + localStart,
      end: node.range.start + localStart + text.length,
      node,
      idx: toks.length,
      cls,
      normalized: text.toLowerCase(),
      letters,
      digits,
      sentenceStart,
      acronym,
    });
  }
  TOKEN_CACHE.set(node, toks);
  return toks;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const SUPERSCRIPT_EXPONENT_RE = /[\u00B9\u00B2\u00B3\u2070-\u2079\u207A\u207B]+$/u;
const FOLD_RE = /^[\p{Zs}\t]*[-‑]fold(?![\p{L}\p{N}])/u;
const UNIT_ATTACH_RE =
  /^[\p{Zs}\t]*(°[\p{Zs}\t]*)?(%|‰|[A-Za-zµμΩ][A-Za-zµμΩ0-9²³¹⁻⁺^/·⋅*]*)/u;
const PLAIN_BETWEEN_RE = /^[\p{Zs}\t]*$/u;
/** Words that open a prepositional phrase ("in the morning", "in my bag"),
 * used to tell the inch unit "5 in" from the preposition "in". */
const PREPOSITION_OBJECT_STARTERS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'my', 'your', 'his',
  'her', 'its', 'our', 'their', 'each', 'every', 'any', 'some', 'no',
  'it', 'them', 'us', 'him', 'me', 'you', 'he', 'she', 'we', 'they',
]);
const RANGE_BETWEEN_RE = new RegExp(
  '^[\\p{Zs}\\t]*(?:([–—-])[\\p{Zs}\\t]*(?:([-−])[\\p{Zs}\\t]*)?|to[\\p{Zs}\\t]*(?:([-−])[\\p{Zs}\\t]*)?)$',
  'iu',
);

type Quantity = {
  start: number;
  end: number;
  numberIndices: number[];
  reasons: string[];
};

function stripUnitExponent(part: string): string {
  return part.replace(SUPERSCRIPT_EXPONENT_RE, '').replace(/\^[+-]?\d+$/u, '');
}

function isSimpleUnit(raw: string): boolean {
  const text = raw.trim();
  if (text === '' || text === '°') return false;
  if (text === '%' || text === '‰') return true;
  const base = text.startsWith('°') ? text.slice(1) : text;
  if (UNIT_BASES.has(base) || UNIT_BASES.has(base.toLowerCase())) return true;
  for (const prefix of SI_PREFIXES) {
    if (base.length <= prefix.length || !base.startsWith(prefix)) continue;
    const rest = base.slice(prefix.length);
    if (UNIT_BASES.has(rest) || UNIT_BASES.has(rest.toLowerCase())) return true;
  }
  return false;
}

/** A unit expression is a base symbol with an optional exponent, or a
 * compound such as `m/s²` or `kg·m/s²`. Arbitrary nouns (`2 apples`) fail. */
function isUnitExpression(raw: string): boolean {
  const text = raw.trim();
  if (text === '%' || text === '‰') return true;
  const parts = text.split(/[/·⋅*]/u);
  if (parts.length === 0 || parts.some((part) => part === '')) return false;
  return parts.every((part) => {
    const base = stripUnitExponent(part);
    return base !== '' && isSimpleUnit(base);
  });
}

function signedNumberStart(source: string, tok: Tok): number {
  const sign = source[tok.start - 1];
  const beforeSign = source[tok.start - 2];
  const signed =
    (sign === '-' || sign === '−') &&
    (beforeSign === undefined || /[\s([{:;,]/u.test(beforeSign));
  return signed ? tok.start - 1 : tok.start;
}

const TEMPERATURE_SCALE_RE = /^\s*(?:Celsius|Fahrenheit|Kelvin|Centigrade|Réaumur)(?![\p{L}\p{N}])/iu;

/** "100 degrees" leaves its scale visible ("…⟦⟧ Celsius…"); a named
 * temperature scale right after "degrees" belongs to the quantity. */
function extendDegreesScale(source: string, node: ParsedTextNode, unitEndAbs: number, unitWord: string): number {
  if (unitWord !== 'degree' && unitWord !== 'degrees') return unitEndAbs;
  const rest = source.slice(unitEndAbs, Math.min(node.range.end, unitEndAbs + 24));
  const scale = TEMPERATURE_SCALE_RE.exec(rest);
  return scale ? unitEndAbs + scale[0].length : unitEndAbs;
}

/** Optional unit after a number, including attached symbols, percentages,
 * degree units, `-fold`, compound SI units, and NBSP-separated units. */
function quantityUnitEnd(
  source: string,
  node: ParsedTextNode,
  endAbs: number,
  toks: readonly Tok[],
  ti: number,
): number | null {
  const rest = source.slice(endAbs, Math.min(node.range.end, endAbs + 80));
  const fold = FOLD_RE.exec(rest);
  if (fold) return endAbs + fold[0].length;

  const match = UNIT_ATTACH_RE.exec(rest);
  if (match) {
    const unitText = match[2] ?? '';
    if (isUnitExpression(unitText)) {
      const unitEndAbs = endAbs + match[0].length;
      const unitWord = unitText.toLowerCase();
      // A spaced function word is prose, not a unit: "7.4 in the sample"
      // ("in" for inches is only kept before an adjective, as in "5 in
      // long"), "10 at the door", "5 a day". Attached forms ("5in") keep
      // their unit reading.
      if (/^\s/.test(match[0]) && STOPWORDS.has(unitWord)) {
        const following = toks.find((token) => token.start >= unitEndAbs);
        const determiner =
          following?.cls === 'word' &&
          !following.sentenceStart &&
          PREPOSITION_OBJECT_STARTERS.has(following.normalized);
        if (unitWord !== 'in' || determiner) {
          // Fall through: the generic token path below cannot accept the
          // function word itself, so the number stays a bare number.
        } else {
          return extendDegreesScale(source, node, unitEndAbs, unitWord);
        }
      } else {
        return extendDegreesScale(source, node, unitEndAbs, unitWord);
      }
    }
  }

  const next = toks[ti + 1];
  if (next === undefined) return null;
  const between = source.slice(endAbs, next.start);
  if (!PLAIN_BETWEEN_RE.test(between)) return null;
  if (next.acronym) {
    // A counted molecule ("2 ATP in the cell") ends the quantity, but an
    // acronym naming the thing counted ("5 NASA engineers", "Chapter 3 MIT
    // lectures") is followed by its noun and is not part of the quantity.
    const after = toks[ti + 2];
    const boundary =
      after !== undefined &&
      (after.sentenceStart || /[.!?\n]/.test(source.slice(next.end, after.start)));
    if (after && after.cls === 'word' && !boundary && !STOPWORDS.has(after.normalized)) return null;
    return next.end;
  }
  return null;
}

/** Parse one atomic quantity at a numeric token: a number, an optional
 * numeric range, and an optional attached unit. Returns null for a bare
 * number so ordinary numeric candidates keep their existing behavior. */
function quantityAt(
  source: string,
  node: ParsedTextNode,
  toks: readonly Tok[],
  index: number,
): Quantity | null {
  const first = toks[index];
  if (first === undefined || first.cls !== 'number') return null;
  const firstStart = signedNumberStart(source, first);

  let secondIndex = -1;
  const direct = toks[index + 1];
  if (direct?.cls === 'number') {
    if (RANGE_BETWEEN_RE.test(source.slice(first.end, direct.start))) {
      secondIndex = index + 1;
    }
  } else if (direct?.cls === 'word' && direct.normalized === 'to') {
    const after = toks[index + 2];
    if (after?.cls === 'number' && RANGE_BETWEEN_RE.test(source.slice(first.end, after.start))) {
      secondIndex = index + 2;
    }
  }

  if (secondIndex >= 0) {
    const second = toks[secondIndex] as Tok;
    const unitEnd = quantityUnitEnd(source, node, second.end, toks, secondIndex);
    return {
      start: firstStart,
      end: unitEnd ?? second.end,
      numberIndices: [index, secondIndex],
      reasons: ['numeric-range'],
    };
  }

  const unitEnd = quantityUnitEnd(source, node, first.end, toks, index);
  if (unitEnd === null) return null;
  return {
    start: firstStart,
    end: unitEnd,
    numberIndices: [index],
    reasons: ['number-with-unit'],
  };
}

/** Quantity spans inside one text node, as offsets into `node.text`. The
 * narrative filter uses these to keep measured-result sentences ("yield was
 * 25%") out of the anecdote class: a sentence carrying a quantity is a
 * fact, whatever tense reports it. */
export function quantityLocalRanges(node: ParsedTextNode): Array<{ start: number; end: number }> {
  const toks = tokenizeNode(node);
  if (!toks.some((tok) => tok.cls === 'number')) return [];
  const base = node.range.start;
  const localNode: ParsedTextNode = { ...node, range: { start: 0, end: node.text.length } };
  const localToks = toks.map((tok) => ({ ...tok, start: tok.start - base, end: tok.end - base, node: localNode }));
  const ranges: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < localToks.length; i += 1) {
    const quantity = quantityAt(node.text, localNode, localToks, i);
    if (quantity) ranges.push({ start: quantity.start, end: quantity.end });
  }
  return ranges;
}

function contextBonus(node: ParsedTextNode, blockById: Map<string, ParsedDocument['blocks'][number]>): { bonus: number; reasons: string[] } {
  let bonus = 0;
  const reasons: string[] = [];
  const ctx = node.context;
  if (ctx.inStrong) {
    bonus += 3;
    reasons.push('strong-context');
  }
  if (ctx.inEmphasis) {
    bonus += 2;
    reasons.push('emphasis-context');
  }
  let headingDepth = ctx.headingDepth;
  if (headingDepth === undefined) {
    const block = blockById.get(node.blockId);
    if (block?.type === 'heading') headingDepth = block.depth ?? 1;
  }
  if (headingDepth !== undefined) {
    bonus += headingDepth <= 1 ? 4 : headingDepth === 2 ? 3 : headingDepth === 3 ? 2 : 1;
    reasons.push('heading-context');
  }
  if (ctx.inLink) {
    bonus += 1;
    reasons.push('link-context');
  }
  if (ctx.inTableCell) {
    bonus += 1;
    reasons.push('table-context');
  }
  return { bonus, reasons };
}

function definitionBonus(node: ParsedTextNode, startLocal: number, endLocal: number): { bonus: number; reasons: string[] } {
  const before = node.text.slice(Math.max(0, startLocal - 56), startLocal);
  const after = node.text.slice(endLocal, endLocal + 40);
  if (/(?:^|\s)(?:is\s+)?(?:defined as|known as|called|refers to|stands for)\s+(?:the\s+|a\s+|an\s+)?$/i.test(before)) {
    return { bonus: 4, reasons: ['definition-context'] };
  }
  if (/^\s+(?:is|are)\s+(?:called|known as|defined as)\b/i.test(after)) {
    return { bonus: 4, reasons: ['definition-context'] };
  }
  if (/^\s+(?:is|are)\s+(?:a|an|the)\s+/i.test(after)) {
    return { bonus: 3, reasons: ['definition-context'] };
  }
  if (/:\s*$/.test(before)) return { bonus: 2, reasons: ['colon-context'] };
  return { bonus: 0, reasons: [] };
}

function repeatedBonus(freq: number): number {
  return freq >= 2 ? Math.min(4, freq - 1) : 0;
}

function mathInner(raw: string): string {
  if (raw.startsWith('$$') && raw.endsWith('$$') && raw.length >= 4) return raw.slice(2, -2);
  if (raw.startsWith('\\(') && raw.endsWith('\\)') && raw.length >= 4) return raw.slice(2, -2);
  if (raw.startsWith('\\[') && raw.endsWith('\\]') && raw.length >= 4) return raw.slice(2, -2);
  if (raw.startsWith('$') && raw.endsWith('$') && raw.length >= 2) return raw.slice(1, -1);
  return raw;
}

function hasProperMathClosing(raw: string): boolean {
  if (raw.startsWith('$$')) return raw.endsWith('$$') && raw.length >= 4;
  if (raw.startsWith('\\(')) return raw.endsWith('\\)');
  if (raw.startsWith('\\[')) return raw.endsWith('\\]');
  if (raw.startsWith('$')) return raw.endsWith('$') && raw.length >= 2;
  return false;
}

function isSimpleMath(inner: string): boolean {
  const t = inner.trim();
  if (t.length < 1 || t.length > 48) return false;
  if (/[\r\n\\]/.test(t)) return false;
  return /^[\p{L}\p{N}\s+\-*/=^()[\]{}<>.,:;!?%|_]+$/u.test(t);
}

// Generic structural labels (section titles, document titles, problem-set
// headings) carry no recall value. Their *content* stays fully blankable;
// only the heading text itself is protected from automatic blanks.
const STRUCTURAL_HEADING_RE = new RegExp(
  '^(?:(?:chapter|unit|section|part|module)\\s+[0-9ivx]+[.:)]?\\s*)?' +
    '(?:(?:key|core|main|important|essential)\\s+)?' +
    '(?:terms?|concepts?|definitions?|vocabulary|notes?|study\\s+guide|summary|overview|' +
    'introduction|review|contents?|topics?|outline|objectives?|learning\\s+objectives?|' +
    'references?|bibliography|further\\s+reading|exercises?|practice(?:\\s+(?:problems?|questions?))?|' +
    'problems?|questions?|formulas?|equations?|glossary|appendix|problem\\s+set|' +
    'processes?|stages?|steps?|laws?|principles?|rules?|mechanisms?|types?|functions?|' +
    'features?|properties?|structures?|examples?|cases?|applications?|uses?|' +
    'advantages?|disadvantages?|limitations?|assumptions?|derivations?|proofs?|theorems?)$|' +
    '.*\\b(?:study\\s+guide|lecture\\s+notes|class\\s+notes|review\\s+sheet|notes)\\s*$',
  'i',
);

// Generic nouns that are not worth blanking on their own ("First law",
// "Key processes"). Multi-word terms such as "first law of thermodynamics"
// remain eligible.
const GENERIC_HEADING_WORDS = new Set(
  (
    'law laws process processes stage stages step steps type types function functions ' +
    'feature features property properties structure structures example examples case cases ' +
    'application applications use uses advantage advantages disadvantage disadvantages ' +
    'limitation limitations assumption assumptions derivation derivations proof proofs ' +
    'theorem theorems principle principles rule rules mechanism mechanisms formula formulas ' +
    'equation equations question questions problem problems answer answers summary overview ' +
    'introduction review notes concept concepts term terms definition definitions vocabulary ' +
    'outline topic topics objective objectives'
  ).split(' '),
);

const KIND_ORDER: Record<CandidateKind, number> = {
  math: 0,
  unit: 1,
  chemistry: 2,
  phrase: 3,
  word: 4,
  number: 5,
  explicit: 6,
};

export function extractCandidates(parsed: ParsedDocument, input: GenerationInput): CandidateExtraction {
  const resolved = resolveDifficulty(input.difficulty ?? 50, input.options ?? {});
  const phraseMax = resolved.phraseMaxWords;
  const source = parsed.sourceMarkdown;
  const protectedSpans = parsed.protectedSpans;
  const protectedIndex = buildRangeIndex(protectedSpans.map((span) => span.range));
  const nonMathProtectedIndex: RangeIndex = buildRangeIndex(
    protectedSpans
      .filter((span) => span.kind !== 'inline-math' && span.kind !== 'display-math')
      .map((span) => span.range),
  );
  const illustrativeIndex = buildRangeIndex(
    (parsed.illustrativeSpans ?? []).map((span) => span.range),
  );
  // Literal ⟦BL000001⟧ text in the learner's notes is not one of our
  // placeholders: never blank it automatically, or the replacement nests
  // markers inside it (#372). An explicit include can still select it, and
  // the exporter then handles the literal safely.
  const reservedPlaceholderIndex = buildRangeIndex(
    [...source.matchAll(/⟦BL\d{6}⟧/g)].map((match) => ({ start: match.index, end: match.index + match[0].length })),
  );
  const blockById = new Map(parsed.blocks.map((block) => [block.blockId, block]));
  const tableHeaderBlockIds = new Set(
    parsed.blocks
      .filter((block) => block.type === 'table-cell' && block.isTableHeader)
      .map((block) => block.blockId),
  );
  const headingTextByBlock = new Map<string, string>();
  for (const node of parsed.textNodes) {
    if (blockById.get(node.blockId)?.type !== 'heading') continue;
    const previous = headingTextByBlock.get(node.blockId) ?? '';
    headingTextByBlock.set(node.blockId, `${previous} ${node.text}`);
  }
  const structuralHeadingBlocks = new Set<string>();
  for (const [blockId, text] of headingTextByBlock) {
    if (STRUCTURAL_HEADING_RE.test(text.trim())) structuralHeadingBlocks.add(blockId);
  }
  const warnings: CandidateExtraction['warnings'] = [];
  // Public generation/analyze paths reject oversized sources before parsing.
  // A direct internal extraction on a larger parsed document gets the same
  // fail-closed treatment instead of spending seconds proving terms that can
  // never be returned through the API.
  if (source.length > MAX_SOURCE_BYTES) {
    warnings.push({
      code: 'INPUT_LIMIT_REACHED',
      message: `Candidate extraction skipped for a source above ${Math.floor(MAX_SOURCE_BYTES / 1024)} KiB.`,
    });
    return { candidates: [], warnings };
  }
  let candidateLimitReached = false;

  // Tokenize every prose node once; frequency maps span the whole document.
  const nodeToks = new Map<ParsedTextNode, Tok[]>();
  const wordFreq = new Map<string, number>();
  for (const node of parsed.textNodes) {
    const toks = tokenizeNode(node);
    nodeToks.set(node, toks);
    for (const tok of toks) {
      if (tok.cls === 'word') wordFreq.set(tok.normalized, (wordFreq.get(tok.normalized) ?? 0) + 1);
    }
  }
  const phraseFreq = new Map<string, number>();
  if (phraseMax >= 2) {
    for (const node of parsed.textNodes) {
      const toks = nodeToks.get(node) ?? [];
      for (const w of enumeratePhrases(node, toks, phraseMax)) {
        const key = toks
          .slice(w.from, w.to + 1)
          .map((t) => t.normalized)
          .join(' ');
        phraseFreq.set(key, (phraseFreq.get(key) ?? 0) + 1);
      }
    }
  }

  // Every proper subspan of a proven term is shadowed, independently of the
  // current difficulty cap. This is what keeps a lowered difficulty, an
  // excluded phrase, or a backfill pass from exposing any fragment of a term,
  // whether it is the head, tail, interior, or an atomic head such as H3.
  const shadowedTokenRanges = new Set<string>();
  const shadowedPhraseRanges = new Set<string>();
  // Materializing every sub-span of a long run is quadratic in the run
  // length: one long unpunctuated line is a single run of ~20k tokens.
  // Short runs keep the exact set entries; a long run is recorded as one
  // interval meaning "every token-aligned sub-range inside it", which is
  // exactly the set of ranges the materialized loop would add. The only
  // membership queries are token-aligned candidate ranges, so interval
  // containment answers identically.
  const shadowedPhraseIntervals: { start: number; end: number }[] = [];
  const addShadowedSubSpans = (toks: Tok[], from: number, to: number): void => {
    if (to - from + 1 <= 64) {
      for (let start = from; start <= to; start += 1) {
        for (let end = start; end <= to; end += 1) {
          const first = toks[start] as Tok;
          const last = toks[end] as Tok;
          shadowedPhraseRanges.add(rangeKeyOf({ start: first.start, end: last.end }));
        }
      }
      return;
    }
    shadowedPhraseIntervals.push({
      start: (toks[from] as Tok).start,
      end: (toks[to] as Tok).end,
    });
  };
  const isShadowedPhraseRange = (start: number, end: number): boolean =>
    shadowedPhraseRanges.has(rangeKeyOf({ start, end })) ||
    shadowedPhraseIntervals.some((interval) => interval.start <= start && end <= interval.end);
  const shadowPhraseMax = Math.max(TERM_SHADOW_MAX_WORDS, phraseMax);
  for (const node of parsed.textNodes) {
    const toks = nodeToks.get(node) ?? [];
    // The name owner is consulted once per node. The same runs decide which
    // spans are shadowed and whether a nominal run starts with a complete
    // name subject; repeated `enumerateNameRuns` calls could disagree if the
    // helper changes, and would repeat the phrase proof for every run.
    const nameRuns = enumerateNameRuns(toks);
    const nameRunByStart = new Map(nameRuns.map((run) => [run.start, run]));
    const provenNameRunStarts = new Set(
      nameRuns
        .filter((run) => isProvenNounPhrase(source, node, toks, run.start, run.head))
        .map((run) => run.start),
    );
    const hasCompleteNamePrefix = (from: number, to: number): boolean => {
      const prefix = nameRunByStart.get(from);
      return (
        prefix !== undefined &&
        prefix.head === to - 1 &&
        provenNameRunStarts.has(prefix.start)
      );
    };
    const isProvenNameRunSpan = (from: number, to: number): boolean => {
      const run = nameRunByStart.get(from);
      if (
        run === undefined ||
        run.head !== to ||
        !provenNameRunStarts.has(run.start)
      ) {
        return false;
      }
      // A multiword name (`Van der Waals interactions`) is a complete span
      // even when its plural head has no predicate. A two-token name such as
      // `Gap junctions` is only exempt when the name owner proved a predicate;
      // otherwise it is an ordinary plural subject, so the ambiguity shadow
      // must still run and keep the object blankable.
      return run.head - run.start > 1 || run.predicate !== null;
    };
    const shadowWindows = enumeratePhrases(node, toks, shadowPhraseMax);
    for (const w of shadowWindows) {
      if (!isProvenNounPhrase(source, node, toks, w.from, w.to)) continue;
      // A cue-containing window is not a term, so it cannot shadow the
      // concept that remains beside the cue (`Oxidation` in `Oxidation means`).
      if (hasDefinitionCue(toks, w.from, w.to)) continue;
      for (let i = w.from; i <= w.to; i += 1) {
        const tok = toks[i] as Tok;
        shadowedTokenRanges.add(rangeKeyOf({ start: tok.start, end: tok.end }));
      }
      for (let start = w.from; start <= w.to; start += 1) {
        for (let end = start; end <= w.to; end += 1) {
          if (start === w.from && end === w.to) continue;
          const first = toks[start] as Tok;
          const last = toks[end] as Tok;
          shadowedPhraseRanges.add(rangeKeyOf({ start: first.start, end: last.end }));
        }
      }
    }

    // Extending a proven prefix to the end of its ambiguous head run depends
    // only on the starting end index, and every index the walk passes shares
    // the same end, so memoize per visited index: one walk per node instead
    // of one walk per proven window.
    const runExtensionCache = new Map<number, number>();
    const extendToRunEnd = (to: number): number => {
      const cached = runExtensionCache.get(to);
      if (cached !== undefined) return cached;
      const visited: number[] = [to];
      let runTo = to;
      while (runTo + 1 < toks.length) {
        // If the current end is already the ambiguous 3sg-looking head of a
        // clause (`transporters require ...`), stop here. Extending through
        // the predicate would make `last` the verb and miss the truncation.
        if (isThirdPersonLike(toks[runTo]) && hasBarePredicateWithObject(toks, runTo)) {
          break;
        }
        const next = toks[runTo + 1] as Tok;
        const content =
          (next.cls === 'word' && !STOPWORDS.has(next.normalized)) || next.cls === 'chemistry';
        if (!content || !gapIsWhitespace(node, toks[runTo] as Tok, next)) break;
        // Include an ambiguous head even when the predicate that follows it is
        // a content word (`require`, `rely`), then stop the run at that head.
        runTo += 1;
        visited.push(runTo);
        if (isThirdPersonLike(next) && hasBarePredicateWithObject(toks, runTo)) break;
      }
      for (const index of visited) runExtensionCache.set(index, runTo);
      return runTo;
    };

    // A proven phrase that is only the prefix of a longer content run ending
    // at an ambiguous 3sg-shaped head is a truncation of that run. The full
    // run cannot prove (`sodium dependent glucose transporters`), so shadow the
    // run and every sub-span; otherwise `sodium dependent glucose` would be
    // blankable as if it were the whole term. A determiner-led run is exempt:
    // `The ...` can make the full phrase nominal.
    for (const w of shadowWindows) {
      if (!isProvenNounPhrase(source, node, toks, w.from, w.to)) continue;
      if (hasDefinitionCue(toks, w.from, w.to)) continue;
      // A proven name subject followed by an ambiguous predicate is a
      // complete subject, not the prefix of a nominal run. Without this,
      // `Zeta potential measures surface charge` shadows `Zeta potential`
      // and the whole definitional sentence yields no blank.
      if (isProvenNameSubject(toks, w.from, w.to)) continue;
      const runTo = extendToRunEnd(w.to);
      if (runTo <= w.to) continue;
      const last = toks[runTo] as Tok;
      if (!isThirdPersonLike(last)) continue;
      if (!hasBarePredicateWithObject(toks, runTo)) continue;
      if (isProvenNounPhrase(source, node, toks, w.from, runTo)) continue;
      const lead = w.from > 0 ? toks[w.from - 1] : undefined;
      if (
        lead !== undefined &&
        lead.cls === 'word' &&
        isSupportingDeterminer(toks, w.from - 1) &&
        gapIsWhitespace(node, lead, toks[w.from] as Tok)
      ) {
        continue;
      }
      for (let i = w.from; i <= runTo; i += 1) {
        const tok = toks[i] as Tok;
        shadowedTokenRanges.add(rangeKeyOf({ start: tok.start, end: tok.end }));
      }
      addShadowedSubSpans(toks, w.from, runTo);
    }

    // A recognized name run that the phrase proof rejects (object-first
    // eponyms, or a name whose predicate is ambiguous) has no blankable
    // fragment. Shadow the run and every sub-span, including the first name
    // word: `Watson` is not a term inside `Watson and Crick model`, and
    // `Van der`/`force` are not terms inside `Van der Waals force`.
    for (const run of nameRuns) {
      if (hasDefinitionCue(toks, run.start, run.head)) continue;
      if (provenNameRunStarts.has(run.start)) continue;
      for (let i = run.start; i <= run.head; i += 1) {
        const tok = toks[i] as Tok;
        shadowedTokenRanges.add(rangeKeyOf({ start: tok.start, end: tok.end }));
      }
      addShadowedSubSpans(toks, run.start, run.head);
    }

    // A span rejected only because its trailing `-s` word could be a predicate
    // has no blankable fragment either: `concentration of sodium` truncates
    // `concentration of sodium ions`, and `boundary` alone would truncate
    // `boundary collides`. Shadow the whole window, every token in it, and
    // every sub-span, so neither a prefix, a suffix, an interior window, nor a
    // single word of it can be emitted at this occurrence. The scan walks raw
    // windows rather than proven ones because these windows are, by
    // definition, not proven.
    for (const w of enumerateAmbiguousTermWindows(node, toks, shadowPhraseMax)) {
      if (hasDefinitionCue(toks, w.from, w.to)) continue;
      for (let i = w.from; i <= w.to; i += 1) {
        const tok = toks[i] as Tok;
        shadowedTokenRanges.add(rangeKeyOf({ start: tok.start, end: tok.end }));
      }
      addShadowedSubSpans(toks, w.from, w.to);
    }

    // A nominal run longer than the phrase cap can never be blanked whole.
    // Its proven prefixes are truncations (`end of the electron` for `end of
    // the electron transport chain`), so silence every prefix window and its
    // tokens: the term is blanked whole or not at all.
    for (const w of enumerateNominalRuns(node, toks)) {
      if (hasDefinitionCue(toks, w.from, w.to)) continue;
      // A proven name prefix is a complete subject; the trailing word is its
      // predicate, not the rest of a longer term. This is the same verdict
      // the name shadowing above consumes, so the name is never silenced as
      // a prefix of `Van der Waals force functions` or `Nernst equation
      // functions`.
      if (hasCompleteNamePrefix(w.from, w.to)) continue;
      if (w.to - w.from + 1 <= phraseMax) continue;
      // A proven run longer than the phrase cap cannot be blanked whole, so
      // every fragment of it is truncation. Silence all tokens and sub-spans.
      if (isProvenNounPhrase(source, node, toks, w.from, w.to)) {
        for (let i = w.from; i <= w.to; i += 1) {
          const tok = toks[i] as Tok;
          shadowedTokenRanges.add(rangeKeyOf({ start: tok.start, end: tok.end }));
        }
        addShadowedSubSpans(toks, w.from, w.to);
        continue;
      }
      for (let end = w.from; end < w.to && end - w.from + 1 <= phraseMax; end += 1) {
        if (!isProvenNounPhrase(source, node, toks, w.from, end)) continue;
        const first = toks[w.from] as Tok;
        const last = toks[end] as Tok;
        shadowedPhraseRanges.add(rangeKeyOf({ start: first.start, end: last.end }));
        for (let i = w.from; i <= end; i += 1) {
          const tok = toks[i] as Tok;
          shadowedTokenRanges.add(rangeKeyOf({ start: tok.start, end: tok.end }));
        }
      }
    }

    // A nominal run is the unit of completeness. When the whole run
    // (`calcium calmodulin dependent kinase II`, `long term potentiation`,
    // `carrier proteins`) is not a proven term, every prefix, tail and
    // interior window of it is a truncation, not a standalone term. Shadow
    // the whole run at this occurrence so include/exclude/backfill cannot
    // resurrect a piece of it either. The rule fires only when the run has an
    // unresolved plural tail (`carrier proteins`) or a named left edge
    // (`Calcium ...`); an ordinary unproven adjective+noun pair is handled by
    // the existing phrase proof, not by silencing the sentence.
    for (const w of enumerateNominalRuns(node, toks)) {
      if (hasDefinitionCue(toks, w.from, w.to)) continue;
      if (isProvenNounPhrase(source, node, toks, w.from, w.to)) continue;
      // A third-person-looking tail can be the predicate of a complete
      // proven subject (`loop invariant | states`). The subject is not a
      // truncation of a nominal run; it is the term.
      if (
        isThirdPersonLike(toks[w.to]) &&
        w.to > w.from &&
        isProvenNounPhrase(source, node, toks, w.from, w.to - 1)
      ) {
        continue;
      }
      const firstTok = toks[w.from] as Tok;
      const ambiguousTail = requiresThirdPersonDisambiguation(node, toks, w.from, w.to);
      // A proven name subject followed by an ambiguous predicate is a
      // complete subject, not the prefix of a nominal run.
      if (hasCompleteNamePrefix(w.from, w.to)) continue;
      // Sentence-start capitalisation is ordinary orthography, not a proper
      // name. Only a mid-sentence capital or an acronym is a name signal.
      const namedStart =
        firstTok.cls === 'word' &&
        (firstTok.acronym ||
          (!firstTok.sentenceStart && /^\p{Lu}/u.test(firstTok.text)));
      // A proven term that is only a prefix of the run (`sodium potassium` in
      // `sodium potassium pump`) is a truncation too; silence the entire run
      // rather than emitting the prefix. A proven name prefix was handled
      // above as a complete subject.
      let provenPrefix = false;
      for (let end = w.from + 1; end < w.to; end += 1) {
        if (isProvenNounPhrase(source, node, toks, w.from, end)) {
          provenPrefix = true;
          break;
        }
      }
      if (!ambiguousTail && !namedStart && !provenPrefix) continue;
      for (let i = w.from; i <= w.to; i += 1) {
        const tok = toks[i] as Tok;
        shadowedTokenRanges.add(rangeKeyOf({ start: tok.start, end: tok.end }));
      }
      addShadowedSubSpans(toks, w.from, w.to);
    }

    // The whole nominal window around an uncertain third-person word must be
    // blankable or silent. When the complete window (`mitochondrial outer
    // membrane pores`, `ribosomal protein gene clusters`) is not provable, its
    // prefixes (`mitochondrial outer`, `ribosomal protein gene`) are
    // truncations, so shadow every window and token in the run at this
    // occurrence rather than emitting a head or interior slice.
    for (const w of enumerateNominalAmbiguityRuns(node, toks)) {
      // A proven name span is a complete term, not an ambiguous truncation. A
      // plural name head such as `interactions` can appear here even though
      // the complete name span is already proven; shadowing it would silence
      // `Van der Waals interactions functions` and its siblings. This must stay
      // name-scoped: an ordinary plural (`Gap junctions`) can also pass the
      // noun proof, and exempting every proven phrase would turn it into a
      // subject blank that steals the object's blank.
      if (isProvenNameRunSpan(w.from, w.to)) continue;
      for (let i = w.from; i <= w.to; i += 1) {
        const tok = toks[i] as Tok;
        shadowedTokenRanges.add(rangeKeyOf({ start: tok.start, end: tok.end }));
      }
      addShadowedSubSpans(toks, w.from, w.to);
    }
  }

  const pending: PendingCandidate[] = [];
  const pushCandidate = (candidate: PendingCandidate): boolean => {
    if (pending.length >= MAX_CANDIDATES) {
      candidateLimitReached = true;
      return false;
    }
    // Fail closed on spaceless runs longer than a term can be: without
    // spaces the tokenizer sees a whole clause as one token, and blanking
    // it asks the learner to reproduce the clause verbatim. Real CJK terms
    // (光合作用, 叶绿体) are a handful of characters; word-sized CJK blanks
    // would need segmentation, which is a product decision, not done here.
    // The pure-script regex alone misses runs whose later characters leave
    // those scripts (Japanese `ー` is Script=Common) and the Thai/Lao/Khmer/
    // Myanmar scripts entirely, so a run that starts in a spaceless script
    // and is still mostly spaceless also fails closed.
    if (candidate.surface.length > MAX_SPACELESS_CJK_CHARS) {
      const firstChar = String.fromCodePoint(candidate.surface.codePointAt(0) ?? 0);
      if (
        OVERLONG_SPACELESS_CJK_RE.test(candidate.surface) ||
        SPACELESS_SCRIPT_RE.test(firstChar)
      ) {
        const chars = [...candidate.surface];
        if (chars.length > MAX_SPACELESS_CJK_CHARS) {
          // Majority test with early exit both ways, so a long surface that
          // merely starts in a spaceless script does not cost a full scan:
          // once the remaining characters cannot reach a majority, stop.
          let spacelessChars = 0;
          let mostlySpaceless = OVERLONG_SPACELESS_CJK_RE.test(candidate.surface);
          for (let i = 0; i < chars.length && !mostlySpaceless; i += 1) {
            if (SPACELESS_SCRIPT_RE.test(chars[i] as string)) spacelessChars += 1;
            if (spacelessChars * 2 > chars.length) mostlySpaceless = true;
            else if ((spacelessChars + (chars.length - i - 1)) * 2 <= chars.length) break;
          }
          if (mostlySpaceless) {
            candidate.ineligibleReasons = [...(candidate.ineligibleReasons ?? []), 'overlong-token'];
            candidate.eligible = false;
          }
        }
      }
    }
    pending.push(candidate);
    return true;
  };

  for (const node of parsed.textNodes) {
    const toks = nodeToks.get(node) ?? [];
    const ctx = contextBonus(node, blockById);
    const headingBlock = blockById.get(node.blockId)?.type === 'heading';
    const quantityByStart = new Map<number, Quantity>();
    const quantityParts = new Set<number>();
    for (let ti = 0; ti < toks.length; ti += 1) {
      if ((toks[ti] as Tok).cls !== 'number' || quantityParts.has(ti)) continue;
      const quantity = quantityAt(source, node, toks, ti);
      if (quantity === null) continue;
      quantityByStart.set(ti, quantity);
      for (const index of quantity.numberIndices) quantityParts.add(index);
    }

    const pushTokenCandidate = (tok: Tok, kind: CandidateKind, rangeStart: number, rangeEnd: number, score: number, reasons: string[], extraIneligible: string[] = []) => {
      const ineligibleReasons = [...extraIneligible];
      if (protectedIndex.overlaps(rangeStart, rangeEnd)) ineligibleReasons.push('protected-overlap');
      if (reservedPlaceholderIndex.overlaps(rangeStart, rangeEnd)) ineligibleReasons.push('protected-overlap');
      if (illustrativeIndex.overlaps(rangeStart, rangeEnd)) {
        ineligibleReasons.push('illustrative-example');
      }
      if (headingBlock) ineligibleReasons.push('section-title');
      if (structuralHeadingBlocks.has(node.blockId)) ineligibleReasons.push('structural-label');
      if (tableHeaderBlockIds.has(node.blockId)) ineligibleReasons.push('structural-label');
      if (
        shadowedTokenRanges.has(rangeKeyOf({ start: rangeStart, end: rangeEnd }))
      ) {
        ineligibleReasons.push('phrase-shadow');
      }
      pushCandidate({
        surface: source.slice(rangeStart, rangeEnd),
        normalizedSurface: source.slice(rangeStart, rangeEnd).trim().toLowerCase(),
        kind,
        range: { start: rangeStart, end: rangeEnd },
        blockId: node.blockId,
        score: round2(score),
        reasons,
        eligible: ineligibleReasons.length === 0,
        ineligibleReasons,
      });
    };

    toks.forEach((tok, ti) => {
      const startLocal = tok.start - node.range.start;
      const endLocal = tok.end - node.range.start;

      if (tok.cls === 'number') {
        let score = 6 + ctx.bonus;
        const reasons = ['numeric-value', ...ctx.reasons];
        if (tok.digits === 1) score -= 2;
        if (tok.digits >= 4) {
          score += 1;
          reasons.push('multi-digit-number');
        }
        if (/[.eE/]/.test(tok.text)) {
          score += 1;
          reasons.push('precise-number');
        }
        const numberStart = signedNumberStart(source, tok);
        const quantity = quantityByStart.get(ti);
        const attachedChemistry = toks[ti + 1]?.cls === 'chemistry';
        // A number that is part of an atomic quantity must never be selected
        // alone; the whole span is the one blank. A number attached to a
        // chemistry formula (`6 O2`) is the quantity half of that term, not a
        // standalone blank. A number that labels a heading is navigation, and
        // a digit wrapped in parentheses is an enumeration label (`(1) Add the
        // enzyme`), not a fact to recall.
        const enumerationLabel =
          source[tok.start - 1] === '(' && source[tok.end] === ')';
        const numberIneligible = headingBlock
          ? ['section-title']
          : quantityParts.has(ti)
            ? ['quantity-part']
            : attachedChemistry
              ? ['bare-number']
              : enumerationLabel
                ? ['structural-label']
                : [];
        // ENG-7: numbers and quantities are Demanding+ content. Below that
        // level they stay visible candidates' neighbours, never blanks.
        const levelIneligible = resolved.includeNumbers ? [] : ['number-disabled-by-difficulty'];
        pushTokenCandidate(tok, 'number', numberStart, tok.end, score, reasons, [
          ...numberIneligible,
          ...levelIneligible,
        ]);
        if (quantity) {
          pushTokenCandidate(
            tok,
            'unit',
            quantity.start,
            quantity.end,
            // A quantity is one high-value fact and outranks the unit or
            // symbol word it contains, so a range cannot lose to its own
            // `ATP` token during selection.
            10 + ctx.bonus,
            [...quantity.reasons, ...ctx.reasons],
            levelIneligible,
          );
        }
        return;
      }

      if (tok.cls === 'chemistry') {
        pushTokenCandidate(tok, 'chemistry', tok.start, tok.end, 8 + ctx.bonus, ['chemistry-formula', ...ctx.reasons]);
        return;
      }

      if (tok.cls === 'mixed') {
        pushTokenCandidate(tok, 'word', tok.start, tok.end, 0, [], ['mixed-alphanumeric']);
        return;
      }

      // Pure word token.
      const stopword = STOPWORDS.has(tok.normalized);
      const acronym = tok.acronym;
      const ineligible: string[] = [];
      if (stopword) ineligible.push('stopword');
      if (tok.letters < 3 && !acronym) ineligible.push('too-short');

      let score = 5 + ctx.bonus;
      const reasons: string[] = [];
      if (!stopword) reasons.push('content-word');
      reasons.push(...ctx.reasons);
      if (acronym && !stopword) {
        score += 3;
        reasons.push('acronym');
      } else if (!stopword && isCapitalizedTerm(tok)) {
        score += 2;
        reasons.push('capitalized-term');
      }
      if (!stopword && tok.letters >= 4 && /\p{Ll}\p{Lu}/u.test(tok.text)) {
        score += 1;
        reasons.push('camel-case-term');
      }
      if (!stopword && tok.letters >= 9) {
        score += 1;
        reasons.push('long-content-word');
      }
      const rep = repeatedBonus(wordFreq.get(tok.normalized) ?? 0);
      if (rep > 0 && !stopword) {
        score += rep;
        reasons.push('repeated-term');
      }
      if (!stopword) {
        const def = definitionBonus(node, startLocal, endLocal);
        if (def.bonus > 0) {
          score += def.bonus;
          reasons.push(...def.reasons);
        }
      }
      const determinerLed =
        ti > 0 &&
        isSupportingDeterminer(toks, ti - 1) &&
        gapIsWhitespace(node, toks[ti - 1] as Tok, tok);
      const substantiveReason = nonSubstantiveReason(toks, ti, ti, {
        inHeading: headingBlock,
        determinerLed,
      });
      if (stopword) score = 0;
      if (
        !isProvenNounWord(source, node, toks, ti, isDefinitionCueBoundary) ||
        GENERIC_HEADING_WORDS.has(tok.normalized)
      ) {
        ineligible.push('predicate-verb');
      }
      if (TITLE_WORDS.has(tok.normalized)) ineligible.push('title');
      if (substantiveReason) ineligible.push(substantiveReason);
      // A bare function word or comparative modifier is never the concept a
      // card asks about (`every` in `for every two ions`, `faster` in
      // `reactions proceed faster`). Multiword terms that merely contain one
      // are unaffected.
      if (isBareFunctionWord(tok) || BARE_MODIFIER_WORDS.has(tok.normalized)) {
        ineligible.push('predicate-verb');
      }
      if (protectedIndex.overlaps(tok.start, tok.end)) ineligible.push('protected-overlap');
      if (reservedPlaceholderIndex.overlaps(tok.start, tok.end)) ineligible.push('protected-overlap');
      if (illustrativeIndex.overlaps(tok.start, tok.end)) ineligible.push('illustrative-example');
      // Headings are navigation, not recall content; `nonSubstantiveReason`
      // already marks words and phrases. Manual includes remain the explicit
      // opt-in.
      if (structuralHeadingBlocks.has(node.blockId)) ineligible.push('structural-label');
      if (headingBlock && GENERIC_HEADING_WORDS.has(tok.normalized)) {
        ineligible.push('structural-label');
      }
      if (tableHeaderBlockIds.has(node.blockId)) ineligible.push('structural-label');
      if (shadowedTokenRanges.has(rangeKeyOf({ start: tok.start, end: tok.end }))) {
        ineligible.push('phrase-shadow');
      }
      pushCandidate({
        surface: tok.text,
        normalizedSurface: tok.normalized,
        kind: 'word',
        range: { start: tok.start, end: tok.end },
        blockId: node.blockId,
        score: round2(score),
        reasons: stopword ? [] : reasons,
        eligible: ineligible.length === 0,
        ineligibleReasons: ineligible,
      });
    });

    // Phrase candidates (never across text-node boundaries, by construction).
    if (phraseMax >= 2) {
      for (const w of enumeratePhrases(node, toks, phraseMax)) {
        const first = toks[w.from] as Tok;
        const lastTok = toks[w.to] as Tok;
        const normalized = toks
          .slice(w.from, w.to + 1)
          .map((t) => t.normalized)
          .join(' ');
        let score = 5 + 1.25 * (w.contentCount - 1) + ctx.bonus;
        const reasons: string[] = ['multiword-phrase', ...ctx.reasons];
        if (first.acronym) {
          score += 3;
          reasons.push('acronym');
        } else if (isCapitalizedTerm(first)) {
          score += 2;
          reasons.push('capitalized-term');
        } else if (first.sentenceStart && /^\p{Lu}/u.test(first.text)) {
          // A capitalised term at a sentence start (`Tight junctions`,
          // `Gap junctions`) is still a named term; without this signal the
          // 45/70 difficulty floor can push it out to a lower-value object.
          score += 1.5;
          reasons.push('sentence-start-term');
        }
        const rep = repeatedBonus(phraseFreq.get(normalized) ?? 0);
        if (rep > 0) {
          score += rep;
          reasons.push('repeated-term');
        }
        const def = definitionBonus(node, first.start - node.range.start, lastTok.end - node.range.start);
        if (def.bonus > 0) {
          score += def.bonus;
          reasons.push(...def.reasons);
        }
        const ineligibleReasons: string[] = [];
        if (protectedIndex.overlaps(first.start, lastTok.end)) {
          ineligibleReasons.push('protected-overlap');
        }
        if (reservedPlaceholderIndex.overlaps(first.start, lastTok.end)) {
          ineligibleReasons.push('protected-overlap');
        }
        if (illustrativeIndex.overlaps(first.start, lastTok.end)) {
          ineligibleReasons.push('illustrative-example');
        }
        if (structuralHeadingBlocks.has(node.blockId)) {
          ineligibleReasons.push('structural-label');
        }
        if (tableHeaderBlockIds.has(node.blockId)) {
          ineligibleReasons.push('structural-label');
        }
        if (!isProvenNounPhrase(source, node, toks, w.from, w.to)) {
          ineligibleReasons.push('predicate-clause');
        }
        // A phrase may not end in an adverbial modifier (`add titrant slowly`).
        // Noun-like `-ly` words are exempt (`family`, `assembly`).
        if (
          lastTok.cls === 'word' &&
          /ly$/u.test(lastTok.normalized) &&
          isBareFunctionWord(lastTok)
        ) {
          ineligibleReasons.push('predicate-clause');
        }
        // A phrase may not end in a common third-person predicate
        // (`derivative equals`) or start after a negation (`not imply
        // causation`); those are clause fragments, not terms.
        if (
          w.to > w.from &&
          lastTok.cls === 'word' &&
          /s$/u.test(lastTok.normalized) &&
          !/ss$/u.test(lastTok.normalized)
        ) {
          const stem = lastTok.normalized.slice(0, -1);
          if (COMMON_CLAUSE_VERBS.has(stem) || COMMON_CLAUSE_VERBS.has(lastTok.normalized)) {
            ineligibleReasons.push('predicate-clause');
          }
        }
        if (w.from > 0 && toks[w.from - 1]?.normalized === 'not') {
          ineligibleReasons.push('predicate-clause');
        }
        if (isShadowedPhraseRange(first.start, lastTok.end)) {
          ineligibleReasons.push('phrase-shadow');
        }
        const determinerLed =
          w.from > 0 &&
          isSupportingDeterminer(toks, w.from - 1) &&
          gapIsWhitespace(node, toks[w.from - 1] as Tok, first);
        const substantiveReason = nonSubstantiveReason(toks, w.from, w.to, {
          inHeading: headingBlock,
          determinerLed,
        });
        if (substantiveReason) ineligibleReasons.push(substantiveReason);

        pushCandidate({
          surface: source.slice(first.start, lastTok.end),
          normalizedSurface: normalized,
          kind: 'phrase',
          range: { start: first.start, end: lastTok.end },
          blockId: node.blockId,
          score: round2(score),
          reasons,
          eligible: ineligibleReasons.length === 0,
          ineligibleReasons,
        });
      }
    }
  }

  // Atomic simple-math candidates from math protected spans.
  for (const span of protectedSpans) {
    if (span.kind !== 'inline-math' && span.kind !== 'display-math') continue;
    const raw = source.slice(span.range.start, span.range.end);
    const inner = mathInner(raw);
    const closed = hasProperMathClosing(raw);
    const simple = closed && isSimpleMath(inner);
    const blockId =
      span.blockId ??
      parsed.blocks.find((b) => span.range.start >= b.range.start && span.range.start < b.range.end)?.blockId ??
      parsed.blocks[0]?.blockId ??
      '';
    const ineligibleReasons: string[] = [];
    if (!closed) ineligibleReasons.push('unclosed-math');
    else if (!isSimpleMath(inner)) ineligibleReasons.push('math-not-simple');
    if (simple && !resolved.includeMathExpressions) ineligibleReasons.push('math-disabled-by-difficulty');
    if (nonMathProtectedIndex.overlaps(span.range.start, span.range.end)) {
      ineligibleReasons.push('protected-overlap');
    }
    if (illustrativeIndex.overlaps(span.range.start, span.range.end)) {
      ineligibleReasons.push('illustrative-example');
    }
    if (blockById.get(blockId)?.type === 'heading') ineligibleReasons.push('section-title');
    if (structuralHeadingBlocks.has(blockId)) ineligibleReasons.push('structural-label');
    if (tableHeaderBlockIds.has(blockId)) ineligibleReasons.push('structural-label');
    let score = 0;
    const reasons: string[] = [];
    if (simple) {
      const operators = countMatches(inner, /[+\-*/=^<>]/gu);
      score = 10 + Math.min(2, operators * 0.5) + (inner.trim().length >= 12 ? 1 : 0);
      reasons.push('math-expression');
    } else {
      reasons.push('complex-math');
    }
    pushCandidate({
      surface: raw,
      normalizedSurface: raw.trim().toLowerCase(),
      kind: 'math',
      range: { start: span.range.start, end: span.range.end },
      blockId,
      score: round2(score),
      reasons,
      eligible: ineligibleReasons.length === 0,
      ineligibleReasons,
    });
  }

  // D6: a capitalised sentence-initial subject with no determiner
  // (`Chloroplast converts ...`) fails the noun proof only because the
  // predicate after it also reads as a compound head, and the shadowing rules
  // then silence the word. When its block has no eligible candidate at all,
  // that subject is still the note's one proven noun, so promote the single
  // word. The shape is deliberately narrow: capitalised, not a modifier,
  // generic label or function word, directly followed (whitespace only) by a
  // verb-like token, in a declarative sentence (a terminator ends it before
  // the next sentence starts). Fragments and verb-initial lines never qualify.
  const eligibleBlockIds = new Set(
    pending.filter((candidate) => candidate.eligible).map((candidate) => candidate.blockId),
  );
  const bareSubjectCandidate = pending.find(
    (candidate) =>
      !candidate.eligible &&
      candidate.kind === 'word' &&
      !eligibleBlockIds.has(candidate.blockId),
  );
  if (bareSubjectCandidate !== undefined) {
    const tokenByRange = new Map<string, { node: ParsedTextNode; toks: Tok[]; ti: number }>();
    for (const node of parsed.textNodes) {
      const toks = nodeToks.get(node) ?? [];
      toks.forEach((tok, ti) => {
        tokenByRange.set(rangeKeyOf({ start: tok.start, end: tok.end }), { node, toks, ti });
      });
    }
    for (const candidate of pending) {
      if (candidate.eligible || candidate.kind !== 'word') continue;
      if (eligibleBlockIds.has(candidate.blockId)) continue;
      const reasons = candidate.ineligibleReasons ?? [];
      if (
        reasons.length === 0 ||
        !reasons.every((reason) => reason === 'predicate-verb' || reason === 'phrase-shadow')
      ) {
        continue;
      }
      const hit = tokenByRange.get(rangeKeyOf(candidate.range));
      if (hit === undefined) continue;
      const { node, toks, ti } = hit;
      const tok = toks[ti] as Tok;
      if (!tok.sentenceStart || !CAPITALISED_WORD_RE.test(tok.text)) continue;
      if (!eligibleWordTok(tok) || GENERIC_HEADING_WORDS.has(tok.normalized)) continue;
      // The subject itself must not read as a third-person predicate: that is
      // the verb-initial imperative shape (`Converts sunlight ...`), and a
      // verb must never become the blank this rule promotes.
      if (isThirdPersonLike(tok) || isModifierToken(toks, ti)) continue;
      const next = toks[ti + 1];
      if (next === undefined || next.cls !== 'word' || !gapIsWhitespace(node, tok, next)) continue;
      // The following token must be a verb, not merely third-person-shaped:
      // a plural subject head (`Spindle fibers`, `Protein kinases`) is also
      // `-s`-shaped, and promoting its modifier half would blank a fragment.
      // The closed common-verb set (with its `-s` stem) is the deterministic
      // line the phrase proof already uses for the same distinction.
      if (!isBareSubjectVerb(next)) continue;
      // `Coffee filters remove grounds`: a second verb straight after means the
      // first was a plural noun head, so the capitalised word is a modifier.
      const after = toks[ti + 2];
      if (after !== undefined && after.cls === 'word' && gapIsWhitespace(node, next, after) && isBareSubjectVerb(after)) continue;
      // `Coffee filters clog drains very quickly`: `filters` is noun-or-verb,
      // and the real predicate (`clog`) is on neither verb list, so the check
      // above misses it. When the following word itself proves a base
      // predicate with an `-s`-shaped object, the `-s` word reads as the
      // plural subject head and the capitalised word as its modifier. One
      // more noun signal is required: the stem ends like an agent noun
      // (`filter`), or an adverb closes the clause. Without either, the
      // singular-subject reading stands (`Virus infects host cells`), and a
      // proven-style object keeps it too (`Kidney filters blood plasma`).
      if (
        isThirdPersonLike(next) &&
        after !== undefined &&
        after.cls === 'word' &&
        gapIsWhitespace(node, next, after) &&
        hasBarePredicateWithObject(toks, ti + 1)
      ) {
        let objectIndex = ti + 3;
        while (isSupportingDeterminer(toks, objectIndex)) objectIndex += 1;
        const object = toks[objectIndex];
        let chainJoined = object !== undefined && object.cls === 'word';
        for (let j = ti + 2; chainJoined && j < objectIndex; j += 1) {
          chainJoined = gapIsWhitespace(node, toks[j] as Tok, toks[j + 1] as Tok);
        }
        const stem = next.normalized.endsWith('ies')
          ? `${next.normalized.slice(0, -3)}y`
          : next.normalized.slice(0, -1);
        // An adverb may sit one intensifier away (`drains very quickly`).
        const adverbTail =
          isAdverbToken(toks[objectIndex + 1]) || isAdverbToken(toks[objectIndex + 2]);
        if (
          chainJoined &&
          object !== undefined &&
          isThirdPersonLike(object) &&
          (/(?:er|or)$/u.test(stem) || adverbTail)
        ) {
          continue;
        }
      }
      let sentenceEnd = node.range.end;
      for (let j = ti + 1; j < toks.length; j += 1) {
        // Tokens mark any dot as a boundary; `e.g.` and `Dr.` do not end this one.
        if ((toks[j] as Tok).sentenceStart && !followsAbbreviationDot(source, (toks[j] as Tok).start)) {
          sentenceEnd = (toks[j] as Tok).start;
          break;
        }
      }
      if (!hasSentenceTerminator(source, tok.end, sentenceEnd)) continue;
      candidate.ineligibleReasons = [];
      candidate.eligible = true;
      candidate.reasons = [...(candidate.reasons ?? []), 'bare-subject-term'];
    }
  }

  // D7: a prose block written mostly in a spaceless script yields no blank,
  // because splitting it needs locale-dependent segmentation. Say so with a
  // named warning (no answer text) instead of leaving NO_USABLE_BLANKS bare.
  // Blocks that did produce an eligible candidate stay silent.
  const eligibleBlockIdsAfterBareSubjects = new Set(
    pending.filter((candidate) => candidate.eligible).map((candidate) => candidate.blockId),
  );
  for (const block of mostlySpacelessProseBlocks(parsed)) {
    if (eligibleBlockIdsAfterBareSubjects.has(block.blockId)) continue;
    warnings.push(spacelessWarning(block));
  }

  if (candidateLimitReached) {
    warnings.push({
      code: 'INPUT_LIMIT_REACHED',
      message: `Candidate extraction stopped after ${MAX_CANDIDATES} candidates; later content was not considered.`,
    });
  }

  // Deterministic reading order for ids and occurrence numbering.
  pending.sort(
    (a, b) =>
      a.range.start - b.range.start ||
      b.range.end - a.range.end ||
      (KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) ||
      (a.surface < b.surface ? -1 : a.surface > b.surface ? 1 : 0),
  );
  const occurrenceCounts = new Map<string, number>();
  const candidates: Candidate[] = pending.map((c, i) => {
    const occurrence = occurrenceCounts.get(c.normalizedSurface) ?? 0;
    occurrenceCounts.set(c.normalizedSurface, occurrence + 1);
    return {
      ...c,
      candidateId: `c${String(i + 1).padStart(6, '0')}`,
      occurrence,
    };
  });

  return { candidates, warnings };
}

/**
 * All proven multiword terms within the shadow window used by extraction.
 * This exposes the same proof to invariant tests without duplicating the
 * grammar or the occurrence-local shadow map.
 */
export function collectProvenTermRanges(
  parsed: ParsedDocument,
  maxWords = TERM_SHADOW_MAX_WORDS,
): SourceRange[] {
  const source = parsed.sourceMarkdown;
  const ranges: SourceRange[] = [];
  for (const node of parsed.textNodes) {
    const toks = tokenizeNode(node);
    for (const window of enumeratePhrases(node, toks, maxWords)) {
      if (!isProvenNounPhrase(source, node, toks, window.from, window.to)) continue;
      const first = toks[window.from] as Tok;
      const last = toks[window.to] as Tok;
      ranges.push({ start: first.start, end: last.end });
    }
  }
  return ranges;
}

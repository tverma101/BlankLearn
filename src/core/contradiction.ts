import { normalizeTypedAnswer } from './normalize.js';
import { STOPWORDS } from './term-proof.js';

/**
 * Does a typed definition say something the expected one rules out? Word
 * overlap credits a paraphrase, but it cannot see that the one word which
 * changed was the opposite, or the number.
 */

const NEGATIONS = new Set(['not', 'no', 'non', 'never', 'without', 'cannot']);

/** Opposing sides, as word stems. Any two words on one side may stand in for each other. */
const OPPOSITES = (
  [
    [
      'increas|rais|ris|rose|risen|gain|high|upper|more|great|larg|big|most|maximum|maximal',
      'decreas|low|lower|reduc|reduct|fall|fell|fallen|less|few|small|least|minimum|minimal|declin|shrink',
    ],
    ['absorb|absorpt|consum', 'releas|emit|emitt|emiss|produc'],
    ['gain|accept|acceptor|receiv', 'los|loss|lost|donat|donor'],
    ['oxidi[sz]|oxidation', 'reduc|reduct'],
    ['before|prior|preced|early|earlier', 'after|follow|subsequent|lat'],
    ['expand|expans|relax|dilat|widen', 'contract|constrict|narrow'],
    ['open', 'clos'],
    ['attract', 'repel|repell|repuls'],
    ['positiv', 'negativ'],
    ['above', 'below|beneath'],
    ['fast|quick|rapid|accelerat', 'slow|decelerat'],
    ['strong|strengthen', 'weak|weaken'],
    ['long', 'short'],
    ['hot|warm', 'cold|cool'],
    ['first', 'last'],
    ['left', 'right'],
    ['into|toward|enter', 'out|away|leav|exit'],
    ['activat|stimulat|promot', 'inhibit|suppress|block|prevent'],
    ['build|built|form|join|combin|synthesi[sz]', 'break|broke|broken|split|separat|degrad'],
    ['same|similar', 'different'],
  ] as const
).map((sides) => sides.map((stems) => new RegExp(`^(?:${stems})(?:e?s|e?d|e|ing|er|est|e?ly|ion)?$`)) as [RegExp, RegExp]);

/** Prefixes that turn a word into its opposite, with the shortest rest each is trusted on (`an` + `other`). */
const NEGATING_PREFIXES: ReadonlyArray<readonly [string, number]> = [
  ['un', 4], ['non', 4], ['in', 5], ['im', 5], ['il', 5], ['ir', 5], ['dis', 5], ['de', 6], ['an', 6], ['a', 6],
];
const OPPOSING_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['hyper', 'hypo'], ['endo', 'exo'], ['intra', 'inter'], ['intra', 'extra'], ['in', 'ex'], ['im', 'ex'], ['max', 'min'],
  ['macro', 'micro'], ['homo', 'hetero'], ['mono', 'poly'], ['uni', 'multi'], ['ana', 'cata'], ['pre', 'post'],
  ['over', 'under'], ['up', 'down'], ['ab', 'ad'], ['af', 'ef'], ['pro', 'eu'], ['con', 'di'],
];

const sameWord = (a: string, b: string) => a === b || stemOf(a) === stemOf(b);
const stemOf = (word: string) => word.replace(/(?:es|ed|ing|ly|s|e)$/, '');

/** `saturated` / `unsaturated`, `inhales` / `exhaled`. */
export function hasOpposingPrefix(a: string, b: string): boolean {
  const without = (word: string, prefix: string) => (word.startsWith(prefix) ? word.slice(prefix.length) : null);
  return [[a, b], [b, a]].some(([x, y]) => {
    if (NEGATING_PREFIXES.some(([prefix, min]) => (y as string).length >= min && sameWord(without(x as string, prefix) ?? '', y as string))) return true;
    return OPPOSING_PREFIXES.some(([one, other]) => {
      const rest = without(x as string, one);
      return rest !== null && rest.length >= 4 && sameWord(rest, without(y as string, other) ?? '');
    });
  });
}

/** A clause ends here: the word a direction applies to is not looked for past it. */
const CLAUSE = new Set('and but while whereas or when if as by because than that which where'.split(' '));

/** Words in order, hyphens split (`low-density`), with `,` standing for any pause. */
function wordsOf(text: string): string[] {
  return text
    .replace(/\bnon-/g, 'non')
    .replace(/[,;:.]+(?=\s|$)/g, ' , ')
    .match(/\p{L}[\p{L}\p{M}\p{N}']*|,/gu) ?? [];
}

const sideOf = (word: string, [a, b]: readonly [RegExp, RegExp]) => (a.test(word) ? 0 : b.test(word) ? 1 : -1);
const isDirectional = (word: string) => OPPOSITES.some((pair) => sideOf(word, pair) >= 0);

/** Record `value` for `key`; two different values for one key say nothing. */
function note<T>(map: Map<string, T | null>, key: string, value: T): void {
  map.set(key, map.has(key) && map.get(key) !== value ? null : value);
}

/** Which side of an opposition each following word gets: "increases heart rate and decreases digestion". */
function sidesByObject(words: readonly string[], pair: readonly [RegExp, RegExp]): Map<string, number | null> {
  const out = new Map<string, number | null>();
  words.forEach((word, i) => {
    const side = sideOf(word, pair);
    if (side < 0) return;
    for (const next of words.slice(i + 1)) {
      if (next === ',' || CLAUSE.has(next)) return;
      if (STOPWORDS.has(next) || isDirectional(next)) continue;
      note(out, stemOf(next), side);
      return;
    }
  });
  return out;
}

const TO = new Set(['to', 'into', 'onto', 'toward', 'towards']);

/** Where things go: the words after "from" and "to", and the word before a "to" ("converts glucose to pyruvate"). */
function endpoints(words: readonly string[]): { stated: Map<string, 'from' | 'to' | null>; all: Map<string, 'from' | 'to' | null> } {
  const stated = new Map<string, 'from' | 'to' | null>();
  const all = new Map<string, 'from' | 'to' | null>();
  /** The first content word that way and any high/low beside it; "an area of high…" reaches past the area. */
  const reach = (start: number, step: 1 | -1): string[] => {
    const found: string[] = [];
    let content = false;
    for (let i = start; i >= 0 && i < words.length; i += step) {
      const word = words[i] as string;
      if (word === ',' || CLAUSE.has(word) || word === 'from' || TO.has(word)) break;
      const pair = OPPOSITES.findIndex((sides) => sideOf(word, sides) >= 0);
      if (pair >= 0 && content && step > 0) break;
      if (pair >= 0) found.push(`${pair}:${sideOf(word, OPPOSITES[pair] as [RegExp, RegExp])}`);
      else if (word === 'of' && step > 0) content = false;
      else if (!STOPWORDS.has(word)) {
        if (content) break;
        found.push(stemOf(word));
        content = true;
      }
    }
    return found;
  };
  words.forEach((word, i) => {
    if (word !== 'from' && !TO.has(word)) return;
    const role = word === 'from' ? 'from' : 'to';
    for (const w of reach(i + 1, 1)) {
      note(stated, w, role);
      note(all, w, role);
    }
    if (role === 'to') for (const w of reach(i - 1, -1)) note(all, w, 'from');
  });
  return { stated, all };
}

const conflicts = <T>(want: ReadonlyMap<string, T | null>, have: ReadonlyMap<string, T | null>): T[] =>
  [...want].flatMap(([key, value]) => {
    const other = have.get(key);
    return value !== null && other != null && other !== value ? [value] : [];
  });

const SMALL_NUMBERS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const NUMBER_WORD_RE = new RegExp(`\\b(?:(${TENS.join('|')})(?:[- ](${SMALL_NUMBERS.slice(1, 10).join('|')}))?|(${SMALL_NUMBERS.join('|')}))\\b`, 'g');
/** Stands for a minus sign, which normalizing would otherwise glue to the word before it like a hyphen. */
const MINUS = '\uE001';

/** The values a text states: `twenty-three` is 23, `−70` is not 70, and `10³` is not 103. */
function numbersIn(raw: string): Set<string> {
  const signed = raw.replace(/(?<=^|[\s(=<>~≈$])(?<!\d\s+)(?:[-−–]|(?:minus|negative)\s+)(?=[\d.])/giu, MINUS);
  const text = normalizeTypedAnswer(signed).replace(NUMBER_WORD_RE, (_m, tens?: string, unit?: string, small?: string) =>
    String(small ? SMALL_NUMBERS.indexOf(small) : (TENS.indexOf(tens as string) + 2) * 10 + (unit ? SMALL_NUMBERS.indexOf(unit) : 0)));
  return new Set(text.match(/\uE001?\d+(?:[.,:]\d+)*(?:\^[+-]?[\p{L}\d]+)?/gu) ?? []);
}

/** True when the submission swaps a directional word, a negation, an endpoint or a number of the expected definition. */
export function contradictsDefinition(expected: string, submitted: string): boolean {
  const wantNumbers = numbersIn(expected);
  const haveNumbers = numbersIn(submitted);
  // A number left out is an omission; one put in its place is a different claim.
  if ([...wantNumbers].some((n) => !haveNumbers.has(n)) && [...haveNumbers].some((n) => !wantNumbers.has(n))) return true;

  const wantWords = wordsOf(normalizeTypedAnswer(expected));
  const haveWords = wordsOf(normalizeTypedAnswer(submitted));
  const negated = (words: readonly string[]) => words.some((w) => NEGATIONS.has(w) || w.endsWith("n't"));
  if (negated(wantWords) !== negated(haveWords)) return true;

  for (const pair of OPPOSITES) {
    // One side lost a word and the other gained one: "increases when it falls" is not "decreases when it falls".
    const gained = (side: number) => [haveWords, wantWords].map((words) => words.filter((w) => sideOf(w, pair) === side).length).reduce((have, want) => have - want);
    if (gained(0) * gained(1) < 0) return true;
    if (conflicts(sidesByObject(wantWords, pair), sidesByObject(haveWords, pair)).length) return true;
  }

  const dropped = wantWords.filter((w) => !haveWords.includes(w));
  const added = haveWords.filter((w) => !wantWords.includes(w));
  if (dropped.some((a) => added.some((b) => hasOpposingPrefix(a, b)))) return true;

  // "from high to low" against "from low to high" keeps every word.
  const wantEnds = endpoints(wantWords);
  const haveEnds = endpoints(haveWords);
  return conflicts(wantEnds.stated, haveEnds.stated).length > 0 || new Set(conflicts(wantEnds.all, haveEnds.all)).size === 2;
}

import { normalizeTypedAnswer } from './normalize.js';
import { STOPWORDS } from './term-proof.js';

/**
 * Does a typed definition say something the expected one rules out? Word
 * overlap credits a paraphrase, but it cannot see that the one word which
 * changed was the opposite, or the number. The two texts are aligned, and
 * only a word that stands where its opposite should counts: a definition
 * told in another order keeps its credit.
 */

const NEGATIONS = new Set(['not', 'no', 'never', 'without', 'cannot']);

type Sides = readonly [RegExp, RegExp];
const sides = (a: string, b: string): Sides => {
  const forms = (stems: string) => new RegExp(`^(?:${stems})(?:e?s|e?d|e|ing|er|est|e?ly|ion)?$`);
  return [forms(a), forms(b)];
};

const DIRECTIONS = sides('to|into|onto|toward', 'from|out|away');
/** Opposites that reverse a definition wherever they stand, even in a clause that also moved. */
const REVERSALS: readonly Sides[] = [
  sides('increas|rais|ris|rose|risen|gain|high|upper', 'decreas|low|lower|reduc|reduct|fall|fell|fallen|declin'),
  sides('expand|expans|relax|dilat|widen', 'contract|constrict|narrow'),
  sides('open', 'clos'),
  sides('attract', 'repel|repell|repuls'),
  sides('positiv', 'negativ'),
  sides('more', 'less'),
];
/** Opposing sides, as word stems. Any two words on one side may stand in for each other. */
const OPPOSITES: readonly Sides[] = [
  ...REVERSALS,
  sides('more|great|most|maximum|maximal', 'less|few|least|minimum|minimal'),
  sides('large|larg|big|great', 'small'),
  sides('absorb|absorpt|consum', 'releas|emit|emitt|emiss|produc'),
  sides('gain|accept|acceptor|receiv', 'los|loss|lost|donat|donor'),
  sides('oxidi[sz]|oxidation', 'reduc|reduct'),
  sides('before|prior|preced|early|earlier', 'after|follow|subsequent|lat'),
  sides('above', 'below|beneath'),
  sides('fast|quick|rapid|accelerat|speed|sped', 'slow|decelerat'),
  sides('strong|strengthen', 'weak|weaken'),
  sides('long', 'short'),
  sides('thick', 'thin|thinn'),
  sides('hot|warm', 'cold|cool'),
  sides('first', 'last'),
  sides('left', 'right'),
  sides('inside|inner|inward', 'outside|outer|outward'),
  sides('enter', 'exit'),
  sides('activ', 'passiv'),
  sides('activat|stimulat|promot', 'inhibit|suppress|block|prevent'),
  sides('build|built|form|join|combin|synthesi[sz]', 'break|broke|broken|split|separat|degrad'),
  sides('same|similar', 'different'),
  sides('parallel', 'perpendicular'),
];

/** Prefixes that turn a word into its opposite, with the shortest rest each is trusted on (`an` + `other`). */
const NEGATING_PREFIXES: ReadonlyArray<readonly [string, number]> = [
  ['un', 4], ['non', 4], ['in', 5], ['im', 5], ['il', 5], ['ir', 5], ['dis', 5], ['de', 6], ['an', 6], ['a', 6],
];
/** `af`/`ef` is for afferent and efferent; affect for effect is a spelling slip. */
const OPPOSING_PREFIXES: ReadonlyArray<readonly [string, string, number]> = [
  ['hyper', 'hypo', 4], ['endo', 'exo', 4], ['intra', 'inter', 4], ['intra', 'extra', 4], ['in', 'ex', 4], ['im', 'ex', 4],
  ['max', 'min', 4], ['macro', 'micro', 4], ['homo', 'hetero', 4], ['mono', 'poly', 4], ['uni', 'multi', 4], ['ana', 'cata', 4],
  ['pre', 'post', 4], ['over', 'under', 4], ['up', 'down', 4], ['ab', 'ad', 4], ['af', 'ef', 5], ['pro', 'eu', 4], ['con', 'di', 4],
];

const stemOf = (word: string) => word.replace(/(?:es|ed|ing|ly|s|e)$/, '');
const sameWord = (a: string, b: string) => a === b || stemOf(a) === stemOf(b);

/** `saturated` / `unsaturated`, `inhales` / `exhaled`. */
export function hasOpposingPrefix(a: string, b: string): boolean {
  const without = (word: string, prefix: string) => (word.startsWith(prefix) ? word.slice(prefix.length) : '');
  const opposed = (x: string, y: string) =>
    NEGATING_PREFIXES.some(([prefix, min]) => y.length >= min && sameWord(without(x, prefix), y)) ||
    OPPOSING_PREFIXES.some(([one, other, min]) => without(x, one).length >= min && sameWord(without(x, one), without(y, other)));
  return opposed(a, b) || opposed(b, a);
}

const sideOf = (word: string, [a, b]: Sides) => (a.test(word) ? 0 : b.test(word) ? 1 : -1);
const isDirectional = (word: string) => [DIRECTIONS, ...OPPOSITES].some((pair) => sideOf(word, pair) >= 0);

// ── Numbers ───────────────────────────────────────────────────────────────────

const SMALL_NUMBERS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const ORDINALS = 'first second third fourth fifth sixth seventh eighth ninth'.split(' ');
const SCALES: Record<string, number> = { hundred: 100, thousand: 1e3, million: 1e6, billion: 1e9 };
const PARTS = new Map<string, number>([['half', 2], ['quarter', 4], ['quarters', 4]]);
'third fourth fifth sixth seventh eighth ninth tenth'.split(' ').forEach((part, i) => PARTS.set(part, i + 3).set(`${part}s`, i + 3));
/** Stands for a minus sign, which normalizing would otherwise glue to the word before it like a hyphen. */
const MINUS = '\uE001';
const isNumber = (token: string) => /^\uE001?\d/.test(token);

/** Number words as digits: `twenty-three` is 23, `one million` is 1000000, `twenty-first` is 21st, `one half` is 1/2, `negative one` is −1. */
function foldNumbers(tokens: readonly string[]): string[] {
  const out: string[] = [];
  /** The number still being read, and whether its last word can take a unit (`twenty` + `three`). Digits take only a scale (`300 million`). */
  let open: { value: number; tens: boolean; digits?: boolean } | null = null;
  const put = (value: number, tens = false, extend = false) => {
    if (extend) out.pop();
    out.push(String(value));
    open = { value, tens };
  };
  for (const token of tokens) {
    const at = open as { value: number; tens: boolean; digits?: boolean } | null;
    /** `one hundred`, ready for `twenty` or `five`. */
    const after = at && !at.digits && !at.tens && at.value >= 100 && at.value % 100 === 0 ? at : null;
    const small = SMALL_NUMBERS.indexOf(token);
    const tens = TENS.indexOf(token);
    const ordinal = ORDINALS.indexOf(token);
    const scale = Object.hasOwn(SCALES, token) ? (SCALES[token] as number) : 0;
    if (scale) put((at?.value ?? 1) * scale, false, at !== null);
    else if (tens >= 0) put((after ? after.value : 0) + (tens + 2) * 10, true, after !== null);
    else if (small >= 0) {
      const joins = at !== null && ((at.tens && small > 0 && small < 10) || after !== null);
      put(joins ? (at as { value: number }).value + small : small, false, joins);
    } else if (PARTS.has(token) && at && at.value > 0 && at.value < 10) {
      out[out.length - 1] = `${at.value}/${PARTS.get(token)}`;
      open = null;
    } else if (ordinal >= 0 && at?.tens) {
      out[out.length - 1] = `${at.value + ordinal + 1}th`;
      open = null;
    } else if (ordinal >= 2) {
      // "first" and "second" are left alone: they also mean "before the rest" and a unit of time.
      out.push(`${ordinal + 1}th`);
      open = null;
    } else {
      const digits = /^\d+(?:\.\d+)?$/.test(token);
      out.push(token);
      open = digits ? { value: Number(token), tens: false, digits } : null;
    }
  }
  return out.flatMap((token, i) => {
    if (/^(?:minus|negative)$/.test(token) && /^\d/.test(out[i + 1] ?? '')) return [];
    const signed = /^(?:minus|negative)$/.test(out[i - 1] ?? '') && /^\d/.test(token);
    return [signed ? MINUS + token : token];
  });
}

/** "5, 4 and 3" is the same list as "3, 4 and 5"; a pair with no "and", like (3, 4), keeps its order. */
function sortNumberLists(tokens: readonly string[]): string[] {
  const out = [...tokens];
  for (let i = 0; i < out.length; i += 1) {
    if ((out[i] !== 'and' && out[i] !== 'or') || !isNumber(out[i + 1] ?? '')) continue;
    const at = [i + 1];
    let k = out[i - 1] === ',' ? i - 2 : i - 1;
    for (; k >= 0 && isNumber(out[k] as string); k -= 2) {
      at.unshift(k);
      if (out[k - 1] !== ',') break;
    }
    const sorted = at.map((n) => out[n] as string).sort();
    at.forEach((n, order) => (out[n] = sorted[order] as string));
  }
  return out;
}

/** The words that carry meaning, in order, with `,` for any pause. */
function tokensOf(raw: string): string[] {
  const signed = raw.replace(/(?<=^|[\s(=<>~≈$])(?<!\d\s+)[-−–](?=[\d.])/gu, MINUS);
  const text = normalizeTypedAnswer(signed)
    .replace(/\bnon[- ]/g, 'non')
    .replace(/\b(hundred|thousand|million|billion) and (?=[a-z\d])/g, '$1 ')
    .replace(/\ba (?=(?:third|quarter|fourth|fifth|sixth|seventh|eighth|ninth|tenth) of\b)/g, 'one ')
    .replace(/(\d) ?(?:st|nd|rd|th)\b/g, '$1th')
    // 3:1 is 3 to 1, 120/80 is 120 over 80, (0,0) is (0, 0), and "away from" is "from".
    .replace(/(?<=\d) ?: ?(?=\d)/g, ' to ')
    .replace(/(?<=\d) over (?=\d)/g, '/')
    .replace(/(?<=\d),(?=\d)/g, ' , ')
    .replace(/\b(?:away|out) from\b/g, 'from')
    // 1914-18 is 1914-1918, 10^3 is 1000 and 3*10^8 is 300000000.
    .replace(/\b(\d\d)(\d\d)-(\d\d)(?!\d)/g, '$1$2-$1$3')
    .replace(/(?<![\d.])(?:(\d+)(?:\.(\d+))?\*)?10\^(\d{1,2})(?!\d)/g, (all, whole = '1', fraction = '', power: string) =>
      fraction.length > Number(power) ? all : whole + fraction.padEnd(Number(power), '0'))
    .replace(/[,;:.]+(?=\s|$)/g, ' , ');
  const words = text.match(/\p{L}[\p{L}\p{M}\p{N}']*|\uE001?\d+(?:[./]\d+)*(?:\^[+-]?[\p{L}\d]+|th\b)?|,/gu) ?? [];
  return sortNumberLists(foldNumbers(words)).filter((w) => w === 'than' || !STOPWORDS.has(w) || NEGATIONS.has(w) || isDirectional(w));
}

// ── Alignment ─────────────────────────────────────────────────────────────────

/** "July 4" is "July 4th", and 1/2 is 0.5. */
const sameNumber = (a: string, b: string) => isNumber(a) && valueOf(a) === valueOf(b);
const valueOf = (token: string) => {
  const quotient = /^(\uE001?)(\d+)\/(\d+)$/.exec(token);
  return quotient ? `${quotient[1]}${Number(quotient[2]) / Number(quotient[3])}` : token.replace(/th$/, '');
};
/** `B12` / `B6`, or 23 / 46. */
function differentNumbers(a: string, b: string): boolean {
  if (isNumber(a) && isNumber(b)) return !sameNumber(a, b);
  return /\d/.test(a) && /\d/.test(b) && a !== b && a.replace(/\d+/g, '#') === b.replace(/\d+/g, '#');
}
const matches = (a: string, b: string) =>
  sameWord(a, b) || sameNumber(a, b) || (!isNumber(a) && [DIRECTIONS, ...OPPOSITES].some((pair) => sideOf(a, pair) >= 0 && sideOf(a, pair) === sideOf(b, pair)));
const opposed = (a: string, b: string) =>
  differentNumbers(a, b) || hasOpposingPrefix(a, b) || [DIRECTIONS, ...OPPOSITES].some((pair) => sideOf(a, pair) >= 0 && sideOf(a, pair) + sideOf(b, pair) === 1 && sideOf(b, pair) >= 0);

/** Definitions are a sentence or two; aligning much more than that is not worth its time. */
const MAX_ALIGNED = 400;

/**
 * Index pairs where the submission has the opposite of the expected word in
 * its place, by the cheapest edit script. An unrelated word is a deletion and
 * an insertion; an opposite costs a little more than half of that, so moving
 * a phrase wins over reading it as two swaps. A pair is dropped when both its
 * words only moved: "increases X, decreases Y" told as "X increases, Y decreases".
 */
function flippedPairs(want: readonly string[], have: readonly string[]): [number, number][] {
  const width = have.length + 1;
  const cost = new Uint32Array((want.length + 1) * width);
  const kinds = new Map<string, 0 | 1 | 2>();
  /** 0 same, 1 opposite, 2 unrelated. */
  const kind = (i: number, j: number) => {
    const key = `${want[i]} ${have[j]}`;
    let k = kinds.get(key);
    if (k === undefined) kinds.set(key, (k = matches(want[i] as string, have[j] as string) ? 0 : opposed(want[i] as string, have[j] as string) ? 1 : 2));
    return k;
  };
  const swap = (i: number, j: number) => (cost[(i - 1) * width + j - 1] as number) + ([0, 11, 20][kind(i - 1, j - 1)] as number);
  for (let i = 0; i <= want.length; i += 1) for (let j = 0; j <= have.length; j += 1) {
    cost[i * width + j] = !i ? j * 10 : !j ? i * 10 : Math.min(swap(i, j), (cost[(i - 1) * width + j] as number) + 10, (cost[i * width + j - 1] as number) + 10);
  }
  const out: [number, number][] = [];
  const left: string[] = [];
  const added: string[] = [];
  let i = want.length;
  let j = have.length;
  while (i && j) {
    const here = cost[i * width + j] as number;
    if (here === swap(i, j) && kind(i - 1, j - 1) !== 2) {
      i -= 1;
      j -= 1;
      if (kind(i, j) === 1) out.push([i, j]);
    } else if (here === (cost[(i - 1) * width + j] as number) + 10) left.push(want[(i -= 1)] as string);
    else added.push(have[(j -= 1)] as string);
  }
  left.push(...want.slice(0, i));
  added.push(...have.slice(0, j));
  return out.reverse().filter(([a, b]) => !(added.some((w) => matches(w, want[a] as string)) && left.some((w) => matches(w, have[b] as string))));
}

// ── Swapped ends ──────────────────────────────────────────────────────────────

/** A clause ends here: what goes "from" or "to" is not looked for past it. */
const ENDS_CLAUSE = new Set([',', 'than', ...NEGATIONS]);

/** Where things go: the words after "from" and "to", and the two before a "to" ("chemical energy to electrical energy"). */
function endpoints(words: readonly string[]): Map<string, 'from' | 'to' | null> {
  const out = new Map<string, 'from' | 'to' | null>();
  const reach = (start: number, step: 1 | -1, limit: number, role: 'from' | 'to') => {
    for (let i = start, left = limit; left && i >= 0 && i < words.length; i += step) {
      const word = words[i] as string;
      if (ENDS_CLAUSE.has(word) || sideOf(word, DIRECTIONS) >= 0) return;
      const key = stemOf(word);
      out.set(key, out.has(key) && out.get(key) !== role ? null : role);
      left -= 1;
    }
  };
  words.forEach((word, i) => {
    const side = sideOf(word, DIRECTIONS);
    if (side < 0) return;
    reach(i + 1, 1, 1, side ? 'from' : 'to');
    if (!side) reach(i - 1, -1, 2, 'from');
  });
  return out;
}

/** "glucose to pyruvate" against "pyruvate to glucose": one end moved each way. */
function swapsEnds(want: readonly string[], have: readonly string[]): boolean {
  // A line or distance is the same from either end.
  if (want.some((w) => /^(?:line|segment|distance|length|between)$/.test(w))) return false;
  // What connects A to B connects B to A.
  if (!want.includes('from') && want.some((w) => /^(?:connect|attach|join|link|bond)/.test(w))) return false;
  const ends = endpoints(have);
  const moved = [...endpoints(want)].filter(([word, role]) => role && ends.get(word) && ends.get(word) !== role).map(([, role]) => role);
  return new Set(moved).size === 2;
}

/** "A is more than B" against "B is … than A": the words that changed sides, or null. */
function swappedInComparison(want: readonly string[], have: readonly string[]): Set<string> | null {
  const around = (words: readonly string[]) => {
    const at = words.indexOf('than');
    const stems = words.map(stemOf);
    const before = new Set(stems.slice(0, Math.max(at, 0)));
    const after = new Set(at < 0 ? [] : stems.slice(at + 1));
    return [new Set([...before].filter((w) => !after.has(w))), new Set([...after].filter((w) => !before.has(w)))] as const;
  };
  const [wantBefore, wantAfter] = around(want);
  const [haveBefore, haveAfter] = around(have);
  const later = [...wantBefore].filter((w) => haveAfter.has(w));
  const earlier = [...wantAfter].filter((w) => haveBefore.has(w));
  return later.length && earlier.length ? new Set([...later, ...earlier]) : null;
}

/**
 * A small, exact grammar for common reciprocal relations. Unlike token overlap,
 * every role and any shared context must match; an extra clause or changed
 * number cannot be excused just because the endpoints changed places.
 */
export function reciprocalDefinition(expected: string, submitted: string): boolean | undefined {
  const surface = (s: string) => s.trim().replace(/\s+/g, ' ').replace(/[.]$/, '').toLowerCase();
  const words = "[\\p{L}\\p{N}]+(?: [\\p{L}\\p{N}]+){0,5}?";
  // Keep the subject/object grammar deliberately small: no embedded clauses,
  // conjunctions, negation or qualifiers that might change the relationship.
  const noun = (s: string) => {
    const head = s.replace(/^(?:the|a|an) /, '');
    return head && !/\b(?:not|no|never|without|cannot|only|unless|if|when|while|where|because|but|and|or|to|from|before|after|during|in|of|by|with|than|occurs?|occurred|happens?|happened|attracts?|repels?|separates?|transfers?|receives?)\b/.test(head)
      ? head : null;
  };
  const context = '( (?:during|in|of) ' + words + ')?';
  const parse = (text: string): string[] | null => {
    const value = surface(text);
    // Require a whole single relation and preserve contextual text verbatim.
    let m = new RegExp('^(' + words + ') (occurs?|occurred|happens?|happened) (before|after) (' + words + ')' + context + '$', 'u').exec(value);
    if (m) {
      const a = noun(m[1]!), b = noun(m[4]!);
      if (a && b && a !== b) return ['time', m[2]!, ...(m[3] === 'before' ? [a,b] : [b,a]), m[5] ?? ''];
    }
    m = new RegExp('^(' + words + ') (attracts?|repels?) (' + words + ')' + context + '$', 'u').exec(value);
    if (m) {
      const a = noun(m[1]!), b = noun(m[3]!);
      const physical = (v: string) => /^(?:positive|negative|opposite|like|unlike|north|south) (?:charges?|poles?)$/.test(v);
      if (a && b && a !== b && physical(a) && physical(b)) return ['symmetric', m[2]!.replace(/s$/, ''), ...[a,b].sort(), m[4] ?? ''];
    }
    m = new RegExp('^(' + words + ') separates? (' + words + ') from (' + words + ')' + context + '$', 'u').exec(value);
    if (m) {
      const subject = noun(m[1]!), a = noun(m[2]!), b = noun(m[3]!);
      if (subject && a && b && [a,b].sort().join(' ') === 'inside outside') return ['separate', subject, ...[a,b].sort(), m[4] ?? ''];
    }
    m = new RegExp('^(' + words + ') (transfers?|receives?) (' + words + ') (to|from) (' + words + ')' + context + '$', 'u').exec(value);
    if (m) {
      const a = noun(m[1]!), object = noun(m[3]!), b = noun(m[5]!);
      if (a && object && b && a !== b) {
        if (/^transfer/.test(m[2]!) && m[4] === 'to') return ['transfer', a, object, b, m[6] ?? ''];
        if (/^receive/.test(m[2]!) && m[4] === 'from') return ['transfer', b, object, a, m[6] ?? ''];
      }
    }
    return null;
  };
  const want = parse(expected), have = parse(submitted);
  if (!want || !have || want[0] !== have[0]) return undefined;
  if (want.length === have.length && want.every((word, i) => word === have[i])) return true;
  // The exact same temporal endpoints in the opposite order are a reversal,
  // even if the alignment heuristic finds the same words in another order.
  if (want[0] === 'time' && want[1] === have[1] && want[2] === have[3] && want[3] === have[2] && want[4] === have[4]) return false;
  return undefined;
}

/** True when the submission swaps a directional word, a negation, an endpoint or a number of the expected definition. */
export function contradictsDefinition(expected: string, submitted: string): boolean {
  const want = tokensOf(expected).slice(0, MAX_ALIGNED);
  const have = tokensOf(submitted).slice(0, MAX_ALIGNED);
  const negated = (words: readonly string[]) => words.some((w) => NEGATIONS.has(w) || w.endsWith("n't"));
  if (negated(want) !== negated(have)) return true;
  if (swapsEnds(want, have)) return true;

  // The same clauses starting from another one: "A when B" told as "when B, A".
  const run = (words: readonly string[]) => ` ${words.filter((w) => w !== ',').map(stemOf).join(' ')} `;
  if (run(want).length === run(have).length && (run(want).trimEnd() + run(want)).includes(run(have))) return false;

  const crossed = swappedInComparison(want, have);
  if (crossed) {
    // "A is greater than B" is "B is less than A", and is not "B is greater than A".
    const comparator = (words: readonly string[]) => {
      const at = words.indexOf('than');
      if (words.includes('than', at + 1)) return undefined;
      return words.slice(0, at).filter((w) => !crossed.has(stemOf(w)) && OPPOSITES.some((pair) => sideOf(w, pair) >= 0)).at(-1);
    };
    const [a, b] = [comparator(want), comparator(have)];
    if (a && b) return !opposed(a, b);
  } else {
    const only = (words: readonly string[], pair: Sides, side: number) => words.some((w) => sideOf(w, pair) === side) && !words.some((w) => sideOf(w, pair) === 1 - side);
    if (REVERSALS.some((pair) => [0, 1].some((side) => only(want, pair, side) && only(have, pair, 1 - side)))) return true;
  }

  const pairs = flippedPairs(want, have);
  const isDirection = (word: string | undefined) => word !== undefined && sideOf(word, DIRECTIONS) >= 0;
  /** The word a from/to belongs to, past "away" and "out". */
  const governor = (words: readonly string[], at: number) => {
    let i = at - 1;
    while (isDirection(words[i])) i -= 1;
    return words[i] ?? '';
  };
  const segmentEnd = (at: number) => {
    const next = want.findIndex((w, i) => i > at && isDirection(w));
    return next < 0 ? want.length : next;
  };
  const cancelled = new Set<number>();
  for (const [i, j] of pairs) {
    if (!isDirection(want[i])) continue;
    // "protection from" and "immunity to" differ in the noun, not the direction; "different to" is "different from".
    const noun = governor(want, i);
    if (!sameWord(noun, governor(have, j)) || /^differ/.test(noun)) cancelled.add(i);
    // "from a high area to a low one" is "to a low area from a high one".
    const inside = pairs.filter(([k]) => k > i && k < segmentEnd(i));
    if (inside.length) for (const k of [i, ...inside.map(([k]) => k)]) cancelled.add(k);
  }
  // "Insulin lowers it and glucagon raises it" told glucagon first, or "one carbon bonded to four hydrogen"
  // told hydrogen first: each word is still next to its own neighbour.
  const beside = (words: readonly string[], word: string, neighbour: string | undefined, step: 1 | -1) =>
    words.some((w, i) => matches(w, word) && sameWord(words[i + step] ?? '', neighbour ?? ''));
  for (const [i, j] of pairs) for (const step of [-1, 1] as const) {
    const [a, b, nextA, nextB] = [want[i] as string, have[j] as string, want[i + step], have[j + step]];
    if (nextA && nextB && !sameWord(nextA, nextB) && beside(have, a, nextA, step) && beside(want, b, nextB, step)) cancelled.add(i);
  }
  const flipped = pairs.some(([i]) => !cancelled.has(i) && !crossed?.has(stemOf(want[i] as string)));
  return crossed ? !flipped : flipped;
}

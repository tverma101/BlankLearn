import type { NormalizationProfile } from './types.js';
import { hasChargeFormulaContext } from './chemistry.js';

/**
 * Canonical answer normalization for BlankLearn grading.
 *
 * `normalizeAnswer` is a pure, deterministic string canonicalization. Typo
 * tolerance is deliberately NOT baked into the normalized string (there is no
 * dictionary to canonicalize a typo toward); it is a matching predicate used
 * by `answersMatch` / the grader on top of normalized forms.
 */

export type ResolvedNormalizationProfile = {
  caseFold: boolean;
  stripDiacritics: boolean;
  stripTrailingPunctuation: boolean;
  numericEquivalence: boolean;
  unitSpacingEquivalence: boolean;
  chemistryEquivalence: boolean;
  typoTolerance: 'none' | 'conservative';
};

/**
 * Defaults applied when a profile field is omitted:
 * - case folding, trailing-punctuation stripping, numeric equivalence, unit
 *   spacing, and chemistry equivalence are ON, so plain grading treats
 *   `1,000` = `1000` = `1.0`, `300°C` = `300 °C`, and `H₂O` = `H2O`.
 * - operator spacing and common multiplication spellings are canonicalized,
 *   so `x + 1` = `x+1` and `2 × 3` = `2 * 3` = `2·3`.
 * - diacritic stripping is OFF (accents can be meaningful) unless opted in.
 * - typo tolerance is 'none' unless explicitly configured as 'conservative'.
 */
export const DEFAULT_NORMALIZATION_PROFILE: ResolvedNormalizationProfile = {
  caseFold: true,
  stripDiacritics: false,
  stripTrailingPunctuation: true,
  numericEquivalence: true,
  unitSpacingEquivalence: true,
  chemistryEquivalence: true,
  typoTolerance: 'none',
};

export function resolveNormalizationProfile(
  profile?: NormalizationProfile | null,
): ResolvedNormalizationProfile {
  return {
    caseFold: profile?.caseFold ?? DEFAULT_NORMALIZATION_PROFILE.caseFold,
    stripDiacritics:
      profile?.stripDiacritics ?? DEFAULT_NORMALIZATION_PROFILE.stripDiacritics,
    stripTrailingPunctuation:
      profile?.stripTrailingPunctuation ??
      DEFAULT_NORMALIZATION_PROFILE.stripTrailingPunctuation,
    numericEquivalence:
      profile?.numericEquivalence ??
      DEFAULT_NORMALIZATION_PROFILE.numericEquivalence,
    unitSpacingEquivalence:
      profile?.unitSpacingEquivalence ??
      DEFAULT_NORMALIZATION_PROFILE.unitSpacingEquivalence,
    chemistryEquivalence:
      profile?.chemistryEquivalence ??
      DEFAULT_NORMALIZATION_PROFILE.chemistryEquivalence,
    typoTolerance:
      profile?.typoTolerance === 'conservative' ? 'conservative' : 'none',
  };
}

// --- Unicode sub/superscripts -------------------------------------------------
// Verified against Unicode compatibility decompositions (NFKC). When
// chemistry equivalence is enabled these flatten to plain ASCII
// (`H₂O` -> `H2O`, `x²` -> `x2`, `NAD⁺` -> `NAD+`). When it is disabled they
// become explicit markers (`h_2o`, `x^2`) so subscript/superscript position
// stays distinct from plain text instead of being destroyed by NFKC.

const SUBSCRIPT_CHARS: Record<string, string> = {
  '\u2080': '0', '\u2081': '1', '\u2082': '2', '\u2083': '3', '\u2084': '4',
  '\u2085': '5', '\u2086': '6', '\u2087': '7', '\u2088': '8', '\u2089': '9',
  '\u208A': '+', '\u208B': '-', '\u208C': '=', '\u208D': '(', '\u208E': ')',
  '\u2090': 'a', '\u2091': 'e', '\u2092': 'o', '\u2093': 'x', '\u2095': 'h',
  '\u2096': 'k', '\u2097': 'l', '\u2098': 'm', '\u2099': 'n', '\u209A': 'p',
  '\u209B': 's', '\u209C': 't', '\u1D62': 'i', '\u1D63': 'r',
};

const SUPERSCRIPT_CHARS: Record<string, string> = {
  '\u2070': '0', '\u00B9': '1', '\u00B2': '2', '\u00B3': '3', '\u2074': '4',
  '\u2075': '5', '\u2076': '6', '\u2077': '7', '\u2078': '8', '\u2079': '9',
  '\u207A': '+', '\u207B': '-', '\u207C': '=', '\u207D': '(', '\u207E': ')',
  '\u2071': 'i', '\u207F': 'n',
  '\u1D43': 'a', '\u1D47': 'b', '\u1D9C': 'c', '\u1D48': 'd', '\u1D49': 'e',
  '\u1DA0': 'f', '\u1D4D': 'g', '\u02B0': 'h', '\u02B2': 'j', '\u1D4F': 'k',
  '\u02E1': 'l', '\u1D50': 'm', '\u1D52': 'o', '\u1D56': 'p', '\u02B3': 'r',
  '\u02E2': 's', '\u1D57': 't', '\u1D5B': 'v', '\u02B7': 'w', '\u02E3': 'x',
  '\u02B8': 'y', '\u1DBB': 'z',
};

/** Marks where a superscript was, while its base is still to be looked at. */
const SUPERSCRIPT_MARK = '\uE000';

function convertSuperSubscripts(text: string, chemistryEquivalence: boolean, supMark: string): string {
  let out = '';
  let run: 'sub' | 'sup' | '' = '';
  for (const ch of text) {
    const sub = SUBSCRIPT_CHARS[ch];
    if (sub !== undefined) {
      if (chemistryEquivalence) {
        out += sub;
        run = '';
      } else {
        if (run !== 'sub') {
          out += '_';
          run = 'sub';
        }
        out += sub;
      }
      continue;
    }
    const sup = SUPERSCRIPT_CHARS[ch];
    if (sup !== undefined) {
      if (run !== 'sup') {
        out += supMark;
        run = 'sup';
      }
      out += sup;
      continue;
    }
    run = '';
    out += ch;
  }
  return out;
}

function convertHtmlSubSup(text: string, chemistryEquivalence: boolean, supMark: string): string {
  return text
    .replace(/<sub\b[^>]*>([\s\S]*?)<\/sub>/gi, (_m, content: string) =>
      chemistryEquivalence ? content : `_${content}`,
    )
    .replace(/<sup\b[^>]*>([\s\S]*?)<\/sup>/gi, (_m, content: string) => supMark + content);
}

// --- Simple LaTeX wrappers ----------------------------------------------------

const TEXT_COMMANDS = new Set([
  'text',
  'mathrm',
  'mathbf',
  'textbf',
  'textit',
  'operatorname',
  'textnormal',
  'mbox',
  'ce',
]);

const GREEK_COMMANDS: Record<string, string> = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε',
  varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ',
  iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ',
  omicron: 'ο', pi: 'π', rho: 'ρ', varrho: 'ρ', sigma: 'σ', tau: 'τ',
  upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};

const GREEK_COMMAND_RE = new RegExp(
  `\\\\(${Object.keys(GREEK_COMMANDS)
    .sort((a, b) => b.length - a.length)
    .join('|')})\\b`,
  'g',
);

/** Unwrap `\text{...}` / `\mathrm{...}` / `\ce{...}` style commands, keeping the inner text. */
function unwrapTextCommands(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\\') {
      const match = /^\\([A-Za-z]+)/.exec(text.slice(i));
      if (match && TEXT_COMMANDS.has(match[1] as string)) {
        let j = i + match[0].length;
        while (j < text.length && /\s/.test(text[j] as string)) j += 1;
        if (text[j] === '{') {
          let depth = 0;
          let k = j;
          for (; k < text.length; k += 1) {
            const c = text[k] as string;
            if (c === '\\') {
              k += 1;
              continue;
            }
            if (c === '{') depth += 1;
            else if (c === '}') {
              depth -= 1;
              if (depth === 0) break;
            }
          }
          if (depth === 0 && k < text.length) {
            out += text.slice(j + 1, k);
            i = k + 1;
            continue;
          }
        }
      }
    }
    out += text[i];
    i += 1;
  }
  return out;
}

function stripOuterMathDelimiters(text: string): string {
  let t = text.trim();
  for (;;) {
    if (t.length > 4 && t.startsWith('$$') && t.endsWith('$$')) {
      t = t.slice(2, -2).trim();
      continue;
    }
    if (t.length >= 3 && t.startsWith('$') && t.endsWith('$')) {
      t = t.slice(1, -1).trim();
      continue;
    }
    if (t.length > 4 && t.startsWith('\\(') && t.endsWith('\\)')) {
      t = t.slice(2, -2).trim();
      continue;
    }
    if (t.length > 4 && t.startsWith('\\[') && t.endsWith('\\]')) {
      t = t.slice(2, -2).trim();
      continue;
    }
    return t;
  }
}

function processLatex(text: string, chemistryEquivalence: boolean, supMark: string): string {
  let t = stripOuterMathDelimiters(text);

  if (chemistryEquivalence) {
    // Students rarely type math delimiters; drop them wherever they appear.
    t = t.replace(/\$/g, '');
    t = t.replace(/\\[()\[\]]/g, '');
  } else {
    t = t
      .replace(/\\\(([\s\S]*?)\\\)/g, '$1')
      .replace(/\\\[([\s\S]*?)\\\]/g, '$1');
  }

  t = t.replace(/\\left\b|\\right\b/g, '');

  for (let n = 0; n < 3; n += 1) {
    const unwrapped = unwrapTextCommands(t);
    if (unwrapped === t) break;
    t = unwrapped;
  }

  if (chemistryEquivalence) {
    t = t.replace(
      /\\d?frac\{([^{}]*)\}\{([^{}]*)\}/g,
      (_m, num: string, den: string) => `${num}/${den}`,
    );
    t = t.replace(GREEK_COMMAND_RE, (_m, name: string) =>
      GREEK_COMMANDS[name] ?? name,
    );
  }

  // Escaped punctuation such as \% or \$ denotes the literal character.
  // The full ASCII punctuation range also covers Markdown escapes that end
  // up inside source answers ("ATP \| energy" in a table cell): the learner
  // types the bare character, never the backslash.
  t = t.replace(/\\([ !-/:-@\[-`{-~])/g, '$1');

  // LaTeX sub/superscripts: flatten under chemistry equivalence, otherwise
  // keep an explicit _ / ^ marker (group form `_{23}` == single form `_2_3`
  // is intentionally not unified beyond the group itself collapsing).
  t = t.replace(/_\{([^{}]*)\}/g, (_m, content: string) =>
    chemistryEquivalence ? content : `_${content}`,
  );
  t = t.replace(/\^\{([^{}]*)\}/g, (_m, content: string) => supMark + content);
  t = t.replace(/_([A-Za-z0-9])/g, (_m, content: string) =>
    chemistryEquivalence ? content : `_${content}`,
  );
  t = t.replace(/\^([A-Za-z0-9+\-])/g, (_m, content: string) => supMark + content);

  // Remaining braces are grouping only.
  t = t.replace(/[{}]/g, '');
  return t;
}

// --- Case folding / diacritics -------------------------------------------------

const CASE_FOLD_SPECIALS: Record<string, string> = {
  '\u00DF': 'ss', // ß -> ss (full case folding)
  '\u1E9E': 'ss', // ẞ -> ss
  '\u03C2': '\u03C3', // final sigma ς -> σ
  '\u0130': 'i\u0307', // İ -> i + combining dot above
};

function caseFold(text: string): string {
  let out = '';
  for (const ch of text) {
    out += CASE_FOLD_SPECIALS[ch] ?? ch;
  }
  // toLowerCase is context-sensitive for word-final Sigma (Σ -> ς); fold the
  // result again so both sigma forms share one canonical code point.
  return out.toLowerCase().replace(/\u03C2/g, '\u03C3');
}

function stripDiacriticMarks(text: string): string {
  // NFD + drop combining marks. Letters that do not decompose (ø, æ, ł, đ)
  // are intentionally preserved; this is diacritic stripping, not transliteration.
  return text.normalize('NFD').replace(/\p{Mn}/gu, '').normalize('NFC');
}

// --- Edge punctuation ----------------------------------------------------------

function isStrippableEdgePunctuation(ch: string): boolean {
  if (ch === '%' || ch === '°') return false;
  return /\p{P}/u.test(ch) || ch === '`' || ch === '~' || ch === '^';
}

const LEADING_STRIP_CHARS = new Set([
  '"', "'", '\u2018', '\u2019', '\u201C', '\u201D', '\u00AB', '\u2039',
  '(', '[', '{', '`',
]);

/** Trailing marks that are part of the answer: `C#`, and a factorial (`5!`, `n!`, `(n-1)!`) rather than an exclamation (`H2O!`, `1945!`). */
function endsInNotation(text: string): boolean {
  if (text.endsWith('#')) return /[\p{L}\p{N}]#$/u.test(text);
  return text.endsWith('!') && !/\s/u.test(text) && /(?:(?:^|[^\p{L}\p{N}.,])\d{1,3}|(?:^|[^\p{L}])[kmnrx]|[\p{N}+\-*/][^()]*\))!$/u.test(text);
}

function stripTrailingPunctuation(text: string, keepNotation: boolean): string {
  let t = text;
  for (let iter = 0; iter < 64; iter += 1) {
    const before = t;
    t = t.replace(/\s+$/u, '');
    if (keepNotation) {
      t = t.replace(/^(\p{L}|\d+)\s+(?=[#!]$)/u, '$1');
      if (endsInNotation(t)) break;
    }
    const chars = [...t];
    const last = chars[chars.length - 1];
    if (last !== undefined && chars.length > 1 && isStrippableEdgePunctuation(last)) {
      t = chars.slice(0, -1).join('');
    }
    if (t === before) break;
  }
  return t;
}

function stripLeadingQuotesBrackets(text: string): string {
  let t = text;
  for (let iter = 0; iter < 64; iter += 1) {
    const trimmed = t.replace(/^\s+/u, '');
    const chars = [...trimmed];
    const first = chars[0];
    if (first !== undefined && chars.length > 1 && LEADING_STRIP_CHARS.has(first)) {
      t = chars.slice(1).join('');
      continue;
    }
    return trimmed;
  }
  return t;
}

// --- Numeric equivalence --------------------------------------------------------

const NUMBER_TOKEN_RE =
  /(?<![\p{L}\p{N}_,.])(?:[+-]?(?:\d{1,3}(?:[,_]\d{3})+|\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?![\d]|[.,]\d|_\d)/gu;

/** Zero code points of the common decimal-digit blocks (each block is ten
 * consecutive digits). Arabic-Indic digits in a source answer are the same
 * value as the Western digits a learner types; NFKC does not fold them. */
const DECIMAL_DIGIT_ZEROES = [
  0x0660, 0x06f0, 0x07c0, 0x0966, 0x09e6, 0x0a66, 0x0ae6, 0x0b66, 0x0be6,
  0x0c66, 0x0ce6, 0x0d66, 0x0de6, 0x0e50, 0x0ed0, 0x0f20, 0x1040, 0x1090,
  0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90, 0x1b50, 0x1bb0, 0x1c40,
  0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0, 0xa9f0, 0xaa50, 0xabf0, 0x11066,
  0x110f0, 0x11136, 0x111d0, 0x112f0, 0x11450, 0x114d0, 0x11650, 0x116c0,
  0x11730, 0x118e0, 0x11950, 0x16a60, 0x16ac0, 0x16b50, 0x1e140, 0x1e2f0,
];
const NON_LATIN_DIGIT_RE = new RegExp(
  DECIMAL_DIGIT_ZEROES.map((zero) => `[${String.fromCodePoint(zero)}-${String.fromCodePoint(zero + 9)}]`).join('|'),
  'gu',
);

function foldDecimalDigits(text: string): string {
  return text.replace(NON_LATIN_DIGIT_RE, (ch) => {
    const cp = ch.codePointAt(0) as number;
    const zero = DECIMAL_DIGIT_ZEROES.find((start) => cp >= start && cp <= start + 9);
    return zero === undefined ? ch : String(cp - zero);
  });
}

/**
 * Canonical decimal string for a matched number token, computed with string
 * arithmetic (no floating point): `1,000`, `1000`, `1.0`, `1e3` -> `1000`;
 * `+007` -> `7`; `-0.0` -> `0`; `.5` -> `0.5`; `1.50` -> `1.5`.
 * Values whose digits would be longer than 1000 characters stay in a
 * canonical coefficient-exponent form (`25e1000`), so huge and tiny values
 * never collapse to `Infinity` or `0` through floating point and equivalent
 * forms still compare equal.
 */
function canonicalDecimal(raw: string): string {
  let text = raw.replace(/[,_]/g, '');
  let negative = false;
  if (text.startsWith('+')) {
    text = text.slice(1);
  } else if (text.startsWith('-')) {
    negative = true;
    text = text.slice(1);
  }

  const eIndex = text.search(/[eE]/);
  const mantissa = eIndex >= 0 ? text.slice(0, eIndex) : text;
  const exponentText = eIndex >= 0 ? text.slice(eIndex + 1) : '';
  const exponent = exponentText ? Number.parseInt(exponentText, 10) : 0;
  const dot = mantissa.indexOf('.');
  const intPart = dot >= 0 ? mantissa.slice(0, dot) : mantissa;
  const fracPart = dot >= 0 ? mantissa.slice(dot + 1) : '';
  const concat = intPart + fracPart;
  const digits = concat.replace(/^0+/, '');
  if (digits === '') return '0';
  const sign = negative ? '-' : '';
  const core = digits.replace(/0+$/, '');
  const leading = concat.length - digits.length;
  // Past Number's exact integer range, do the exponent sum with BigInt so
  // equivalent spellings of the same huge power still match.
  if (!Number.isFinite(exponent) || Math.abs(exponent) > 1_000_000) {
    const shift = intPart.length - leading - core.length;
    return `${sign}${core}e${BigInt(exponentText) + BigInt(shift)}`;
  }
  const decimalPos = intPart.length + exponent - leading;
  if (Math.abs(decimalPos) > 999) {
    return `${sign}${core}e${decimalPos - core.length}`;
  }

  let result: string;
  if (decimalPos <= 0) {
    result = `0.${'0'.repeat(-decimalPos)}${digits}`;
  } else if (decimalPos >= digits.length) {
    result = digits + '0'.repeat(decimalPos - digits.length);
  } else {
    result = `${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
  }
  if (result.includes('.')) {
    result = result.replace(/0+$/, '').replace(/\.$/, '');
  }
  return negative ? `-${result}` : result;
}

// --- Unit spacing ---------------------------------------------------------------
// Insert a single space between a standalone number and a directly attached
// unit (`300°C` -> `300 °c`, `100cm` -> `100 cm`, `50%` -> `50 %`). Numbers
// preceded by a letter are excluded, so chemistry formulas (`H2O`, `CO2`)
// are untouched. Scientific-notation exponents are part of the number token,
// so `1e3` is never split.

const UNIT_BOUNDARY_RE =
  /(?<![\p{L}\p{N}_,.])([+-]?(?:\d{1,3}(?:[,_]\d{3})+|\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?![eE][+-]?\d)(?=[\p{L}°%])/gu;

// --- Operator formatting --------------------------------------------------------
// Spacing and common multiplication spellings are formatting, not content:
// `x + 1` == `x+1`, and `2 × 3` == `2 * 3` == `2·3`. The operator itself is
// never dropped, so signs and different expressions stay distinct.

const MULTIPLICATION_SIGN_RE =
  /\\times\b|\\cdot\b|\\ast\b|[\u00D7\u00B7\u22C5\u2219\u2217\u2715\u2716]/gu;
const OPERATOR_SPACING_RE = /\s*([+\-*/=^\u2212])\s*/gu;

function normalizeOperatorFormatting(text: string): string {
  let t = text.replace(MULTIPLICATION_SIGN_RE, '*');
  // Strip spacing next to every operator, including unary and adjacent ones:
  // `x - -1` and `x--1` both canonicalize to `x--1`. The operator itself is
  // never removed, so a sign or a different expression stays distinct.
  t = t.replace(OPERATOR_SPACING_RE, '$1');
  return t;
}

// --- Public normalization -------------------------------------------------------

/**
 * Bounded memo for `normalizeAnswer`: study builders and graders normalize
 * the same card texts many times per call (distractor pools, other-answer
 * variants), and the result depends only on the input and the resolved
 * profile. Pure memoization: outputs are unchanged. Both the entry count and
 * the text length are capped, so long pasted answers can't fill a long-lived
 * worker's memory.
 */
const normalizeAnswerCache = new Map<string, string>();
const NORMALIZE_ANSWER_CACHE_LIMIT = 8192;
const NORMALIZE_ANSWER_CACHE_MAX_LENGTH = 256;

export function normalizeAnswer(value: string, profile?: NormalizationProfile): string {
  return cachedNormalize(value, profile, false);
}

/**
 * The form typed answers are graded in: `normalizeAnswer`, plus the notation
 * it folds away that makes a different answer. A number's exponent stays
 * (`10³` is `10^3`, not `103`), and so do the marks in `C#` and `5!`. Formula
 * and variable positions still fold (`H₂O` = `H2O`, `x²` = `x2`).
 *
 * `normalizeAnswer` itself must not change for this: it decides which cards a
 * set has, and a card that drops out loses its review history.
 */
export function normalizeTypedAnswer(value: string, profile?: NormalizationProfile): string {
  return cachedNormalize(value, profile, true);
}

function cachedNormalize(value: string, profile: NormalizationProfile | undefined, keepNotation: boolean): string {
  const opts = resolveNormalizationProfile(profile);
  if (typeof value !== 'string' || value.length > NORMALIZE_ANSWER_CACHE_MAX_LENGTH) return normalizeAnswerUncached(value, opts, keepNotation);
  const cacheKey = `${opts.caseFold ? 1 : 0}${opts.stripDiacritics ? 1 : 0}${opts.stripTrailingPunctuation ? 1 : 0}${opts.numericEquivalence ? 1 : 0}${opts.unitSpacingEquivalence ? 1 : 0}${opts.chemistryEquivalence ? 1 : 0}${keepNotation ? 1 : 0}:${opts.typoTolerance}\u0000${value}`;
  const cached = normalizeAnswerCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const result = normalizeAnswerUncached(value, opts, keepNotation);
  if (normalizeAnswerCache.size >= NORMALIZE_ANSWER_CACHE_LIMIT) normalizeAnswerCache.clear();
  normalizeAnswerCache.set(cacheKey, result);
  return result;
}

function normalizeAnswerUncached(value: string, opts: ResolvedNormalizationProfile, keepNotation: boolean): string {
  const raw: unknown = value;
  let s = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);

  // Sub/superscript handling must precede NFKC, which would otherwise
  // silently flatten them even when chemistry equivalence is disabled.
  const supMark = !opts.chemistryEquivalence ? '^' : keepNotation ? SUPERSCRIPT_MARK : '';
  if (keepNotation) s = s.replace(/(?<=\d\s*)\^\s*\(\s*([+\-\u2212]?[\p{L}\d]+)\s*\)/gu, '^{$1}');
  s = convertSuperSubscripts(s, opts.chemistryEquivalence, supMark);
  s = convertHtmlSubSup(s, opts.chemistryEquivalence, supMark);
  // Before LaTeX flattening, so `x ^ 2` follows the same superscript path as
  // `x^2`; again after NFKC to catch full-width operators.
  s = normalizeOperatorFormatting(s);
  s = processLatex(s, opts.chemistryEquivalence, supMark);

  s = s.normalize('NFKC');
  s = normalizeOperatorFormatting(s);
  // Zero-width space is never meaningful in a typed answer. ZWJ is kept:
  // it is load-bearing in emoji sequences.
  s = s.replace(/\u200B/g, '');
  // Pasted notes carry typographic apostrophes and quotes; learners type
  // the straight characters. Fold the curly forms onto them (the character
  // itself is kept, so "Newton's" never collapses to "Newtons").
  s = s.replace(/[\u2018\u2019\u201A\u201B\u2032\u02BC]/g, "'");
  s = s.replace(/[\u201C\u201D\u201E\u00AB\u00BB]/g, '"');
  // Typographic dashes (en dash in ranges, em dash in compounds) are the
  // same character to a learner typing a hyphen-minus; the digits and words
  // around it still decide equality.
  s = s.replace(/[\u2010-\u2015]/g, '-');

  if (supMark === SUPERSCRIPT_MARK) {
    // `6.02 x 10^23`: before a power of ten, x between digits is a times sign.
    s = s.replace(/(?<=\d)\s*x\s*(?=10\uE000)/giu, '*');
    // Only a standalone number has an exponent to lose. `SO₄²⁻`, `x²` and the
    // ordinal `1ˢᵗ` flatten as they always have.
    s = s
      .replace(/(?<=(?<![\p{L}\p{N}_.,)\]])\d[\d.,]*)\uE000(?=[+\-\u2212]?(?:\d|[nxk](?!\p{L})))/giu, '^')
      .replace(/\uE000/g, '');
  }

  if (opts.stripDiacritics) {
    s = stripDiacriticMarks(s);
  } else {
    s = s.normalize('NFC');
  }

  if (opts.caseFold) {
    s = caseFold(s);
  }

  s = s.replace(/\s+/gu, ' ').trim();

  if (opts.stripTrailingPunctuation) {
    s = stripLeadingQuotesBrackets(s);
    s = stripTrailingPunctuation(s, keepNotation);
    s = s.replace(/\s+/gu, ' ').trim();
  }

  if (opts.numericEquivalence) {
    s = s.replace(/\u2212/g, '-');
    s = foldDecimalDigits(s);
    s = s.replace(NUMBER_TOKEN_RE, (token) => canonicalDecimal(token));
    // The symbol and the word are the same unit ("50%" == "50 percent");
    // unit spacing below then canonicalises the gap either way.
    s = s.replace(/\bpercent\b/gi, '%').replace(/\s+%/g, '%');
  }

  if (opts.unitSpacingEquivalence) {
    s = s.replace(UNIT_BOUNDARY_RE, '$1 ');
    s = s.replace(/\s+/gu, ' ').trim();
  }

  return s;
}

const CHARGE_POSSIBLE_RE = /[+−⁺⁻-]/u;
const CHARGE_SURFACE_STRIP_RE = /\*\*|__|`|\$/g;
const CHARGE_TRAILING_STOP_RE = /[.!?,;:]+$/u;
const EXPLICIT_CHARGE_RE = /[⁺⁻−]$/u;
const TEX_CHARGE_RE = /\^\{?\d*[+−-]\}?$/u;
const MAY_END_WITH_SIGN_RE = /[+−⁺⁻₊₋＋－\u2010-\u2015-][}\])\\"'`*_$\s.!?,;:]*$/u;

/** Common ions whose letters alone could be an acronym or a word; the ASCII minus is their charge. */
const LETTER_ANION_RE = /^(?:F|H|I|OH|CN|SCN)-$/;

/** `Cl-`, `Na+`, `OH-`: an ASCII sign that is a charge, not punctuation. */
function endsInAsciiCharge(surface: string): boolean {
  const token = surface.normalize('NFKC');
  return /[+-]$/u.test(surface) && (hasChargeFormulaContext(token.replace(/[+-]$/u, '')) || LETTER_ANION_RE.test(token));
}

function chargeSurface(value: string): string {
  return value.trim().replace(CHARGE_SURFACE_STRIP_RE, '').replace(CHARGE_TRAILING_STOP_RE, '');
}

function isExplicitlyCharged(surface: string): boolean {
  return EXPLICIT_CHARGE_RE.test(surface) || TEX_CHARGE_RE.test(surface);
}

function canonicalChargeForm(value: string, profile?: NormalizationProfile): string {
  const opts = resolveNormalizationProfile(profile);
  const text = normalizeAnswer(value.replace(/`/g, ''), { ...profile, stripTrailingPunctuation: false });
  // Sentence stops may follow a charge; the charge itself is never stripped.
  return opts.stripTrailingPunctuation ? text.replace(CHARGE_TRAILING_STOP_RE, '') : text;
}

/**
 * Classify a single answer or submission for terminal-charge matching, sharing
 * the exact rules of `terminalChargeMatch` so an O(1) conflict index stays in
 * lockstep with direct comparisons.
 */
export function terminalChargeKey(
  value: string,
  profile?: NormalizationProfile,
): {
  hasSpace: boolean;
  targetCharged: boolean;
  responseCharged: boolean;
  canonicalSign: string | null;
} {
  const surface = chargeSurface(value);
  const hasSpace = /\s/u.test(surface);
  const responseCharged = isExplicitlyCharged(surface);
  const targetCharged =
    !hasSpace &&
    (responseCharged || endsInAsciiCharge(surface));
  if (!targetCharged && !responseCharged && !MAY_END_WITH_SIGN_RE.test(value)) {
    return { hasSpace, targetCharged, responseCharged, canonicalSign: null };
  }
  const canonical = canonicalChargeForm(value, profile);
  return {
    hasSpace,
    targetCharged,
    responseCharged,
    canonicalSign: /[+-]$/u.test(canonical) ? canonical : null,
  };
}

/**
 * Typed grading guard, separate from the shared normalization/card identity
 * contract. The normalizer ignores a trailing hyphen as sentence punctuation,
 * but an explicitly written ion (Cl⁻ or Cl-) must keep its terminal charge.
 * Case-insensitive typed notation, superscripts, and sentence punctuation
 * remain accepted; ordinary trailing hyphens on unnotated words are unchanged.
 */
export function terminalChargeMatch(expected: string, submitted: string, profile?: NormalizationProfile): boolean | null {
  if (!CHARGE_POSSIBLE_RE.test(expected) && !CHARGE_POSSIBLE_RE.test(submitted)) return null;
  const a = canonicalChargeForm(expected, profile);
  const b = canonicalChargeForm(submitted, profile);
  if (!/[+-]$/u.test(a) && !/[+-]$/u.test(b)) return null;
  const target = chargeSurface(expected);
  // A charge decides a formula answer (Cl⁻), not a sentence that ends in one:
  // "A substance that donates H⁺" keeps the usual article, typo and
  // paraphrase rules.
  if (/\s/u.test(target)) return null;
  // A target's actual formula + sign is intentional; a response-only ASCII
  // hyphen is ambiguous punctuation even if the neutral target could be an
  // element symbol (e.g. Pa is also the unit pascal). Only explicit charge
  // notation on the learner's response can opt it into charge comparison.
  const targetCharged = isExplicitlyCharged(target) || endsInAsciiCharge(target);
  const responseCharged = isExplicitlyCharged(chargeSurface(submitted));
  return targetCharged || responseCharged ? a === b : null;
}

// --- Typo-tolerant matching (conservative) --------------------------------------

/** Minimum expected-token length for any typo tolerance. Short answers are exact-only. */
export const MIN_TYPO_TOLERANCE_TOKEN_LENGTH = 8;
/** Minimum expected-token length for an edit distance of 2. */
export const LONG_TOKEN_TYPO_TOLERANCE_LENGTH = 12;

/** Levenshtein distance over Unicode code points. */
export function editDistance(a: string, b: string): number {
  const aa = [...a];
  const bb = [...b];
  if (aa.length === 0) return bb.length;
  if (bb.length === 0) return aa.length;

  let prev: number[] = Array.from({ length: bb.length + 1 }, (_v, i) => i);
  let curr: number[] = new Array<number>(bb.length + 1).fill(0);

  for (let i = 1; i <= aa.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= bb.length; j += 1) {
      const cost = aa[i - 1] === bb[j - 1] ? 0 : 1;
      curr[j] = Math.min(
        (curr[j - 1] as number) + 1,
        (prev[j] as number) + 1,
        (prev[j - 1] as number) + cost,
      );
    }
    [prev, curr] = [curr, prev];
  }
  return prev[bb.length] as number;
}

/** Compare code points with one insertion, deletion, substitution, or (when enabled) an adjacent swap. */
export function isSingleEditOrSwap(a: string, b: string, allowSwap = false): boolean {
  let x = [...a];
  let y = [...b];
  if (x.length > y.length) [x, y] = [y, x];
  const longer = y.length - x.length;
  if (longer > 1) return false;
  let i = 0;
  while (i < x.length && x[i] === y[i]) i += 1;
  if (longer) return x.slice(i).every((char, j) => char === y[i + j + 1]);
  if (i === x.length) return true;
  if (allowSwap && x[i] === y[i + 1] && x[i + 1] === y[i]) i += 1;
  return x.slice(i + 1).every((char, j) => char === y[i + j + 1]);
}

/**
 * Conservative typo test on already-normalized strings.
 *
 * Rules (all must hold, per whitespace-separated token):
 * - token counts are equal;
 * - both tokens are letters only (no digits, symbols, or internal punctuation);
 * - expected token has at least 8 code points (short answers never tolerate typos);
 * - first letters are identical;
 * - edit distance is at most 1, or an adjacent transposition for expected tokens of 12+ code points.
 */
export function isConservativeTypoMatch(
  normalizedExpected: string,
  normalizedSubmitted: string,
): boolean {
  if (normalizedExpected === normalizedSubmitted) return true;

  const expectedTokens = normalizedExpected.split(' ').filter((t) => t !== '');
  const submittedTokens = normalizedSubmitted.split(' ').filter((t) => t !== '');
  if (expectedTokens.length === 0 || expectedTokens.length !== submittedTokens.length) {
    return false;
  }

  for (let i = 0; i < expectedTokens.length; i += 1) {
    const expected = expectedTokens[i] as string;
    const submitted = submittedTokens[i] as string;
    if (expected === submitted) continue;

    if (!/^\p{L}+$/u.test(expected) || !/^\p{L}+$/u.test(submitted)) return false;

    const expectedChars = [...expected];
    const submittedChars = [...submitted];
    if (expectedChars.length < MIN_TYPO_TOLERANCE_TOKEN_LENGTH) return false;
    if (expectedChars[0] !== submittedChars[0]) return false;

    if (!isSingleEditOrSwap(expected, submitted, expectedChars.length >= LONG_TOKEN_TYPO_TOLERANCE_LENGTH)) return false;
  }
  return true;
}

/**
 * Full answer equivalence: normalize both sides, compare exactly, and only
 * when the profile opts in with `typoTolerance: 'conservative'` fall back to
 * the conservative typo test. An empty submission never matches.
 */
export function answersMatch(
  expected: string,
  submitted: string,
  profile?: NormalizationProfile,
): boolean {
  const opts = resolveNormalizationProfile(profile);
  const normalizedSubmitted = normalizeTypedAnswer(submitted, profile);
  if (normalizedSubmitted === '') return false;

  const normalizedExpected = normalizeTypedAnswer(expected, profile);
  if (normalizedExpected === normalizedSubmitted) return true;

  if (opts.typoTolerance !== 'conservative') return false;
  return isConservativeTypoMatch(normalizedExpected, normalizedSubmitted);
}

/** Alias for `answersMatch`. */
export const isAnswerCorrect = answersMatch;

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_NORMALIZATION_PROFILE,
  answersMatch,
  editDistance,
  isConservativeTypoMatch,
  isSingleEditOrSwap,
  normalizeAnswer,
  normalizeTypedAnswer,
  resolveNormalizationProfile,
} from '../../src/core/normalize.js';

const SUB2 = '\u2082';
const SUP2 = '\u00B2';
const DEG = '\u00B0';

describe('normalizeAnswer: whitespace, case, NFKC', () => {
  it('trims and collapses whitespace', () => {
    expect(normalizeAnswer('  cellular \t\n  respiration  ')).toBe(
      'cellular respiration',
    );
  });

  it('case-folds by default and preserves case when disabled', () => {
    expect(normalizeAnswer('Photosynthesis')).toBe('photosynthesis');
    expect(normalizeAnswer('Photosynthesis', { caseFold: false })).toBe(
      'Photosynthesis',
    );
  });

  it('applies Unicode NFKC (fullwidth, ligatures)', () => {
    expect(normalizeAnswer('\uFF21\uFF34\uFF30')).toBe('atp');
    expect(normalizeAnswer('\uFB01nal')).toBe('final');
  });

  it('folds special cases (ß, final sigma, dotted capital I)', () => {
    expect(normalizeAnswer('stra\u00DFe')).toBe(normalizeAnswer('STRASSE'));
    expect(normalizeAnswer('\u03A3\u03A3')).toBe(normalizeAnswer('\u03C3\u03C2'));
    expect(normalizeAnswer('\u0130STANBUL')).toBe('i\u0307stanbul');
  });

  it('treats precomposed and combining accents as equal by default', () => {
    expect(normalizeAnswer('caf\u00E9')).toBe(normalizeAnswer('cafe\u0301'));
  });

  it('returns empty string for empty / whitespace-only input', () => {
    expect(normalizeAnswer('')).toBe('');
    expect(normalizeAnswer('   ')).toBe('');
  });

  it('removes zero-width space but keeps emoji ZWJ sequences intact', () => {
    expect(normalizeAnswer('a\u200Bb')).toBe('ab');
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    expect(normalizeAnswer(family)).toBe(family);
  });
});

describe('normalizeAnswer: diacritics', () => {
  it('preserves accents by default', () => {
    expect(normalizeAnswer('caf\u00E9')).toBe('caf\u00E9');
    expect(normalizeAnswer('caf\u00E9')).not.toBe(normalizeAnswer('cafe'));
  });

  it('strips diacritics when configured', () => {
    const profile = { stripDiacritics: true };
    expect(normalizeAnswer('R\u00E9sum\u00E9', profile)).toBe('resume');
    expect(normalizeAnswer('ti\u1EBFng', profile)).toBe('tieng');
    expect(normalizeAnswer('caf\u00E9', profile)).toBe('cafe');
  });

  it('does not transliterate letters without a decomposition (ø)', () => {
    expect(normalizeAnswer('sm\u00F8r', { stripDiacritics: true })).toBe('sm\u00F8r');
  });
});

describe('normalizeAnswer: punctuation', () => {
  it('strips trailing sentence punctuation by default', () => {
    expect(normalizeAnswer('photosynthesis.')).toBe('photosynthesis');
    expect(normalizeAnswer('photosynthesis!')).toBe('photosynthesis');
    expect(normalizeAnswer('word...')).toBe('word');
  });

  it('keeps trailing punctuation when configured off', () => {
    expect(normalizeAnswer('word.', { stripTrailingPunctuation: false })).toBe(
      'word.',
    );
  });

  it('strips surrounding quotes and brackets', () => {
    expect(normalizeAnswer('"word"')).toBe('word');
    expect(normalizeAnswer('(word)')).toBe('word');
  });

  it('preserves internal apostrophes and meaningful trailing symbols', () => {
    expect(normalizeAnswer("cell's")).toBe("cell's");
    expect(normalizeAnswer('NAD+')).toBe('nad+');
    expect(
      normalizeAnswer('50%', { unitSpacingEquivalence: false }),
    ).toBe('50%');
  });
});

describe('normalizeAnswer: numeric equivalence', () => {
  it('equates thousands separators, trailing zeros, and exponents', () => {
    const forms = ['1,000', '1000', '1000.0', '1000.00', '+1000', '1e3', '1_000'];
    expect(normalizeAnswer('1.0')).toBe('1');
    const normalized = forms.map((f) => normalizeAnswer(f));
    for (const n of normalized) expect(n).toBe('1000');
  });

  it('canonicalizes leading zeros, bare fractions, and negative zero', () => {
    expect(normalizeAnswer('007')).toBe('7');
    expect(normalizeAnswer('.5')).toBe('0.5');
    expect(normalizeAnswer('-0.0')).toBe('0');
    expect(normalizeAnswer('1.50')).toBe('1.5');
  });

  it('handles scientific notation exactly', () => {
    expect(normalizeAnswer('1.5e-3')).toBe('0.0015');
    expect(normalizeAnswer('2E2')).toBe('200');
  });

  it('equates the Unicode minus sign with hyphen-minus', () => {
    expect(normalizeAnswer('\u22125')).toBe('-5');
  });

  it('applies inside phrases without touching chemistry digits', () => {
    expect(normalizeAnswer('about 2.0 ATP')).toBe('about 2 atp');
    expect(normalizeAnswer(`H${SUB2}O`)).toBe('h2o');
  });

  it('does not mangle version-like strings', () => {
    expect(normalizeAnswer('1.5.2')).toBe('1.5.2');
  });

  it('respects numericEquivalence: false', () => {
    const profile = { numericEquivalence: false };
    expect(normalizeAnswer('1,000', profile)).toBe('1,000');
    expect(normalizeAnswer('1,000', profile)).not.toBe(
      normalizeAnswer('1000', profile),
    );
  });
});

describe('normalizeAnswer: unit spacing', () => {
  it('equates attached and spaced units', () => {
    expect(normalizeAnswer(`300${DEG}C`)).toBe('300 °c');
    expect(normalizeAnswer(`300 ${DEG}C`)).toBe('300 °c');
    expect(normalizeAnswer('100cm')).toBe(normalizeAnswer('100 cm'));
    expect(normalizeAnswer('5m/s')).toBe('5 m/s');
    expect(normalizeAnswer('50%')).toBe(normalizeAnswer('50 %'));
  });

  it('equates numeric variants with attached units', () => {
    expect(normalizeAnswer(`300.0${DEG}C`)).toBe(normalizeAnswer(`300${DEG}C`));
  });

  it('does not split chemistry formulas at digit-letter boundaries', () => {
    expect(normalizeAnswer('H2O')).toBe('h2o');
    expect(normalizeAnswer('6CO2')).toBe(normalizeAnswer('6 CO2'));
  });

  it('never splits a scientific-notation exponent', () => {
    expect(normalizeAnswer('1e3')).toBe('1000');
  });

  it('respects unitSpacingEquivalence: false', () => {
    const profile = { unitSpacingEquivalence: false };
    expect(normalizeAnswer(`300${DEG}C`, profile)).toBe(`300${DEG}c`);
    expect(normalizeAnswer(`300${DEG}C`, profile)).not.toBe(
      normalizeAnswer(`300 ${DEG}C`, profile),
    );
  });
});

describe('normalizeAnswer: chemistry equivalence', () => {
  it('equates Unicode subscripts with plain and LaTeX forms', () => {
    expect(normalizeAnswer(`H${SUB2}O`)).toBe('h2o');
    expect(normalizeAnswer('H2O')).toBe('h2o');
    expect(normalizeAnswer('H_{2}O')).toBe('h2o');
    expect(normalizeAnswer('H_2O')).toBe('h2o');
  });

  it('equates Unicode superscripts with LaTeX superscripts', () => {
    expect(normalizeAnswer(`x${SUP2}`)).toBe('x2');
    expect(normalizeAnswer('x^2')).toBe('x2');
    expect(normalizeAnswer('x^{2}')).toBe('x2');
  });

  it('equates charges (NAD+) across Unicode, LaTeX, and math wrappers', () => {
    expect(normalizeAnswer('NAD\u207A')).toBe('nad+');
    expect(normalizeAnswer('NAD^+')).toBe('nad+');
    expect(normalizeAnswer('$\\text{NAD}^+$')).toBe('nad+');
  });

  it('strips simple LaTeX wrappers around chemistry answers', () => {
    expect(normalizeAnswer('$\\text{H}_2\\text{O}$')).toBe('h2o');
    expect(normalizeAnswer('CO\\_2')).toBe(normalizeAnswer(`CO${SUB2}`));
    expect(normalizeAnswer('\\(\\text{H}_2\\text{O}\\)')).toBe('h2o');
  });

  it('equates HTML sub/superscript forms', () => {
    expect(normalizeAnswer('H<sub>2</sub>O')).toBe('h2o');
    expect(normalizeAnswer('x<sup>2</sup>')).toBe('x2');
  });

  it('keeps subscript position distinct when chemistry equivalence is off', () => {
    const profile = { chemistryEquivalence: false };
    expect(normalizeAnswer(`H${SUB2}O`, profile)).toBe('h_2o');
    expect(normalizeAnswer('H2O', profile)).toBe('h2o');
    expect(normalizeAnswer(`H${SUB2}O`, profile)).not.toBe(
      normalizeAnswer('H2O', profile),
    );
    // ...but Unicode and LaTeX subscript forms still agree with each other.
    expect(normalizeAnswer('H_{2}O', profile)).toBe(
      normalizeAnswer(`H${SUB2}O`, profile),
    );
    expect(normalizeAnswer(`x${SUP2}`, profile)).toBe('x^2');
  });
});

describe('normalizeAnswer: emoji and symbols', () => {
  it('preserves emoji, skin tones, and keycap sequences', () => {
    expect(normalizeAnswer('\u{1F680}')).toBe('\u{1F680}');
    const thumbsUp = '\u{1F44D}\u{1F3FD}';
    expect(normalizeAnswer(thumbsUp)).toBe(thumbsUp);
    expect(normalizeAnswer('1\uFE0F\u20E3')).toBe('1\uFE0F\u20E3');
  });

  it('keeps different emoji distinct', () => {
    expect(normalizeAnswer('\u{1F680}')).not.toBe(normalizeAnswer('\u{1F525}'));
  });
});

describe('resolveNormalizationProfile', () => {
  it('applies the documented defaults', () => {
    expect(resolveNormalizationProfile()).toEqual(DEFAULT_NORMALIZATION_PROFILE);
    expect(resolveNormalizationProfile(undefined)).toEqual(
      DEFAULT_NORMALIZATION_PROFILE,
    );
  });

  it('lets explicit fields override defaults', () => {
    const resolved = resolveNormalizationProfile({ stripDiacritics: true });
    expect(resolved.stripDiacritics).toBe(true);
    expect(resolved.caseFold).toBe(DEFAULT_NORMALIZATION_PROFILE.caseFold);
    expect(resolved.typoTolerance).toBe('none');
  });
});

describe('editDistance', () => {
  it('computes Levenshtein distance', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('abc', 'abc')).toBe(0);
    expect(editDistance('photosynthesis', 'photosyntesis')).toBe(1);
  });
});

describe('answersMatch: exact normalized matching', () => {
  it('matches after normalization', () => {
    expect(answersMatch('Photosynthesis', '  photosynthesis ')).toBe(true);
    expect(answersMatch('1,000', '1000')).toBe(true);
  });

  it('strips a leading backtick like other edge quotes', () => {
    expect(answersMatch('`code`', 'code')).toBe(true);
    expect(answersMatch('code', '`code`')).toBe(true);
  });

  it('rejects empty submissions', () => {
    expect(answersMatch('water', '')).toBe(false);
    expect(answersMatch('water', '   ')).toBe(false);
    expect(answersMatch('', '')).toBe(false);
  });
});

describe('answersMatch: conservative typo tolerance', () => {
  const conservative = { typoTolerance: 'conservative' as const };

  it('is off by default', () => {
    expect(answersMatch('photosynthesis', 'photosyntesis')).toBe(false);
    expect(answersMatch('photosynthesis', 'photosyntesis', { typoTolerance: 'none' })).toBe(false);
  });

  it('accepts a single-edit typo in a long word when configured', () => {
    expect(answersMatch('photosynthesis', 'photosyntesis', conservative)).toBe(true);
  });

  it('accepts a transposition (distance 2) only in tokens of 12+ chars', () => {
    // photosynthesis: 14 chars, transposition = Levenshtein 2 -> allowed.
    expect(answersMatch('photosynthesis', 'photosyntehsis', conservative)).toBe(true);
    // mitochondria: 12 chars, transposition -> allowed.
    expect(answersMatch('mitochondria', 'mitochondrai', conservative)).toBe(true);
    // respiration: 11 chars, transposition -> distance 2 exceeds limit of 1.
    expect(answersMatch('respiration', 'respiratoin', conservative)).toBe(false);
  });

  it('does not treat an opposite long term as a transposition typo (#370)', () => {
    expect(answersMatch('hyperglycemia', 'hypoglycemia', conservative)).toBe(false);
    expect(answersMatch('hypertension', 'hypotension', conservative)).toBe(false);
  });

  it('accepts a single-edit typo at the 8-char boundary', () => {
    expect(answersMatch('cellular', 'celular', conservative)).toBe(true);
  });

  it('never accepts typos in short answers', () => {
    expect(answersMatch('water', 'watr', conservative)).toBe(false);
    expect(answersMatch('glucose', 'glucse', conservative)).toBe(false);
  });

  it('requires the first letter to match', () => {
    expect(answersMatch('photosynthesis', 'xhotosynthesis', conservative)).toBe(false);
  });

  it('applies the rules per token in phrases', () => {
    expect(
      answersMatch('cellular respiration', 'celular respiration', conservative),
    ).toBe(true);
    expect(
      answersMatch('cellular respiration', 'celular respiraton', conservative),
    ).toBe(true);
    expect(
      answersMatch('cellular respiration', 'cellular respiratoin', conservative),
    ).toBe(false);
  });

  it('rejects token-count mismatches and digit-bearing tokens', () => {
    expect(
      answersMatch('photosynthesis process', 'photosynthesis', conservative),
    ).toBe(false);
    expect(answersMatch('mitochondria2', 'mitochondra2', conservative)).toBe(false);
  });

  it('exposes the same predicate for already-normalized strings', () => {
    expect(isConservativeTypoMatch('photosynthesis', 'photosyntesis')).toBe(true);
    expect(isConservativeTypoMatch('water', 'watr')).toBe(false);
    expect(isConservativeTypoMatch('same', 'same')).toBe(true);
  });
});

describe('normalizeTypedAnswer', () => {
  it('keeps notation for grading that normalizeAnswer folds for card identity', () => {
    // The left column decides which cards a set has: changing it drops saved review history.
    for (const [value, identity, graded] of [
      ['10³', '103', '10^3'],
      ['C#', 'c', 'c#'],
      ['5!', '5', '5!'],
      ['6.02 x 10^23', '6.02 x 1023', '6.02*10^23'],
      ['x²', 'x2', 'x2'],
      ['SO₄²⁻', 'so42', 'so42'],
      ['Stop!', 'stop', 'stop'],
    ] as const) {
      expect(normalizeAnswer(value), value).toBe(identity);
      expect(normalizeTypedAnswer(value), value).toBe(graded);
    }
  });
});

describe('bounded typo comparator', () => {
  it('agrees with the edit-distance reference and recognizes only one adjacent swap', () => {
    const alphabet = ['a', 'é', '𐐀'];
    let words = [''];
    for (let len = 0; len < 3; len += 1) words = ['', ...words.flatMap((word) => alphabet.map((letter) => word + letter))];
    for (const a of words) for (const b of words) {
      const chars = [...a];
      const swap = chars.some((letter, i) => letter !== chars[i + 1] &&
        i + 1 < chars.length &&
        [...chars.slice(0, i), chars[i + 1], letter, ...chars.slice(i + 2)].join('') === b);
      const oneEdit = editDistance(a, b) <= 1;
      expect(isSingleEditOrSwap(a, b)).toBe(oneEdit);
      expect(isSingleEditOrSwap(a, b, true)).toBe(oneEdit || swap);
    }
    expect(isSingleEditOrSwap('abcdef', 'acbdfe', true)).toBe(false);
  });
});

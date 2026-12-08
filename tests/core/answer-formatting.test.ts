import { describe, expect, it } from 'vitest';
import { dedupeCards, type StudyCard } from '../../src/core/facts.js';
import { generateCloze } from '../../src/core/generate.js';
import { answersMatch, normalizeAnswer } from '../../src/core/normalize.js';
import { buildTest } from '../../src/core/study.js';

/**
 * Formatting that is semantically identical and therefore must be accepted.
 * Both directions are checked, because answersMatch is symmetric.
 */
const MUST_ACCEPT: ReadonlyArray<readonly [string, string]> = [
  ['x+1', 'x + 1'],
  ['x+1', 'x  +  1'],
  ['x = 1', 'x=1'],
  ['x^2', 'x ^ 2'],
  ['x²', 'x ^ 2'],
  ['$x+1$', 'x + 1'],
  ['2×3', '2 * 3'],
  ['2·3', '2×3'],
  ['2⋅3', '2 × 3'],
  ['2 \\times 3', '2 \\cdot 3'],
  ['−1', '-1'],
  ['− 1', '-1'],
  ['x − 1', 'x-1'],
  ['1 - -1', '1--1'],
  ['NAD +', 'NAD+'],
  ['1/2', '1 / 2'],
  ['5 m/s', '5 m / s'],
  ['300°C', '300 °C'],
  ['300\u00A0°C', '300 °C'],
  ['１０ cm', '10 cm'],
  ['1,000', '1000'],
  ['10 cm', '10cm'],
  ['2 ATP', '2\u00A0ATP'],
];

/**
 * Formatting changes are not permission to ignore a different value, sign,
 * unit, fraction, or expression.
 */
const MUST_REJECT: ReadonlyArray<readonly [string, string]> = [
  ['x+1', 'x+2'],
  ['x+1', 'x-1'],
  ['x+1', 'x + 10'],
  ['x=1', 'x=2'],
  ['2×3', '2×4'],
  ['3', '3.0001'],
  ['0.5', '5'],
  ['1/2', '1/3'],
  ['1/2', '0.5'],
  ['-1', '1'],
  ['−1', '1'],
  ['NAD+', 'NAD'],
  ['10 cm', '100 cm'],
  ['10 cm', '10 mm'],
  ['2 ATP', '20 ATP'],
  ['32–34 ATP', '32–35 ATP'],
  ['H2O', 'H2O2'],
];

describe('answer formatting normalization', () => {
  it('accepts every semantically equivalent formatting variant in both directions', () => {
    for (const [expected, submitted] of MUST_ACCEPT) {
      expect(
        answersMatch(expected, submitted),
        `${JSON.stringify(expected)} should match ${JSON.stringify(submitted)}`,
      ).toBe(true);
      expect(
        answersMatch(submitted, expected),
        `${JSON.stringify(submitted)} should match ${JSON.stringify(expected)}`,
      ).toBe(true);
    }
  });

  it('rejects every genuinely different answer in both directions', () => {
    for (const [expected, submitted] of MUST_REJECT) {
      expect(
        answersMatch(expected, submitted),
        `${JSON.stringify(expected)} must not match ${JSON.stringify(submitted)}`,
      ).toBe(false);
      expect(
        answersMatch(submitted, expected),
        `${JSON.stringify(submitted)} must not match ${JSON.stringify(expected)}`,
      ).toBe(false);
    }
  });

  it('keeps equivalent fractions distinct from decimals without a documented rule', () => {
    expect(normalizeAnswer('1/2')).toBe('1/2');
    expect(normalizeAnswer('0.5')).toBe('0.5');
    expect(answersMatch('1/2', '0.5')).toBe(false);
  });

  it('treats formatting variants as duplicate cloze answers', () => {
    const source =
      'The first form $x+1$ appears here. The second form $x + 1$ appears here.';
    const generated = generateCloze({
      sourceMarkdown: source,
      difficulty: 70,
      options: { includeMathExpressions: true },
    });

    expect(generated.blanks).toHaveLength(1);
    expect(generated.clozeMarkdown.match(/⟦BL\d{6}⟧/g)).toHaveLength(1);
  });

  it('never puts two indistinguishable formatting variants in one choice question', () => {
    const card = (n: number, term: string, definition: string): StudyCard => ({
      id: `card_${String(n).padStart(16, '0')}`,
      kind: 'definition',
      term,
      definition,
      context: definition,
      line: n,
    });
    const cards = [
      card(1, 'x+1', 'first expression'),
      card(2, 'x + 1', 'second expression'),
      card(3, 'x+2', 'third expression'),
      card(4, 'y', 'fourth expression'),
    ];

    expect(dedupeCards(cards).map((entry) => entry.term)).toEqual(['x+1', 'x+2', 'y']);
    const paper = buildTest(cards, { count: 3, types: ['choice'], answerWith: 'term' }, 'math-format');
    expect(paper.questions).toHaveLength(3);
    for (const question of paper.questions) {
      expect(question.type).toBe('choice');
      if (question.type !== 'choice') continue;
      const normalized = question.options.map((option) => normalizeAnswer(option));
      expect(new Set(normalized).size).toBe(normalized.length);
    }
  });
});

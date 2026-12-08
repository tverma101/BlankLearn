import { describe, expect, it } from 'vitest';
import { dedupeCards, type StudyCard } from '../../src/core/facts';
import { normalizeAnswer } from '../../src/core/normalize';
import {
  buildTest,
  gradeTest,
  MAX_MATCHING_CUES,
  MAX_TEST_QUESTIONS,
  type Side,
  type TestAnswer,
  type TestConfig,
  type TestPaper,
} from '../../src/core/study';

const TYPE_ORDER = ['written', 'choice', 'true-false', 'matching'] as const;
type Type = (typeof TYPE_ORDER)[number];

/** Every non-empty type combination, including single types and all four. */
const TYPE_COMBOS: Type[][] = Array.from({ length: 15 }, (_value, mask) =>
  TYPE_ORDER.filter((_type, index) => (mask & (1 << index)) !== 0),
);

/** The matrix uses every size 3..20 for the plain deck, and the boundaries for variants. */
const ALL_SIZES = Array.from({ length: 18 }, (_value, index) => index + 3);
const BOUNDARIES = [3, 4, 8, 9, 10, 11, 20];

const card = (index: number, term: string, definition: string): StudyCard => ({
  id: `card_${index.toString(16).padStart(16, '0')}`,
  kind: 'definition',
  term,
  definition,
  context: `${term} — ${definition}`,
  line: index + 1,
});

function normalDeck(size: number): StudyCard[] {
  return Array.from({ length: size }, (_value, index) =>
    card(index, `Term ${index}`, `Definition ${index}.`),
  );
}

/** Every term is one letter apart from the next; exact duplicate answers must not match. */
function nearTermDeck(size: number): StudyCard[] {
  return Array.from({ length: size }, (_value, index) =>
    card(index, `Alph${String.fromCharCode(97 + index)}`, `Definition ${index}.`),
  );
}

/** Duplicate definitions are deduplicated; the remaining cards still form papers. */
function duplicateDefinitionDeck(size: number): StudyCard[] {
  return Array.from({ length: size }, (_value, index) =>
    card(index, `Term ${index}`, index % 3 === 0 ? 'Shared definition.' : `Definition ${index}.`),
  );
}

function allDuplicateDefinitionDeck(size: number): StudyCard[] {
  return Array.from({ length: size }, (_value, index) =>
    card(index, `Term ${index}`, 'Shared definition.'),
  );
}

function targetFor(deck: readonly StudyCard[], config: TestConfig): number {
  return Math.max(1, Math.min(config.count, dedupeCards(deck).length, MAX_TEST_QUESTIONS));
}

function expectedFor(prompt: string, side: Side, pool: readonly StudyCard[]): string | undefined {
  const byDefinition = new Map(pool.map((entry) => [entry.definition, entry.term] as const));
  const byTerm = new Map(pool.map((entry) => [entry.term, entry.definition] as const));
  return side === 'term' ? byDefinition.get(prompt) : byTerm.get(prompt);
}

function perfectAnswers(paper: TestPaper, pool: readonly StudyCard[]): Record<string, TestAnswer> {
  const answers: Record<string, TestAnswer> = {};
  for (const q of paper.questions) {
    if (q.type === 'matching') {
      answers[q.id] = q.prompts.map((prompt) => q.options.indexOf(expectedFor(prompt, q.answerSide, pool) ?? ''));
    } else if (q.type === 'choice') {
      answers[q.id] = q.options.indexOf(expectedFor(q.prompt, q.answerSide, pool) ?? '');
    } else if (q.type === 'true-false') {
      answers[q.id] = expectedFor(q.prompt, q.answerSide, pool) === q.shown;
    } else {
      answers[q.id] = expectedFor(q.prompt, q.answerSide, pool) ?? '';
    }
  }
  return answers;
}

function wrongAnswers(paper: TestPaper, pool: readonly StudyCard[]): Record<string, TestAnswer> {
  const answers: Record<string, TestAnswer> = {};
  for (const q of paper.questions) {
    if (q.type === 'matching') {
      answers[q.id] = q.prompts.map((prompt, index) => {
        const correct = q.options.indexOf(expectedFor(prompt, q.answerSide, pool) ?? '');
        expect(correct, `${q.id} cue ${index} must have a correct option`).toBeGreaterThanOrEqual(0);
        return (correct + 1) % q.options.length;
      });
    } else if (q.type === 'choice') {
      const correct = q.options.indexOf(expectedFor(q.prompt, q.answerSide, pool) ?? '');
      expect(correct, `${q.id} choice must have a correct option`).toBeGreaterThanOrEqual(0);
      answers[q.id] = (correct + 1) % q.options.length;
    } else if (q.type === 'true-false') {
      answers[q.id] = expectedFor(q.prompt, q.answerSide, pool) !== q.shown;
    } else {
      const expected = expectedFor(q.prompt, q.answerSide, pool) ?? '';
      const alternatives = pool.map((entry) => (q.answerSide === 'term' ? entry.term : entry.definition));
      answers[q.id] = alternatives.find((answer) => normalizeAnswer(answer) !== normalizeAnswer(expected)) ?? '__definitely_wrong__';
    }
  }
  return answers;
}

function assertPaper(deck: readonly StudyCard[], config: TestConfig, seed: string): void {
  const pool = dedupeCards(deck);
  const target = targetFor(deck, config);
  const context = `${seed} count=${config.count} types=${config.types.join('+')} deck=${deck.length} effective=${pool.length}`;
  const paper = buildTest(deck, config, seed);
  const matching = paper.questions.filter(
    (question): question is Extract<(typeof paper.questions)[number], { type: 'matching' }> => question.type === 'matching',
  );
  const matchingOnly = config.types.length === 1 && config.types[0] === 'matching';
  const matchingRequested = config.types.includes('matching');
  const warningCodes = paper.warnings.map((warning) => warning.code);

  if (matchingOnly) {
    expect(paper.questions.length, `${context}: matching-only never exceeds target`).toBeLessThanOrEqual(target);
    if (paper.questions.length < target) {
      expect(warningCodes, `${context}: matching-only shortfall is signalled`).toContain('MATCHING_SHORTFALL');
    }
  } else {
    expect(paper.questions.length, `${context}: requested count is exact`).toBe(target);
  }

  if (matchingRequested && matching.length === 0) {
    expect(warningCodes, `${context}: dropped matching is signalled`).toContain('MATCHING_UNAVAILABLE');
  } else {
    expect(warningCodes, `${context}: no stale matching warning`).not.toContain('MATCHING_UNAVAILABLE');
  }
  if (!matchingRequested) {
    expect(paper.warnings, `${context}: no matching warning when matching was not requested`).toEqual([]);
  }
  expect(
    warningCodes.includes('MATCHING_UNAVAILABLE') && warningCodes.includes('MATCHING_SHORTFALL'),
    `${context}: only one matching warning kind`,
  ).toBe(false);

  const singlePrompts = paper.questions.flatMap((question) =>
    question.type === 'matching' ? [] : [question.prompt],
  );
  expect(new Set(singlePrompts).size, `${context}: single prompts are unique`).toBe(singlePrompts.length);

  const matchingPrompts = matching.flatMap((question) => question.prompts);
  expect(new Set(matchingPrompts).size, `${context}: matching cues are disjoint`).toBe(matchingPrompts.length);
  for (const question of matching) {
    expect(question.prompts.length, `${context}: matching group minimum`).toBeGreaterThanOrEqual(3);
    expect(question.prompts.length, `${context}: matching group maximum`).toBeLessThanOrEqual(MAX_MATCHING_CUES);
    expect(new Set(question.options).size, `${context}: matching options are unique`).toBe(question.options.length);
    expect(question.options.length, `${context}: one option per cue`).toBe(question.prompts.length);
  }

  const json = JSON.stringify(paper);
  expect(json, `${context}: no answer key`).not.toMatch(/"key"|"correct"|"expected"|"cards"/);
  expect(buildTest(deck, config, seed), `${context}: deterministic paper`).toEqual(paper);

  const perfect = gradeTest(deck, config, seed, perfectAnswers(paper, pool));
  expect(perfect.testId, `${context}: graded test id matches`).toBe(paper.testId);
  expect(perfect.total, `${context}: every question is graded`).toBe(paper.questions.length);
  expect(perfect.correct, `${context}: perfect answers score full marks`).toBe(paper.questions.length);

  const wrong = gradeTest(deck, config, seed, wrongAnswers(paper, pool));
  expect(wrong.total, `${context}: wrong paper has every question`).toBe(paper.questions.length);
  expect(wrong.correct, `${context}: wrong answers score zero`).toBe(0);
}

describe('practice-test stress matrix', () => {
  // The matrix is deliberately exhaustive and bounded: ~2.5 s locally, but CI
  // runners are slower than Vitest's 5 s default. Keep an explicit ceiling so a
  // slower host fails on a real hang rather than on ordinary matrix runtime.
  const MATRIX_TIMEOUT_MS = 30_000;

  it('holds count, type, matching, determinism, and grading invariants across deck sizes', { timeout: MATRIX_TIMEOUT_MS }, () => {
    for (const size of ALL_SIZES) {
      const deck = normalDeck(size);
      for (const types of TYPE_COMBOS) {
        for (const count of [1, size, size + 1, MAX_TEST_QUESTIONS]) {
          assertPaper(deck, { count, types, answerWith: 'term' }, `plain-${size}-${count}-${types.join('+')}`);
        }
      }
    }
  });

  it('holds the same invariants when definitions collide or terms differ by one letter', { timeout: MATRIX_TIMEOUT_MS }, () => {
    for (const size of BOUNDARIES) {
      for (const deck of [duplicateDefinitionDeck(size), nearTermDeck(size)]) {
        for (const types of TYPE_COMBOS) {
          for (const count of [1, size, size + 1, MAX_TEST_QUESTIONS]) {
            assertPaper(deck, { count, types, answerWith: 'term' }, `variant-${size}-${count}-${types.join('+')}`);
          }
        }
      }
    }
  });

  it('signals a group that cannot be formed instead of silently dropping matching', () => {
    for (const types of TYPE_COMBOS.filter((combo) => combo.includes('matching'))) {
      for (const count of [1, 2, 3, 5]) {
        assertPaper(normalDeck(2), { count, types, answerWith: 'term' }, `too-small-${count}-${types.join('+')}`);
        assertPaper(allDuplicateDefinitionDeck(5), { count, types, answerWith: 'term' }, `duplicate-only-${count}-${types.join('+')}`);
      }
    }
  });
});

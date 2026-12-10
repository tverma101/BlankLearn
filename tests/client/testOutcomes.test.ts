import { describe, expect, it } from 'vitest';
import type { TestResult } from '../../src/core/study';
import { testOutcomes } from '../../src/client/testOutcomes';

const base = { close: false, expected: [], context: [] };

describe('testOutcomes', () => {
  it('counts a correctly matched card in a partly wrong group as right', () => {
    const result: TestResult = {
      testId: 't',
      correct: 0,
      total: 1,
      results: [
        {
          ...base,
          id: 'q1',
          cardIds: ['a', 'b', 'c'],
          correct: false,
          cardResults: [
            { cardId: 'a', correct: true },
            { cardId: 'b', correct: false },
            { cardId: 'c', correct: true }
          ]
        }
      ]
    };
    expect(testOutcomes(result)).toEqual({
      outcomes: [
        ['a', 'correct'],
        ['b', 'missed'],
        ['c', 'correct']
      ],
      missed: ['b']
    });
  });

  it('misses a card that is wrong on any question', () => {
    const result: TestResult = {
      testId: 't',
      correct: 1,
      total: 2,
      results: [
        { ...base, id: 'q1', cardIds: ['a', 'b', 'c'], correct: true, cardResults: ['a', 'b', 'c'].map((cardId) => ({ cardId, correct: true })) },
        { ...base, id: 'q2', cardIds: ['a'], correct: false, cardResults: [{ cardId: 'a', correct: false }] }
      ]
    };
    expect(testOutcomes(result).missed).toEqual(['a']);
  });

  it('falls back to the question outcome when cardResults is absent', () => {
    const old = { testId: 't', correct: 0, total: 1, results: [{ ...base, id: 'q1', cardIds: ['a', 'b'], correct: false }] } as unknown as TestResult;
    expect(testOutcomes(old).missed).toEqual(['a', 'b']);
  });
});

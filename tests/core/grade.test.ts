import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generateClozeInternal: vi.fn() }));

vi.mock('../../src/core/generate.js', () => ({
  generateClozeInternal: mocks.generateClozeInternal,
}));

import {
  GradeValidationError,
  gradeAnswers,
} from '../../src/core/grade.js';
import type { GradeValidationErrorCode } from '../../src/core/grade.js';
import type {
  GenerationInput,
  GradeRequest,
  InternalBlank,
} from '../../src/core/types.js';

function makeBlank(
  blankId: string,
  answer: string,
  acceptedAnswers: string[] = [],
): InternalBlank {
  return {
    blankId,
    candidateId: `cand-${blankId}`,
    blockId: 'block-1',
    range: { start: 0, end: answer.length },
    displayLength: answer.length,
    hint: { length: answer.length },
    answer,
    normalizedAnswer: answer,
    acceptedAnswers,
    score: 1,
    kind: 'word',
    source: 'auto',
  };
}

function makeEngine(blanks: InternalBlank[], exerciseId = 'ex-1') {
  return {
    exerciseId,
    algorithmVersion: 'test-v1',
    difficulty: {
      slider: 50,
      level: 'demanding',
      blanksPer100Words: 10,
      phraseMaxWords: 2,
      includeMathExpressions: true,
      includeNumbers: true,
      hintLevel: 'length' as const,
      minCandidateScore: 0,
    },
    clozeMarkdown: blanks
      .map((b, i) => `\u27E6BL${String(i + 1).padStart(6, '0')}\u27E7`)
      .join(' '),
    blanks,
    warnings: [{ code: 'ADJACENT_BLANKS' as const, message: 'adjacent' }],
    stats: {
      wordCount: 42,
      candidateCount: blanks.length,
      selectedCount: blanks.length,
      protectedSpanCount: 0,
    },
  };
}

function defaultBlanks(): InternalBlank[] {
  return [
    makeBlank('BL000001', 'photosynthesis'),
    makeBlank('BL000002', 'H\u2082O'),
    makeBlank('BL000003', '1,000'),
  ];
}

const generationInput: GenerationInput = {
  sourceMarkdown: 'Plants use photosynthesis and H2O ... 1,000 times',
  difficulty: 50,
};

function requestWith(
  answers: GradeRequest['answers'],
  overrides: Partial<GradeRequest> = {},
): GradeRequest {
  return { generationInput, answers, ...overrides };
}

function expectGradeError(fn: () => unknown, code: GradeValidationErrorCode) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(GradeValidationError);
    expect((error as GradeValidationError).code).toBe(code);
    return;
  }
  throw new Error(`expected GradeValidationError with code ${code}`);
}

beforeEach(() => {
  mocks.generateClozeInternal.mockReset();
  mocks.generateClozeInternal.mockImplementation(() => makeEngine(defaultBlanks()));
});

describe('gradeAnswers: replay and scoring', () => {
  it('replays generation from the exact generationInput', () => {
    gradeAnswers(requestWith([{ blankId: 'BL000001', value: 'photosynthesis' }]));
    expect(mocks.generateClozeInternal).toHaveBeenCalledTimes(1);
    expect(mocks.generateClozeInternal).toHaveBeenCalledWith(generationInput, {
      validateOverrides: true,
    });
  });

  it('does not award a cloze blank when an ion loses its charge', () => {
    const answers = ['Cl⁻', 'Cl', 'Fe²⁺'];
    mocks.generateClozeInternal.mockReturnValue(makeEngine(answers.map((a, i) => makeBlank('BL00000' + (i + 1), a))));
    const wrong = gradeAnswers(requestWith([
      { blankId: 'BL000001', value: 'Cl' },
      { blankId: 'BL000002', value: 'cl⁻' },
      { blankId: 'BL000003', value: 'Fe²⁻' }
    ]));
    expect(wrong.results.map((r) => r.status)).toEqual(['incorrect', 'incorrect', 'incorrect']);
    const right = gradeAnswers(requestWith([
      { blankId: 'BL000001', value: 'cl−.' },
      { blankId: 'BL000002', value: 'cl' },
      { blankId: 'BL000003', value: 'Fe2+' }
    ]));
    expect(right.results.map((r) => r.status)).toEqual(['correct', 'correct', 'correct']);
    mocks.generateClozeInternal.mockReturnValue(makeEngine(['DNA', 'NASA-', 'AI'].map((a, i) => makeBlank('BL00000' + (i + 1), a))));
    const acronyms = gradeAnswers(requestWith([
      { blankId: 'BL000001', value: 'DNA-' },
      { blankId: 'BL000002', value: 'NASA' },
      { blankId: 'BL000003', value: 'AI-' }
    ]));
    expect(acronyms.results.map((r) => r.status)).toEqual(['correct', 'correct', 'correct']);
    mocks.generateClozeInternal.mockReturnValue(makeEngine(['Pa', 'Cl', 'DNA'].map((a, i) => makeBlank('BL00000' + (i + 1), a))));
    const neutral = gradeAnswers(requestWith([
      { blankId: 'BL000001', value: 'Pa-' },
      { blankId: 'BL000002', value: 'cl-' },
      { blankId: 'BL000003', value: 'DNA⁻' }
    ]));
    expect(neutral.results.map((r) => r.status)).toEqual(['correct', 'correct', 'incorrect']);
  });

  it('does not award a cloze blank when an answer loses its exponent, # or !', () => {
    const answers = ['10³', '2¹⁰', 'C#', '5!', '6.02 × 10²³', 'x²'];
    const grade = (values: string[]) => {
      mocks.generateClozeInternal.mockReturnValue(makeEngine(answers.map((a, i) => makeBlank('BL00000' + (i + 1), a))));
      return gradeAnswers(requestWith(values.map((value, i) => ({ blankId: 'BL00000' + (i + 1), value })))).score.correct;
    };
    expect(grade(['103', '210', 'C', '5', '6.02 x 1023', 'x3'])).toBe(0);
    expect(grade(['10^3', '2^10', 'c#', '5!', '6.02 x 10^23', 'x2'])).toBe(6);
  });

  it('grades normalized submissions (case, chemistry, numbers) as correct', () => {
    const response = gradeAnswers(
      requestWith([
        { blankId: 'BL000001', value: '  Photosynthesis ' },
        { blankId: 'BL000002', value: 'H2O' },
        { blankId: 'BL000003', value: '1000.0' },
      ]),
    );
    expect(response.exerciseId).toBe('ex-1');
    expect(response.score).toEqual({
      correct: 3,
      incorrect: 0,
      unanswered: 0,
      total: 3,
      ratio: 1,
    });
    expect(response.results.map((r) => r.status)).toEqual([
      'correct',
      'correct',
      'correct',
    ]);
    // An exact normalized match is not flagged as a close spelling.
    expect(response.results.every((r) => r.close === undefined)).toBe(true);
    // Post-submission, expected answers are revealed in each result.
    expect(response.results[1]?.expected).toBe('H\u2082O');
    expect(response.results[1]?.normalizedExpected).toBe('h2o');
    expect(response.results[1]?.normalizedSubmitted).toBe('h2o');
    expect(response.results.every((r) => r.matchedAlias === null)).toBe(true);
  });

  it('equates spaced units with attached units', () => {
    mocks.generateClozeInternal.mockReturnValue(
      makeEngine([makeBlank('BL000001', '300\u00B0C')]),
    );
    const response = gradeAnswers(
      requestWith([{ blankId: 'BL000001', value: '300 \u00B0C' }]),
    );
    expect(response.results[0]?.status).toBe('correct');
    expect(response.results[0]?.normalizedExpected).toBe('300 °c');
  });

  it('returns results in engine blank order regardless of answer order', () => {
    const response = gradeAnswers(
      requestWith([
        { blankId: 'BL000003', value: '1000' },
        { blankId: 'BL000001', value: 'photosynthesis' },
      ]),
    );
    expect(response.results.map((r) => r.blankId)).toEqual([
      'BL000001',
      'BL000002',
      'BL000003',
    ]);
  });

  it('passes through engine warnings', () => {
    const response = gradeAnswers(requestWith([]));
    expect(response.warnings).toEqual([
      { code: 'ADJACENT_BLANKS', message: 'adjacent' },
    ]);
  });
});

describe('gradeAnswers: incorrect and unanswered', () => {
  it('marks wrong answers incorrect and missing answers unanswered', () => {
    const response = gradeAnswers(
      requestWith([
        { blankId: 'BL000001', value: 'respiration' },
        { blankId: 'BL000002', value: '   ' },
        // BL000003 omitted entirely
      ]),
    );
    expect(response.score).toEqual({
      correct: 0,
      incorrect: 1,
      unanswered: 2,
      total: 3,
      ratio: 0,
    });
    expect(response.results[0]).toMatchObject({
      status: 'incorrect',
      submitted: 'respiration',
      normalizedSubmitted: 'respiration',
      expected: 'photosynthesis',
      matchedAlias: null,
    });
    expect(response.results[1]).toMatchObject({
      status: 'unanswered',
      submitted: '   ',
      normalizedSubmitted: '',
    });
    expect(response.results[2]).toMatchObject({
      status: 'unanswered',
      submitted: null,
      normalizedSubmitted: null,
      expected: '1,000',
      normalizedExpected: '1000',
    });
  });

  it('grades an empty submission list as all unanswered', () => {
    const response = gradeAnswers(requestWith([]));
    expect(response.score).toEqual({
      correct: 0,
      incorrect: 0,
      unanswered: 3,
      total: 3,
      ratio: 0,
    });
  });

  it('handles an exercise with no blanks without NaN ratio', () => {
    mocks.generateClozeInternal.mockReturnValue(makeEngine([]));
    const response = gradeAnswers(requestWith([]));
    expect(response.score).toEqual({
      correct: 0,
      incorrect: 0,
      unanswered: 0,
      total: 0,
      ratio: 0,
    });
    expect(response.results).toEqual([]);
  });
});

describe('gradeAnswers: aliases', () => {
  beforeEach(() => {
    mocks.generateClozeInternal.mockReturnValue(
      makeEngine([
        makeBlank('BL000001', 'ATP', ['adenosine triphosphate', 'atp']),
      ]),
    );
  });

  it('accepts an accepted-answer alias and reports it', () => {
    const response = gradeAnswers(
      requestWith([{ blankId: 'BL000001', value: 'Adenosine Triphosphate' }]),
    );
    expect(response.results[0]?.status).toBe('correct');
    expect(response.results[0]?.matchedAlias).toBe('adenosine triphosphate');
  });

  it('prefers the primary answer over an equivalent alias', () => {
    const response = gradeAnswers(
      requestWith([{ blankId: 'BL000001', value: 'atp' }]),
    );
    expect(response.results[0]?.status).toBe('correct');
    expect(response.results[0]?.matchedAlias).toBeNull();
  });
});

describe('gradeAnswers: normalization profile from generationInput', () => {
  it('credits a small typo by default like Learn/Test, unless the profile opts out', () => {
    const lenient = gradeAnswers(
      requestWith([{ blankId: 'BL000001', value: 'photosyntesis' }]),
    );
    expect(lenient.results[0]?.status).toBe('correct');
    expect(lenient.results[0]?.close).toBe(true);
    expect(lenient.results[0]?.matchedAlias).toBeNull();

    const strict = gradeAnswers({
      generationInput: {
        ...generationInput,
        normalization: { typoTolerance: 'none' },
      },
      answers: [{ blankId: 'BL000001', value: 'photosyntesis' }],
    });
    expect(strict.results[0]?.status).toBe('incorrect');
  });

  it('still rejects typos of short answers, and a changed first letter', () => {
    mocks.generateClozeInternal.mockReturnValue(
      makeEngine([makeBlank('BL000001', 'gas')]),
    );
    const short = gradeAnswers({
      generationInput: {
        ...generationInput,
        normalization: { typoTolerance: 'conservative' },
      },
      answers: [{ blankId: 'BL000001', value: 'gs' }],
    });
    expect(short.results[0]?.status).toBe('incorrect');

    mocks.generateClozeInternal.mockReturnValue(
      makeEngine([makeBlank('BL000001', 'water')]),
    );
    const wrongStart = gradeAnswers(
      requestWith([{ blankId: 'BL000001', value: 'xater' }]),
    );
    expect(wrongStart.results[0]?.status).toBe('incorrect');
  });

  it('credits an omitted accent by default as close, unless the profile opts out', () => {
    mocks.generateClozeInternal.mockReturnValue(
      makeEngine([makeBlank('BL000001', 'caf\u00E9')]),
    );
    const lenient = gradeAnswers(
      requestWith([{ blankId: 'BL000001', value: 'cafe' }]),
    );
    expect(lenient.results[0]?.status).toBe('correct');
    // Close credit: the exact spelling stays available to show the learner.
    expect(lenient.results[0]?.close).toBe(true);
    expect(lenient.results[0]?.expected).toBe('caf\u00E9');

    const strict = gradeAnswers({
      generationInput: {
        ...generationInput,
        normalization: { stripDiacritics: false },
      },
      answers: [{ blankId: 'BL000001', value: 'cafe' }],
    });
    expect(strict.results[0]?.status).toBe('incorrect');

    const folded = gradeAnswers({
      generationInput: {
        ...generationInput,
        normalization: { stripDiacritics: true },
      },
      answers: [{ blankId: 'BL000001', value: 'cafe' }],
    });
    expect(folded.results[0]?.status).toBe('correct');
    expect(folded.results[0]?.close).toBe(true);
    expect(folded.results[0]?.normalizedExpected).toBe('cafe');
  });
});

describe('gradeAnswers: validation errors', () => {
  it('accepts a matching exerciseId', () => {
    const response = gradeAnswers(
      requestWith([{ blankId: 'BL000001', value: 'photosynthesis' }], {
        exerciseId: 'ex-1',
      }),
    );
    expect(response.exerciseId).toBe('ex-1');
    expect(response.score.correct).toBe(1);
  });

  it('throws EXERCISE_ID_MISMATCH on a mismatched exerciseId', () => {
    expectGradeError(
      () =>
        gradeAnswers(
          requestWith([{ blankId: 'BL000001', value: 'photosynthesis' }], {
            exerciseId: 'some-other-exercise',
          }),
        ),
      'EXERCISE_ID_MISMATCH',
    );
  });

  it('throws DUPLICATE_BLANK_ID on repeated blank ids', () => {
    expectGradeError(
      () =>
        gradeAnswers(
          requestWith([
            { blankId: 'BL000001', value: 'photosynthesis' },
            { blankId: 'BL000001', value: 'respiration' },
          ]),
        ),
      'DUPLICATE_BLANK_ID',
    );
  });

  it('throws UNKNOWN_BLANK_ID on a blank id not in the exercise', () => {
    expectGradeError(
      () =>
        gradeAnswers(
          requestWith([
            { blankId: 'BL000001', value: 'photosynthesis' },
            { blankId: 'BL000099', value: 'ghost' },
          ]),
        ),
      'UNKNOWN_BLANK_ID',
    );
  });

  it('reports duplicates before unknown ids when both are present', () => {
    expectGradeError(
      () =>
        gradeAnswers(
          requestWith([
            { blankId: 'BL000099', value: 'ghost' },
            { blankId: 'BL000001', value: 'a' },
            { blankId: 'BL000001', value: 'b' },
          ]),
        ),
      'DUPLICATE_BLANK_ID',
    );
  });

  it('throws INVALID_GRADE_REQUEST before replaying when answers is not an array', () => {
    expectGradeError(
      () =>
        gradeAnswers({
          generationInput,
          answers: 'not-an-array',
        } as unknown as GradeRequest),
      'INVALID_GRADE_REQUEST',
    );
    expect(mocks.generateClozeInternal).not.toHaveBeenCalled();
  });
});

describe('gradeAnswers: opt-out combinations and cross-blank conflicts', () => {
  it('rejects another blank\u2019s real answer even when it looks like a typo of this blank', () => {
    mocks.generateClozeInternal.mockReturnValue(
      makeEngine([makeBlank('BL000001', 'photosynthesis'), makeBlank('BL000002', 'photosyntesis')]),
    );
    const real = gradeAnswers(
      requestWith([
        { blankId: 'BL000001', value: 'photosynthesis' },
        { blankId: 'BL000002', value: 'photosyntesis' },
      ]),
    );
    expect(real.results.map((r) => r.status)).toEqual(['correct', 'correct']);

    const defaultConflict = gradeAnswers(
      requestWith([{ blankId: 'BL000001', value: 'photosyntesis' }]),
    );
    expect(defaultConflict.results[0]).toMatchObject({ status: 'incorrect' });

    const conservativeConflict = gradeAnswers(
      requestWith([{ blankId: 'BL000001', value: 'photosyntesis' }], {
        generationInput: { ...generationInput, normalization: { typoTolerance: 'conservative' } },
      }),
    );
    expect(conservativeConflict.results[0]).toMatchObject({ status: 'incorrect' });
  });

  it('keeps accent and typo credit independent when one opt-out is set', () => {
    const typoOnly = gradeAnswers({
      generationInput: {
        ...generationInput,
        normalization: { stripDiacritics: false, typoTolerance: 'conservative' },
      },
      answers: [{ blankId: 'BL000001', value: 'photosyntesis' }],
    });
    expect(typoOnly.results[0]).toMatchObject({ status: 'correct', close: true });

    mocks.generateClozeInternal.mockReturnValue(makeEngine([makeBlank('BL000001', 'caf\u00E9')]));
    const accentOnly = gradeAnswers({
      generationInput: {
        ...generationInput,
        normalization: { stripDiacritics: true, typoTolerance: 'none' },
      },
      answers: [{ blankId: 'BL000001', value: 'cafe' }],
    });
    expect(accentOnly.results[0]).toMatchObject({ status: 'correct', close: true });

    const neither = gradeAnswers({
      generationInput: {
        ...generationInput,
        normalization: { stripDiacritics: false, typoTolerance: 'none' },
      },
      answers: [{ blankId: 'BL000001', value: 'cafe' }],
    });
    expect(neither.results[0]).toMatchObject({ status: 'incorrect' });
  });
});

describe('gradeAnswers: defensive input handling', () => {
  it('rejects a null request, missing generationInput, and non-object answer entries', () => {
    expectGradeError(() => gradeAnswers(null as unknown as GradeRequest), 'INVALID_GRADE_REQUEST');
    expectGradeError(
      () => gradeAnswers({ answers: [] } as unknown as GradeRequest),
      'INVALID_GRADE_REQUEST',
    );
    expect(mocks.generateClozeInternal).not.toHaveBeenCalled();
    expectGradeError(
      () => gradeAnswers(requestWith([null as unknown as { blankId: string; value: string }])),
      'INVALID_GRADE_REQUEST',
    );
  });

  it('treats an omitted submitted value as unanswered', () => {
    const empty = gradeAnswers(
      requestWith([{ blankId: 'BL000001' } as unknown as GradeRequest['answers'][number]]),
    );
    expect(empty.results[0]).toMatchObject({ status: 'unanswered', submitted: '' });
  });

  it('falls back to normalizedAnswer when raw answer is missing and ignores invalid or duplicate aliases', () => {
    const bare: InternalBlank = {
      ...makeBlank('BL000001', ''),
      normalizedAnswer: 'photosynthesis',
      acceptedAnswers: ['', 'atp', 'ATP'],
    };
    mocks.generateClozeInternal.mockReturnValue(makeEngine([bare]));
    const primary = gradeAnswers(requestWith([{ blankId: 'BL000001', value: 'Photosynthesis' }]));
    expect(primary.results[0]).toMatchObject({
      status: 'correct',
      expected: 'photosynthesis',
      normalizedExpected: 'photosynthesis',
      matchedAlias: null,
    });
    const alias = gradeAnswers(requestWith([{ blankId: 'BL000001', value: 'aTp' }]));
    expect(alias.results[0]).toMatchObject({ status: 'correct', matchedAlias: 'atp' });
  });
});

describe('gradeAnswers: large exercise performance', () => {
  it('grades 1000 blanks with all-wrong answers without quadratic conflict normalization', { retry: 2 }, () => {
    const blanks = Array.from({ length: 1000 }, (_, i) =>
      makeBlank(`BL${String(i + 1).padStart(6, '0')}`, `term${i}`),
    );
    mocks.generateClozeInternal.mockReturnValue(makeEngine(blanks));
    const started = performance.now();
    const response = gradeAnswers(
      requestWith(blanks.map((blank) => ({ blankId: blank.blankId, value: 'wrong' }))),
    );
    const elapsed = performance.now() - started;
    expect(response.score).toMatchObject({ correct: 0, incorrect: 1000, total: 1000 });
    // Building and normalizing the conflict set for every wrong blank took several seconds.
    expect(elapsed, `grading took ${elapsed.toFixed(0)} ms`).toBeLessThan(2000);
  });
});

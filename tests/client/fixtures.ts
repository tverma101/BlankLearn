import type {
  BlankMetadata,
  GenerateResponse,
  GradeResponse,
  GenerationInput
} from '../../src/core/types';

export function makeBlank(blankId: string, overrides: Partial<BlankMetadata> = {}): BlankMetadata {
  const n = Number(blankId.match(/\d+/)?.[0] ?? 1);
  return {
    blankId,
    candidateId: `candidate-${n}`,
    blockId: `block-${n}`,
    range: { start: n * 10, end: n * 10 + 5 },
    displayLength: 8,
    hint: { length: 8 },
    ...overrides
  };
}

export const GENERATION_INPUT: GenerationInput = {
  sourceMarkdown: '# Cells\n\nThe mitochondria makes glucose energy.',
  difficulty: 70
};

export function makeGenerateResponse(overrides: Partial<GenerateResponse> = {}): GenerateResponse {
  return {
    exerciseId: 'exercise-test-1',
    algorithmVersion: 'blanklearn-cloze-v1',
    difficulty: {
      slider: 70,
      blanksPer100Words: 18,
      phraseMaxWords: 2,
      includeMathExpressions: false,
      hintLevel: 'first-and-length',
      minCandidateScore: 0.4
    },
    clozeMarkdown: '# Cells\n\nThe ⟦BL000001⟧ makes ⟦BL000002⟧ energy.',
    blanks: [
      makeBlank('BL000001', { displayLength: 12, hint: { length: 12, firstLetter: 'm' } }),
      makeBlank('BL000002', { displayLength: 7, hint: { length: 7, firstLetter: 'g' } })
    ],
    warnings: [],
    stats: { wordCount: 7, candidateCount: 4, selectedCount: 2, protectedSpanCount: 0 },
    ...overrides
  };
}

export function makeGradeResponse(overrides: Partial<GradeResponse> = {}): GradeResponse {
  return {
    exerciseId: 'exercise-test-1',
    score: { correct: 1, incorrect: 1, unanswered: 0, total: 2, ratio: 0.5 },
    results: [
      {
        blankId: 'BL000001',
        status: 'correct',
        submitted: 'Mitochondria',
        normalizedSubmitted: 'mitochondria',
        expected: 'mitochondria',
        normalizedExpected: 'mitochondria',
        matchedAlias: null
      },
      {
        blankId: 'BL000002',
        status: 'incorrect',
        submitted: 'oxygen',
        normalizedSubmitted: 'oxygen',
        expected: 'glucose',
        normalizedExpected: 'glucose',
        matchedAlias: null
      }
    ],
    warnings: [],
    ...overrides
  };
}

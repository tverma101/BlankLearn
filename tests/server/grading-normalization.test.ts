import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import type { GenerateResponse, GradeResponse, GenerationInput } from '../../src/core/types.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app.close();
});

const post = (url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, payload: payload as object });

describe('HTTP grading normalization', () => {
  it('scores a reformatted math answer correct and a different expression incorrect', async () => {
    const generationInput: GenerationInput = {
      sourceMarkdown: 'The expression $x+1$ appears in the notes.',
      difficulty: 70,
      options: { includeMathExpressions: true },
    };

    const generated = await post('/api/generate', generationInput);
    expect(generated.statusCode).toBe(200);
    const exercise = generated.json() as GenerateResponse;
    expect(exercise.blanks).toHaveLength(1);
    const blank = exercise.blanks[0]!;

    const grade = async (value: string): Promise<GradeResponse> => {
      const response = await post('/api/grade', {
        generationInput,
        exerciseId: exercise.exerciseId,
        answers: [{ blankId: blank.blankId, value }],
      });
      expect(response.statusCode).toBe(200);
      return response.json() as GradeResponse;
    };

    const correct = await grade('x + 1');
    expect(correct.score).toMatchObject({ correct: 1, incorrect: 0, total: 1 });
    expect(correct.results[0]).toMatchObject({
      status: 'correct',
      normalizedExpected: 'x+1',
      normalizedSubmitted: 'x+1',
    });

    const incorrect = await grade('x - 1');
    expect(incorrect.score).toMatchObject({ correct: 0, incorrect: 1, total: 1 });
    expect(incorrect.results[0]).toMatchObject({
      status: 'incorrect',
      normalizedExpected: 'x+1',
      normalizedSubmitted: 'x-1',
    });
  });
});

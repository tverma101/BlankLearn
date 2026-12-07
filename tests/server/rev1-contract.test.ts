import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import { SAMPLE_MARKDOWN } from '../../src/client/sample.js';
import type { TestPaper } from '../../src/core/study.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app.close();
});

const post = (url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, payload: payload as object });

const testRequest = {
  sourceMarkdown: SAMPLE_MARKDOWN,
  config: {
    count: 8,
    types: ['written', 'choice'],
    answerWith: 'term',
  },
  seed: 'rev1-seed',
};

describe('REV-1 HTTP contract', () => {
  it('rejects cloze shuffle/seed on generate, analyze and grade over real HTTP', async () => {
    const cloze = {
      sourceMarkdown: SAMPLE_MARKDOWN,
      difficulty: 60,
      options: { shuffle: true, seed: 'not-a-cloze-option' },
    };

    for (const url of ['/api/generate', '/api/analyze']) {
      const response = await post(url, cloze);
      expect(response.statusCode, url).toBe(400);
      expect(response.headers['content-type']).toContain('application/problem+json');
      const problem = response.json() as {
        code: string;
        errors?: { path: string; message: string }[];
      };
      expect(problem.code).toBe('VALIDATION');
      expect(problem.errors?.map((issue) => issue.path)).toContain('options');
      const messages = problem.errors?.map((issue) => issue.message).join(' ') ?? '';
      expect(messages).toMatch(/shuffle/);
      expect(messages).toMatch(/seed/);
    }

    const grade = await post('/api/grade', {
      generationInput: cloze,
      exerciseId: 'ex_unused',
      answers: [],
    });
    expect(grade.statusCode).toBe(400);
    expect(grade.json()).toMatchObject({ code: 'VALIDATION' });
  });

  it('keeps the real study seed deterministic at the HTTP boundary', async () => {
    const first = await post('/api/test', testRequest);
    const second = await post('/api/test', testRequest);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    expect((second.json() as TestPaper).testId).toBe((first.json() as TestPaper).testId);
    expect(second.json()).toEqual(first.json());

    const other = await post('/api/test', { ...testRequest, seed: 'rev1-other-seed' });
    expect(other.statusCode).toBe(200);
    expect(other.json()).not.toEqual(first.json());
  });
});

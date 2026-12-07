import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';

let app: FastifyInstance;

const notes = [
  '- **System** is the part of the universe under study.',
  '- **Surroundings** is the part of the universe under study.',
  '- **Enthalpy** is total heat content at constant pressure.',
  '- **Entropy** measures the number of accessible microstates.',
].join('\n');

const testConfig = { count: 10, types: ['choice'], answerWith: 'term' };

beforeAll(async () => {
  app = await buildServer();
});
afterAll(async () => {
  await app.close();
});

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });

type PaperQuestion = { type: string; prompt?: string; prompts?: string[] };
const promptsOf = (questions: PaperQuestion[]): string[] =>
  questions.flatMap((question) => question.prompts ?? (question.prompt === undefined ? [] : [question.prompt]));

describe('card uniqueness over HTTP', () => {
  it('returns one card when two terms share a definition', async () => {
    const response = await post('/api/cards', { sourceMarkdown: notes });
    expect(response.statusCode).toBe(200);
    const cards = response.json().cards as Array<{ term: string; definition: string }>;
    expect(cards.map((card) => card.term)).toEqual(['System', 'Enthalpy', 'Entropy']);
    expect(new Set(cards.map((card) => card.definition)).size).toBe(cards.length);
  });

  it('refuses a note whose only definition subject is generic filler', async () => {
    const response = await post('/api/cards', {
      sourceMarkdown: 'A process is spontaneous when Gibbs energy falls.',
    });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'NO_ELIGIBLE_CANDIDATES' });
  });

  it('never returns two test questions with the same prompt', async () => {
    const response = await post('/api/test', {
      sourceMarkdown: notes,
      config: testConfig,
      seed: 'duplicate-prompts',
    });
    expect(response.statusCode).toBe(200);
    const paper = response.json() as { questions: PaperQuestion[] };
    const prompts = promptsOf(paper.questions);
    expect(prompts).toHaveLength(3);
    expect(new Set(prompts).size).toBe(prompts.length);
  });

  it('deduplicates edited cards before building a test paper', async () => {
    const cardsResponse = await post('/api/cards', { sourceMarkdown: notes });
    const cards = cardsResponse.json().cards as Array<{ id: string; term: string }>;
    const edits = {
      changed: Object.fromEntries(
        cards.map((card) => [card.id, { term: card.term, definition: 'one shared edited prompt' }]),
      ),
    };
    const response = await post('/api/test', {
      sourceMarkdown: notes,
      edits,
      config: testConfig,
      seed: 'edited-duplicates',
    });
    expect(response.statusCode).toBe(200);
    const paper = response.json() as { questions: PaperQuestion[] };
    const prompts = promptsOf(paper.questions);
    expect(prompts).toHaveLength(1);
    expect(new Set(prompts).size).toBe(1);
  });

  it('deduplicates edited cards before building a learn round', async () => {
    const cardsResponse = await post('/api/cards', { sourceMarkdown: notes });
    const cards = cardsResponse.json().cards as Array<{ id: string; term: string }>;
    const edits = {
      changed: Object.fromEntries(
        cards.map((card) => [card.id, { term: card.term, definition: 'one shared edited prompt' }]),
      ),
    };
    const response = await post('/api/learn/round', {
      sourceMarkdown: notes,
      edits,
      mastery: {},
      seed: 'edited-learn-duplicates',
    });
    expect(response.statusCode).toBe(200);
    const round = response.json() as { questions: PaperQuestion[] };
    const prompts = promptsOf(round.questions);
    expect(prompts).toHaveLength(1);
    expect(new Set(prompts).size).toBe(1);
  });
});

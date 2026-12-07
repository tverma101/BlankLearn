import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app.close();
});

const post = (url: string, payload: unknown) =>
  app.inject({ method: 'POST', url, payload: payload as object });

const EXAMPLE_ONLY = [
  '# Practice',
  '',
  'For example, **mitochondria** make **ATP** in cells.',
  '',
  '## Worked example',
  '',
  '**Chloroplasts** capture light energy.',
].join('\n');

const MIXED = [
  '# Study guide',
  '',
  '- **Osmosis** is the diffusion of water.',
  '',
  'For example, **sodium ions** move outward while **potassium ions** move inward.',
  '',
  '## Example: the pump',
  '',
  'The pump hydrolyses **ATP** to move ions.',
  '',
  '## Key terms',
  '',
  '- **Entropy** is total disorder.',
].join('\n');

const PROTECTED = [
  '---',
  'title: **Secret** means hidden value',
  '---',
  '# **Heading** means nothing here',
  '```',
  '**Code** means this is code',
  '```',
  '$$',
  '**Math** means x',
  '$$',
  '- **Entry** is about &amp; symbols.',
  '- **LinkTerm** is explained at [the site](https://example.com).',
  '- <span>**HtmlTerm** is raw HTML.</span>',
  '',
  '**Real** means a card from prose.',
].join('\n');

describe('card extraction at the API boundary', () => {
  it('returns 422 instead of questions for notes that contain only examples', async () => {
    const requests: Array<[string, unknown]> = [
      ['/api/cards', { sourceMarkdown: EXAMPLE_ONLY }],
      [
        '/api/test',
        {
          sourceMarkdown: EXAMPLE_ONLY,
          config: { count: 5, types: ['written'], answerWith: 'term' },
          seed: 'examples',
        },
      ],
      ['/api/learn/round', { sourceMarkdown: EXAMPLE_ONLY, mastery: {}, seed: 'examples' }],
    ];

    for (const [url, payload] of requests) {
      const response = await post(url, payload);
      expect(response.statusCode, url).toBe(422);
      expect(response.json(), url).toMatchObject({ code: 'NO_ELIGIBLE_CANDIDATES' });
    }
  });

  it('serves only prose cards from a guide that mixes definitions and examples', async () => {
    const cards = await post('/api/cards', { sourceMarkdown: MIXED });
    expect(cards.statusCode).toBe(200);
    expect((cards.json() as { cards: Array<{ term: string }> }).cards.map((card) => card.term)).toEqual([
      'Osmosis',
      'Entropy',
    ]);

    const paper = await post('/api/test', {
      sourceMarkdown: MIXED,
      config: { count: 10, types: ['written'], answerWith: 'term' },
      seed: 'mixed',
    });
    expect(paper.statusCode).toBe(200);
    const questions = (paper.json() as { questions: Array<{ prompt: string }> }).questions;
    expect(questions).toHaveLength(2);
    const prompts = questions.map((question) => question.prompt).join('\n');
    expect(prompts).not.toContain('sodium');
    expect(prompts).not.toContain('pump');
    expect(prompts).not.toContain('ATP');
  });

  it('never serves front-matter, code, math, link, entity or raw-HTML cards', async () => {
    const cards = await post('/api/cards', { sourceMarkdown: PROTECTED });
    expect(cards.statusCode).toBe(200);
    expect((cards.json() as { cards: Array<{ term: string }> }).cards.map((card) => card.term)).toEqual([
      'Real',
    ]);

    const paper = await post('/api/test', {
      sourceMarkdown: PROTECTED,
      config: { count: 10, types: ['written'], answerWith: 'term' },
      seed: 'protected',
    });
    expect(paper.statusCode).toBe(200);
    const paperBody = paper.json() as { questions: Array<{ prompt: string }> };
    expect(paperBody.questions).toHaveLength(1);
    expect(paperBody.questions[0]?.prompt).toBe('a card from prose');
  });
});

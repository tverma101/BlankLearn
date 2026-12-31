import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../../src/server/app.js';
import { addedCardId, extractCards, MAX_CARDS } from '../../src/core/facts.js';
import type { LearnRound, TestAnswer, TestConfig, TestPaper, TestResult } from '../../src/core/study.js';
import { FEEDBACK_MARKDOWN as SAMPLE_MARKDOWN } from '../fixtures/feedbackNotes.js';

let app: FastifyInstance;
const cards = extractCards(SAMPLE_MARKDOWN);
const config: TestConfig = { count: 8, types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'term' };

beforeAll(async () => {
  app = await buildServer();
});
afterAll(async () => {
  await app.close();
});

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });

/** Answer every question correctly from the card list (the test's own key). */
function perfectAnswers(paper: TestPaper, pool: Array<{ term: string; definition: string }>): Record<string, TestAnswer> {
  const byDefinition = new Map(pool.map((card) => [card.definition, card.term] as const));
  const byTerm = new Map(pool.map((card) => [card.term, card.definition] as const));
  const expected = (prompt: string, side: 'term' | 'definition') =>
    side === 'term' ? byDefinition.get(prompt) : byTerm.get(prompt);
  const answers: Record<string, TestAnswer> = {};
  for (const q of paper.questions) {
    if (q.type === 'matching') {
      answers[q.id] = q.prompts.map((prompt) => q.options.indexOf(expected(prompt, q.answerSide) ?? ''));
    } else if (q.type === 'written') {
      answers[q.id] = expected(q.prompt, q.answerSide) ?? '';
    } else if (q.type === 'choice') {
      answers[q.id] = q.options.indexOf(expected(q.prompt, q.answerSide) ?? '');
    } else {
      answers[q.id] = expected(q.prompt, q.answerSide) === q.shown;
    }
  }
  return answers;
}

/** Every string anywhere in a JSON value. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

describe('study endpoints', () => {
  it('shows a definition without the sentence glued to it, under the id the card always had', async () => {
    const sourceMarkdown = 'Osmosis is the movement of water. 2 ATP molecules are used in the process.';
    const [card] = extractCards(sourceMarkdown);
    const reply = await post('/api/cards', { sourceMarkdown });
    expect(reply.json().cards).toMatchObject([{ id: card!.id, definition: 'the movement of water', fullDefinition: card!.definition }]);
    const answer = await post('/api/learn/answer', { sourceMarkdown, mastery: { [card!.id]: 2 }, cardId: card!.id, type: 'written', response: 'Osmosis' });
    expect(answer.json()).toMatchObject({ correct: true });
  });

  it('POST /api/cards returns the extracted cards with both sides (flashcards need them)', async () => {
    const response = await post('/api/cards', { sourceMarkdown: SAMPLE_MARKDOWN });
    expect(response.statusCode).toBe(200);
    expect(response.json().cards).toEqual(cards);
  });

  it('POST /api/cards reports saved edits it could not apply, and omits the counts when all apply', async () => {
    const dropped = await post('/api/cards', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      edits: {
        changed: { [cards[0]!.id]: { term: 'Osmosis', definition: 'Osmosis is water moving across a membrane' } },
        added: [{ term: cards[1]!.term, definition: cards[1]!.definition }]
      }
    });
    expect(dropped.statusCode).toBe(200);
    expect(dropped.json().droppedEdits).toEqual({ changed: 1, added: 1 });

    const clean = await post('/api/cards', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      edits: { added: [{ term: 'Glycolysis', definition: 'Splits glucose into pyruvate.' }] }
    });
    expect(clean.statusCode).toBe(200);
    expect(clean.json().droppedEdits).toBeUndefined();
  });

  it('POST /api/cards says how many cards the notes hold past the cap, and omits it at the cap', async () => {
    const big = Array.from({ length: MAX_CARDS + 5 }, (_v, i) => `- **Topic${i}**: explanation number ${i} for lesson ${i}.`).join('\n');
    const capped = await post('/api/cards', { sourceMarkdown: big });
    expect(capped.statusCode).toBe(200);
    expect(capped.json().cards).toHaveLength(MAX_CARDS);
    expect(capped.json().totalCards).toBe(MAX_CARDS + 5);
    expect(capped.json().truncated).toBe(true);

    const small = await post('/api/cards', { sourceMarkdown: SAMPLE_MARKDOWN });
    expect(small.statusCode).toBe(200);
    expect(small.json().totalCards).toBeUndefined();
    expect(small.json().truncated).toBeUndefined();
  });

  it('POST /api/cards explains when the notes have no cards', async () => {
    const response = await post('/api/cards', { sourceMarkdown: 'plain words only here' });
    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ code: 'NO_ELIGIBLE_CANDIDATES' });
  });

  it('POST /api/test drops an edited card whose prompt states its answer', async () => {
    const added = { term: 'Osmosis', definition: 'Osmosis is water moving across a membrane' };
    const cardsResponse = await post('/api/cards', { sourceMarkdown: SAMPLE_MARKDOWN, edits: { added: [added] } });
    expect(cardsResponse.statusCode).toBe(200);
    expect((cardsResponse.json().cards as Array<{ term: string }>).some((card) => card.term === 'Osmosis')).toBe(false);

    const response = await post('/api/test', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      edits: { added: [added] },
      config: { ...config, types: ['written'] },
      seed: 'edited-leak',
    });
    expect(response.statusCode).toBe(200);
    const paper = response.json() as TestPaper;
    expect(paper.questions).toHaveLength(8);
    for (const question of paper.questions) {
      if (question.type === 'matching') continue;
      expect(question.prompt).not.toContain('Osmosis');
    }
  });

  it('POST /api/test returns a paper whose written questions never include their answer (SEC-1)', async () => {
    const response = await post('/api/test', { sourceMarkdown: SAMPLE_MARKDOWN, config: { ...config, types: ['written'] }, seed: 'a' });
    expect(response.statusCode).toBe(200);
    const paper = response.json() as TestPaper;
    expect(paper.questions).toHaveLength(8);
    const sent = new Set(strings(paper));
    for (const q of paper.questions) {
      const card = cards.find((c) => q.type === 'written' && c.definition === q.prompt);
      expect(sent.has(card!.term)).toBe(false);
    }
  });

  it('includes and grades a requested matching question, including partial -1 slots', async () => {
    const matchingConfig: TestConfig = { count: 8, types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'term' };
    const request = { sourceMarkdown: SAMPLE_MARKDOWN, config: matchingConfig, seed: 'matching-api' };
    const response = await post('/api/test', request);
    expect(response.statusCode).toBe(200);
    const paper = response.json() as TestPaper;
    expect(paper.questions).toHaveLength(8);
    const matching = paper.questions.find((question) => question.type === 'matching');
    expect(matching).toBeDefined();
    if (!matching || matching.type !== 'matching') throw new Error('expected a matching question');
    expect(matching.prompts.length).toBeGreaterThanOrEqual(3);

    const partial = await post('/api/test/grade', {
      ...request,
      testId: paper.testId,
      answers: { [matching.id]: matching.prompts.map(() => -1) },
    });
    expect(partial.statusCode).toBe(200);
    const partialResult = (partial.json() as TestResult).results.find((result) => result.id === matching.id);
    expect(partialResult?.correct).toBe(false);
    expect(partialResult?.cardResults.map((r) => r.correct)).toEqual(matching.prompts.map(() => false));

    const correctAnswers = matching.prompts.map((prompt) => {
      const card = cards.find((entry) => entry.definition === prompt);
      expect(card, `missing card for ${prompt}`).toBeDefined();
      return matching.options.indexOf(card!.term);
    });
    const perfect = await post('/api/test/grade', {
      ...request,
      testId: paper.testId,
      answers: { [matching.id]: correctAnswers },
    });
    expect(perfect.statusCode).toBe(200);
    const perfectResult = (perfect.json() as TestResult).results.find((result) => result.id === matching.id);
    expect(perfectResult?.correct).toBe(true);
    expect(perfectResult?.cardResults.map((r) => r.correct)).toEqual(matching.prompts.map(() => true));

    // One swapped pair fails the group and those two cards, not the rest.
    const swapped = [...correctAnswers];
    const firstAnswer = swapped[0] as number;
    swapped[0] = swapped[1] as number;
    swapped[1] = firstAnswer;
    const partly = await post('/api/test/grade', {
      ...request,
      testId: paper.testId,
      answers: { [matching.id]: swapped },
    });
    expect(partly.statusCode).toBe(200);
    const partlyResult = (partly.json() as TestResult).results.find((result) => result.id === matching.id);
    expect(partlyResult?.correct).toBe(false);
    expect(partlyResult?.cardResults.map((r) => r.cardId)).toEqual(partlyResult?.cardIds);
    expect(partlyResult?.cardResults.map((r) => r.correct)).toEqual(correctAnswers.map((_, i) => i > 1));
  });

  it('POST /api/test honors a matching-only count with disjoint groups', async () => {
    const sourceMarkdown = Array.from(
      { length: 12 },
      (_value, index) => `- **Term ${index}**: definition ${index}`,
    ).join('\n');
    const response = await post('/api/test', {
      sourceMarkdown,
      config: { count: 4, types: ['matching'], answerWith: 'term' },
      seed: 'matching-only-count',
    });
    expect(response.statusCode).toBe(200);
    const paper = response.json() as TestPaper;
    expect(paper.questions).toHaveLength(4);
    expect(paper.questions.every((question) => question.type === 'matching')).toBe(true);
    const cues = paper.questions.flatMap((question) =>
      question.type === 'matching' ? question.prompts : [],
    );
    expect(new Set(cues).size).toBe(cues.length);
  });

  it('POST /api/test reports a matching-only shortfall when distinct groups run out', async () => {
    const sourceMarkdown = Array.from(
      { length: 10 },
      (_value, index) => `- **Term ${index}**: definition ${index}`,
    ).join('\n');
    const response = await post('/api/test', {
      sourceMarkdown,
      config: { count: 5, types: ['matching'], answerWith: 'term' },
      seed: 'matching-shortfall',
    });
    expect(response.statusCode).toBe(200);
    const paper = response.json() as TestPaper;
    expect(paper.questions).toHaveLength(3);
    expect(paper.questions.every((question) => question.type === 'matching')).toBe(true);
    expect(paper.warnings).toEqual([
      expect.objectContaining({ code: 'MATCHING_SHORTFALL' }),
    ]);
  });

  it('POST /api/test keeps a requested matching group on an eight-card deck and grades it', async () => {
    const sourceMarkdown = Array.from(
      { length: 8 },
      (_value, index) => `- **Term ${index}**: definition ${index}`,
    ).join('\n');
    const config: TestConfig = { count: 8, types: ['written', 'matching'], answerWith: 'term' };
    const request = { sourceMarkdown, config, seed: 'short-deck' };
    const response = await post('/api/test', request);
    expect(response.statusCode).toBe(200);
    const paper = response.json() as TestPaper;
    expect(paper.questions).toHaveLength(8);
    const matching = paper.questions.filter((question) => question.type === 'matching');
    expect(matching).toHaveLength(1);
    expect(paper.questions.filter((question) => question.type === 'written')).toHaveLength(7);
    expect(paper.warnings).toEqual([]);

    const graded = await post('/api/test/grade', {
      ...request,
      testId: paper.testId,
      answers: perfectAnswers(paper, extractCards(sourceMarkdown)),
    });
    expect(graded.statusCode).toBe(200);
    const result = graded.json() as TestResult;
    expect(result.correct).toBe(8);
    expect(result.total).toBe(8);
  });

  it('POST /api/test keeps matching when two single types are requested on an eight-card deck', async () => {
    const sourceMarkdown = Array.from(
      { length: 8 },
      (_value, index) => `- **Term ${index}**: definition ${index}`,
    ).join('\n');
    const config: TestConfig = { count: 8, types: ['written', 'choice', 'matching'], answerWith: 'term' };
    const request = { sourceMarkdown, config, seed: 'short-deck-two-types' };
    const response = await post('/api/test', request);
    expect(response.statusCode).toBe(200);
    const paper = response.json() as TestPaper;
    expect(paper.questions).toHaveLength(8);
    expect(paper.questions.filter((question) => question.type === 'matching')).toHaveLength(1);
    expect(paper.questions.filter((question) => question.type === 'written')).toHaveLength(4);
    expect(paper.questions.filter((question) => question.type === 'choice')).toHaveLength(3);
    expect(paper.warnings).toEqual([]);

    const graded = await post('/api/test/grade', {
      ...request,
      testId: paper.testId,
      answers: perfectAnswers(paper, extractCards(sourceMarkdown)),
    });
    expect(graded.statusCode).toBe(200);
    const result = graded.json() as TestResult;
    expect(result.correct).toBe(8);
    expect(result.total).toBe(8);
  });

  it('POST /api/test reports matching unavailable when three cues cannot be formed', async () => {
    const sourceMarkdown = Array.from(
      { length: 2 },
      (_value, index) => `- **Term ${index}**: definition ${index}`,
    ).join('\n');
    const response = await post('/api/test', {
      sourceMarkdown,
      config: { count: 2, types: ['written', 'matching'], answerWith: 'term' },
      seed: 'too-few',
    });
    expect(response.statusCode).toBe(200);
    const paper = response.json() as TestPaper;
    expect(paper.questions).toHaveLength(2);
    expect(paper.questions.every((question) => question.type === 'written')).toBe(true);
    expect(paper.warnings).toEqual([
      expect.objectContaining({ code: 'MATCHING_UNAVAILABLE' }),
    ]);
  });

  it('grades by replaying the paper, and rejects a mismatched test id', async () => {
    const request = { sourceMarkdown: SAMPLE_MARKDOWN, config, seed: 'b' };
    const paper = (await post('/api/test', request)).json() as TestPaper;
    const graded = await post('/api/test/grade', { ...request, testId: paper.testId, answers: {} });
    expect(graded.statusCode).toBe(200);
    const result = graded.json() as TestResult;
    expect(result.total).toBe(paper.questions.length);
    expect(result.correct).toBe(0);

    const mismatch = await post('/api/test/grade', { ...request, seed: 'c', testId: paper.testId, answers: {} });
    expect(mismatch.statusCode).toBe(409);
    expect(mismatch.json()).toMatchObject({ code: 'EXERCISE_MISMATCH' });
  });

  it('refuses a stale paper when graded card content changed under the same card id', async () => {
    const card = cards[0] as (typeof cards)[0];
    const oneCardConfig: TestConfig = { count: 1, types: ['written'], answerWith: 'term' };
    const request = {
      sourceMarkdown: SAMPLE_MARKDOWN,
      config: oneCardConfig,
      seed: 'content',
      cardIds: [card.id],
    };
    const before = (await post('/api/test', request)).json() as TestPaper;
    const edits = {
      changed: { [card.id]: { term: 'Edited term', definition: 'Edited definition' } },
    };
    const after = (await post('/api/test', { ...request, edits })).json() as TestPaper;
    expect(after.testId).not.toBe(before.testId);

    const stale = await post('/api/test/grade', {
      ...request,
      edits,
      testId: before.testId,
      answers: {},
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'EXERCISE_MISMATCH' });

    const fresh = await post('/api/test/grade', {
      ...request,
      edits,
      testId: after.testId,
      answers: {},
    });
    expect(fresh.statusCode).toBe(200);
    expect((fresh.json() as TestResult).testId).toBe(after.testId);
  });

  it('keeps the test id stable when card id inputs are reordered', async () => {
    const [first, second] = cards as [(typeof cards)[0], (typeof cards)[0]];
    const base = {
      sourceMarkdown: SAMPLE_MARKDOWN,
      config: { count: 2, types: ['written'] as const, answerWith: 'term' as const },
      seed: 'reorder',
    };
    const forward = (await post('/api/test', { ...base, cardIds: [first.id, second.id] })).json() as TestPaper;
    const reverse = (await post('/api/test', { ...base, cardIds: [second.id, first.id] })).json() as TestPaper;
    expect(reverse.testId).toBe(forward.testId);
  });

  it('restricts a paper to the requested cards (retake missed)', async () => {
    const ids = cards.slice(0, 2).map((c) => c.id);
    const response = await post('/api/test', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      config: { ...config, types: ['written'], count: 2 },
      seed: 'r',
      cardIds: ids
    });
    const paper = response.json() as TestPaper;
    expect(paper.questions.map((q) => (q.type === 'matching' ? '' : q.prompt)).sort()).toEqual(cards.slice(0, 2).map((c) => c.definition).sort());
  });

  it('validates test config', async () => {
    const response = await post('/api/test', { sourceMarkdown: SAMPLE_MARKDOWN, config: { ...config, count: 0 }, seed: 'x' });
    expect(response.statusCode).toBe(400);
  });

  it('starts and grades an all-deck test on a deck past the old 50-question limit, and rejects counts above the deck cap', async () => {
    const bigMarkdown = Array.from({ length: 60 }, (_v, i) => `- **Topic${i}x** means explanation number ${i} for lesson ${i}.`).join('\n');
    const bigCards = extractCards(bigMarkdown);
    expect(bigCards).toHaveLength(60);
    const bigConfig: TestConfig = { count: 60, types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'term' };
    const paperResponse = await post('/api/test', { sourceMarkdown: bigMarkdown, config: bigConfig, seed: 'all-60' });
    expect(paperResponse.statusCode).toBe(200);
    const paper = paperResponse.json() as TestPaper;
    expect(paper.questions).toHaveLength(60);
    const answers = perfectAnswers(paper, bigCards);
    const gradeResponse = await post('/api/test/grade', {
      sourceMarkdown: bigMarkdown, config: bigConfig, seed: 'all-60', testId: paper.testId, answers
    });
    expect(gradeResponse.statusCode).toBe(200);
    const graded = gradeResponse.json() as TestResult;
    expect(graded.total).toBe(60);
    expect(graded.correct).toBe(60);

    const overResponse = await post('/api/test', {
      sourceMarkdown: bigMarkdown, config: { ...bigConfig, count: MAX_CARDS + 1 }, seed: 'all-60'
    });
    expect(overResponse.statusCode).toBe(400);
  });

  it('runs a learn round and checks an answer server-side', async () => {
    const round = (await post('/api/learn/round', { sourceMarkdown: SAMPLE_MARKDOWN, mastery: {}, seed: 'l' })).json() as LearnRound;
    expect(round.questions.length).toBeGreaterThan(0);
    const q = round.questions[0]!;
    const card = cards.find((c) => c.id === q.cardId)!;
    const check = await post('/api/learn/answer', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      mastery: {},
      cardId: q.cardId,
      type: q.type,
      response: card.term
    });
    expect(check.statusCode).toBe(200);
    expect(check.json()).toMatchObject({ correct: true, expected: card.term, state: { mastery: { [card.id]: 1 } } });

    const unknown = await post('/api/learn/answer', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      mastery: {},
      cardId: 'card_0000000000000000',
      type: 'written',
      response: 'x'
    });
    expect(unknown.statusCode).toBe(404);
  });

  it('applies card edits on every endpoint without storing anything', async () => {
    const [first, second] = cards as [(typeof cards)[0], (typeof cards)[0]];
    const edits = {
      changed: { [first.id]: { term: 'Edited term', definition: 'Edited definition' } },
      deleted: [second.id],
      added: [{ term: 'Glycolysis', definition: 'Splits glucose into two pyruvate.' }]
    };
    const list = (await post('/api/cards', { sourceMarkdown: SAMPLE_MARKDOWN, edits })).json().cards as typeof cards;
    expect(list.find((c) => c.id === first.id)).toMatchObject({ term: 'Edited term', definition: 'Edited definition' });
    expect(list.some((c) => c.id === second.id)).toBe(false);
    const addedId = addedCardId('Glycolysis', 'Splits glucose into two pyruvate.');
    expect(list.some((c) => c.id === addedId)).toBe(true);

    const check = await post('/api/learn/answer', {
      sourceMarkdown: SAMPLE_MARKDOWN,
      edits,
      mastery: {},
      cardId: addedId,
      type: 'written',
      response: 'glycolysis'
    });
    expect(check.statusCode).toBe(200);
    expect(check.json().correct).toBe(true);

    // Without the edits the server knows nothing about the added card.
    const plain = await post('/api/learn/answer', { sourceMarkdown: SAMPLE_MARKDOWN, mastery: {}, cardId: addedId, type: 'written', response: 'glycolysis' });
    expect(plain.statusCode).toBe(404);
  });

  it('makes cards from added cards alone when the notes have none', async () => {
    const response = await post('/api/cards', { sourceMarkdown: 'plain words only here', edits: { added: [{ term: 'Osmosis', definition: 'Water crossing a membrane.' }] } });
    expect(response.statusCode).toBe(200);
    expect(response.json().cards).toHaveLength(1);
  });

  it('accepts the deleted card ids the client may accumulate, up to its 1,000-id cap', async () => {
    const deleted = Array.from({ length: MAX_CARDS + 1 }, (_value, index) => `card_${index.toString(16).padStart(16, '0')}`);
    const response = await post('/api/cards', { sourceMarkdown: SAMPLE_MARKDOWN, edits: { deleted } });
    expect(response.statusCode).toBe(200);
    expect(response.json().cards).toEqual(cards);
    const tooMany = Array.from({ length: 1_001 }, (_value, index) => `card_${index.toString(16).padStart(16, '0')}`);
    expect((await post('/api/cards', { sourceMarkdown: SAMPLE_MARKDOWN, edits: { deleted: tooMany } })).statusCode).toBe(400);
  });

  it('rejects malformed edits', async () => {
    for (const edits of [{ added: [{ term: '', definition: 'x' }] }, { deleted: ['not-an-id'] }, { renamed: {} }]) {
      const response = await post('/api/cards', { sourceMarkdown: SAMPLE_MARKDOWN, edits });
      expect(response.statusCode).toBe(400);
    }
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  checkRecallWithAi,
  parseRecallCheck,
  recalledFromVerdicts,
  recallCheckPrompt,
  recallWriteUp
} from '../../src/client/ai/recall';
import type { AiSettings } from '../../src/client/ai/connections';
import type { StudyCard } from '../../src/core/facts';
import { startMockAiServer, type MockAiServer } from '../e2e/mock-ai-server';

const CARD_A: StudyCard = {
  id: 'card_1111111111111111',
  kind: 'definition',
  term: 'Mitochondria',
  definition: 'Release energy through the electron transport chain.',
  context: 'Mitochondria release energy.',
  line: 2
};
const CARD_B: StudyCard = {
  id: 'card_2222222222222222',
  kind: 'definition',
  term: 'ATP',
  definition: 'The energy currency of the cell.',
  context: 'ATP carries energy.',
  line: 4
};
const CARDS = [CARD_A, CARD_B];

const ai = (baseUrl: string, model: string): AiSettings => ({
  connections: [
    {
      id: 'local',
      type: 'custom',
      name: 'Local',
      baseUrl,
      picked: [model],
      defaultModel: model,
      models: [],
      fetchedAt: null,
      disabled: false,
      test: null
    }
  ],
  active: { connectionId: 'local', model }
});

let mock: MockAiServer | null = null;
afterEach(async () => {
  await mock?.close();
  mock = null;
});

describe('recallWriteUp', () => {
  it('never splits a character that takes two UTF-16 units at the limit', () => {
    const text = `${'a'.repeat(5999)}𝄞bcdef`;
    const writeUp = recallWriteUp(text);
    expect(writeUp.endsWith('𝄞')).toBe(true);
    expect([...writeUp]).toHaveLength(6000);
  });
});

describe('AI recall check prompt and verdicts', () => {
  it('sends only the recalled section, its cards and the write-up', () => {
    const prompt = recallCheckPrompt('ONLY THIS SECTION\nMitochondria release energy.', CARDS, 'I remember the mitochondria.', 'Energy');
    expect(prompt.user).toContain('ONLY THIS SECTION');
    expect(prompt.user).toContain(CARD_A.id);
    expect(prompt.user).toContain('I remember the mitochondria.');
    expect(prompt.user).not.toContain('A different section');
    expect(prompt.system).toContain('JSON only');
  });

  it('requires exactly one known verdict with evidence for every card', () => {
    const good = JSON.stringify({
      verdicts: [
        { card: CARD_A.id, verdict: 'accurate', evidence: 'says mitochondria release energy' },
        { card: CARD_B.id, verdict: 'partial', evidence: 'names ATP only' }
      ]
    });
    expect(parseRecallCheck(good, [CARD_A.id, CARD_B.id])).toEqual([
      { cardId: CARD_A.id, verdict: 'accurate', evidence: 'says mitochondria release energy' },
      { cardId: CARD_B.id, verdict: 'partial', evidence: 'names ATP only' }
    ]);
    for (const bad of [
      'not json',
      JSON.stringify({ verdicts: [] }),
      JSON.stringify({ verdicts: [{ card: CARD_A.id, verdict: 'accurate', evidence: 'ok' }] }),
      JSON.stringify({
        verdicts: [
          { card: CARD_A.id, verdict: 'great', evidence: 'ok' },
          { card: CARD_B.id, verdict: 'missing', evidence: 'none' }
        ]
      }),
      JSON.stringify({
        verdicts: [
          { card: CARD_A.id, verdict: 'accurate', evidence: '' },
          { card: CARD_B.id, verdict: 'missing', evidence: 'none' }
        ]
      }),
      JSON.stringify({
        verdicts: [
          { card: CARD_A.id, verdict: 'accurate', evidence: 'ok' },
          { card: CARD_A.id, verdict: 'missing', evidence: 'none' }
        ]
      }),
      JSON.stringify({
        verdicts: [
          { card: CARD_A.id, verdict: 'accurate', evidence: 'ok', extra: true },
          { card: CARD_B.id, verdict: 'missing', evidence: 'none' }
        ]
      })
    ]) {
      expect(() => parseRecallCheck(bad, [CARD_A.id, CARD_B.id]), bad).toThrow();
    }
  });

  it('counts only accurate cards in strict mode and applies overrides', () => {
    const verdicts = [
      { cardId: CARD_A.id, verdict: 'accurate' as const, evidence: 'right' },
      { cardId: CARD_B.id, verdict: 'partial' as const, evidence: 'thin' }
    ];
    expect(recalledFromVerdicts(CARDS, verdicts, {}, true)).toEqual([CARD_A.id]);
    expect(recalledFromVerdicts(CARDS, verdicts, {}, false)).toEqual([CARD_A.id, CARD_B.id]);
    expect(recalledFromVerdicts(CARDS, verdicts, { [CARD_A.id]: 'incorrect' }, false)).toEqual([CARD_B.id]);
    expect(recalledFromVerdicts(CARDS, verdicts, { [CARD_B.id]: 'accurate' }, true)).toEqual([CARD_A.id, CARD_B.id]);
  });

  it('runs through the real provider adapter against the local mock server', async () => {
    mock = await startMockAiServer();
    const verdicts = await checkRecallWithAi({
      ai: ai(mock.baseUrl, 'mock-recall'),
      cards: CARDS,
      notes: 'ONLY THIS SECTION\nMitochondria release energy.',
      text: 'Mitochondria release energy; ATP carries it.',
      sectionTitle: 'Energy'
    });
    expect(verdicts.map((v) => [v.cardId, v.verdict])).toEqual([
      [CARD_A.id, 'accurate'],
      [CARD_B.id, 'partial']
    ]);
    const sent = mock.requests.filter((r) => r.url === '/v1/chat/completions');
    expect(sent).toHaveLength(1);
    const body = JSON.stringify(sent[0]?.body);
    expect(body).toContain('ONLY THIS SECTION');
    expect(body).not.toContain('A different section');
  });

  it('asks for enough output tokens to return a verdict for every card', async () => {
    mock = await startMockAiServer();
    const many = Array.from({ length: 40 }, (_, i) => ({
      ...CARD_A,
      id: `card_${String(i).padStart(16, '0')}`,
      term: `Term ${i}`
    }));
    await expect(
      checkRecallWithAi({
        ai: ai(mock.baseUrl, 'mock-recall-bad'),
        cards: many,
        notes: 'notes',
        text: 'write-up',
        sectionTitle: null
      })
    ).rejects.toThrow();
    const sent = mock.requests.filter((r) => r.url === '/v1/chat/completions');
    expect((sent[0]?.body as { max_tokens?: number } | undefined)?.max_tokens).toBeGreaterThan(1800);
  });

  it('rejects malformed provider output, so the caller keeps the local result', async () => {
    mock = await startMockAiServer();
    await expect(
      checkRecallWithAi({
        ai: ai(mock.baseUrl, 'mock-recall-bad'),
        cards: CARDS,
        notes: 'notes',
        text: 'write-up',
        sectionTitle: null
      })
    ).rejects.toThrow(/did not cover exactly|expected verdict|readable JSON/);
  });

  it('aborts a check without returning verdicts', async () => {
    mock = await startMockAiServer();
    const controller = new AbortController();
    const pending = checkRecallWithAi({
      ai: ai(mock.baseUrl, 'mock-delay'),
      cards: CARDS,
      notes: 'notes',
      text: 'write-up',
      sectionTitle: null,
      signal: controller.signal
    });
    setTimeout(() => controller.abort(), 40);
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

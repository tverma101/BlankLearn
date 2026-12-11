import { describe, expect, it } from 'vitest';
import { estimateContext, MAX_REPLY_TOKENS, overageMessage } from '../../src/client/ai/context';
import { buildRequest } from '../../src/client/ai/providers';
import type { ModelInfo } from '../../src/client/ai/providers';

const WIN = { context: 5000 } as ModelInfo;
const HUGE = { context: 200_000 } as ModelInfo;
const turn = (content: string) => ({ role: 'user' as const, content, at: 0 });

describe('the reply cap', () => {
  it('is one fixed size, sent with every request', () => {
    expect(MAX_REPLY_TOKENS).toBe(8192);
    expect(JSON.parse(buildRequest({ provider: 'anthropic', model: 'm', apiKey: 'k', system: '', messages: [{ role: 'user', content: 'hi' }], maxTokens: MAX_REPLY_TOKENS }).init.body)).toMatchObject({ max_tokens: 8192 });
  });
});

describe('estimateContext', () => {
  it('reports over only against a known window the request does not fit', () => {
    expect(estimateContext({ system: 's'.repeat(40_000), messages: [], info: WIN }).over).toBe(true);
    expect(estimateContext({ system: 's'.repeat(40_000), messages: [], info: HUGE }).over).toBe(false);
    expect(estimateContext({ system: 's'.repeat(400_000), messages: [] }).over).toBe(false);
  });

  it('never over-reports the reserved reply', () => {
    const e = estimateContext({ system: '', messages: [turn('hello')], info: HUGE });
    expect(e.over).toBe(false);
    expect(e.outputTokens).toBe(MAX_REPLY_TOKENS);
  });

  it('counts the draft and several turns, and the tools', () => {
    const base = estimateContext({ system: '', messages: [turn('a'.repeat(400))], info: HUGE });
    const withDraft = estimateContext({ system: '', messages: [turn('a'.repeat(400))], draft: 'b'.repeat(400), info: HUGE });
    expect(withDraft.inputTokens).toBeGreaterThan(base.inputTokens);
    const withTools = estimateContext({ system: '', messages: [], tools: [{ name: 't'.repeat(400) }], info: HUGE });
    expect(withTools.inputTokens).toBeGreaterThan(0);
  });
});

describe('overageMessage', () => {
  it('is one short human sentence naming the model', () => {
    const e = estimateContext({ system: 's'.repeat(40_000), messages: [], info: { ...WIN, id: 'big-model' } });
    expect(overageMessage(e)).toBe('This is too long for big-model. Remove an attachment or start a new chat.');
  });

  it('falls back to a plain name when the provider gave none', () => {
    const e = estimateContext({ system: 's'.repeat(40_000), messages: [], info: WIN });
    expect(overageMessage(e)).toBe('This is too long for this model. Remove an attachment or start a new chat.');
  });
});

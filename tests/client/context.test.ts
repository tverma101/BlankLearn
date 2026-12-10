import { describe, expect, it } from 'vitest';
import {
  costNeedsConfirmation,
  DEFAULT_OUTPUT_TOKENS,
  estimateContext,
  estimateLine,
  overageMessage
} from '../../src/client/ai/context';
import { buildRequest, type ChatRequest } from '../../src/client/ai/providers';
import { parseSettings } from '../../src/client/settings';

const req = (maxTokens: number): ChatRequest => ({
  provider: 'openai',
  model: 'gpt-test',
  apiKey: 'sk-test',
  system: '',
  messages: [{ role: 'user', content: 'hi' }],
  maxTokens
});

describe('context and cost estimates', () => {
  it('counts long notes and histories, and explains a known-window overage without cutting text', () => {
    const longNotes = `# Notes\n\n${'cell biology '.repeat(20_000)}`;
    const history = Array.from({ length: 20 }, (_, i) => ({ role: 'user' as const, content: `question ${i} ${'detail '.repeat(500)}` }));
    const estimate = estimateContext({
      system: longNotes,
      messages: history,
      draft: 'what next?',
      maxOutputTokens: 4096,
      info: { id: 'small', context: 8_000 }
    });
    expect(estimate.inputTokens).toBeGreaterThan(8_000);
    expect(estimate.over).toBe(true);
    expect(estimate.overBy).toBe(estimate.totalTokens - 8_000);
    const message = overageMessage(estimate);
    expect(message).toContain('To fit, remove the');
    expect(message).toContain('oldest turn');
    expect(message).toContain('You “question 0');
    expect(message).not.toContain('Nothing is being removed automatically');
    expect(estimateLine(estimate)).toContain('input');
    expect(estimateLine(estimate)).toContain('context');
  });

  it('names the exact notes section and turns a fitting request leaves out', () => {
    const notes = 'x'.repeat(4_000);
    const estimate = estimateContext({
      system: notes,
      messages: [
        { role: 'user', content: 'earlier question' },
        { role: 'assistant', content: 'earlier answer' },
        { role: 'user', content: 'Explain cells' }
      ],
      maxOutputTokens: 256,
      info: { id: 'small', context: 500 },
      sections: [{ kind: 'notes', label: 'Cells', text: notes }]
    });
    const message = overageMessage(estimate);
    expect(message).toContain('To fit, remove the 2 oldest turns (You “earlier question”, AI “earlier answer”)');
    expect(message).toContain('notes “Cells”');
    expect(message).toContain('Nothing is removed or sent automatically');
    expect(message).not.toContain('Nothing is being removed automatically');
  });

  it('never claims a hard limit when the model window is unknown', () => {
    const estimate = estimateContext({
      system: 'x'.repeat(400_000),
      messages: [],
      maxOutputTokens: 8192,
      info: { id: 'unknown' }
    });
    expect(estimate.contextWindow).toBeUndefined();
    expect(estimate.over).toBe(false);
    expect(estimate.overBy).toBe(0);
    expect(estimate.priceKnown).toBe(false);
    expect(estimate.cost).toBeUndefined();
  });

  it('estimates OpenRouter cost from cached prices and warns only above the threshold', () => {
    const estimate = estimateContext({
      system: 'word '.repeat(1_000),
      messages: [{ role: 'user', content: 'explain' }],
      maxOutputTokens: 4_096,
      info: { id: 'priced', context: 200_000, priceIn: 1, priceOut: 2 }
    });
    expect(estimate.priceKnown).toBe(true);
    expect(estimate.cost).toBeCloseTo((estimate.inputTokens * 1 + 4_096 * 2) / 1_000_000);
    expect(costNeedsConfirmation(estimate, estimate.cost! / 2)).toBe(true);
    expect(costNeedsConfirmation(estimate, estimate.cost! * 2)).toBe(false);
    expect(costNeedsConfirmation(estimate, 0)).toBe(false);
  });

  it('saves a clamped non-secret output cap and passes it through the provider request', () => {
    expect(parseSettings(null).maxOutputTokens).toBe(DEFAULT_OUTPUT_TOKENS);
    expect(parseSettings(JSON.stringify({ maxOutputTokens: 999_999 })).maxOutputTokens).toBe(8_192);
    expect(parseSettings(JSON.stringify({ maxOutputTokens: 1 })).maxOutputTokens).toBe(256);
    expect(parseSettings(JSON.stringify({ costWarnUsd: -2 })).costWarnUsd).toBe(0);
    expect(parseSettings(JSON.stringify({ costWarnUsd: 999 })).costWarnUsd).toBe(100);

    const call = buildRequest(req(1_024));
    const body = JSON.parse(String(call.init.body));
    expect(body.max_tokens).toBe(1_024);
    expect(body.messages.at(-1)).toEqual({ role: 'user', content: 'hi' });
    expect(JSON.stringify(body)).not.toContain('sk-test');
    expect((call.init.headers as Record<string, string>).authorization).toBe('Bearer sk-test');
  });
});

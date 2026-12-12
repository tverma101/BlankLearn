import { describe, expect, it } from 'vitest';
import { compactionCut, historyBudget, isTooLong, messagesAfter, parseSummary, summarizeHistory, summaryBlock, summaryInput, usableSummary } from '../../src/client/ai/compaction';
import type { ChatMessage } from '../../src/client/ai/chat';
import { AiError } from '../../src/client/ai/providers';

const KEY = 'sk-test-1234567890abcdef';
/** `count` messages of about `tokens` tokens each, taking turns, at 1, 2, 3… */
const chat = (count: number, tokens: number): ChatMessage[] =>
  Array.from({ length: count }, (_, i) => ({ role: i % 2 ? ('assistant' as const) : ('user' as const), content: `${i + 1} `.padEnd(tokens * 4, 'x'), at: i + 1 }));
const reply = (text: string) => (async () => new Response(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\ndata: [DONE]\n\n`)) as unknown as typeof fetch;
const TARGET = { provider: 'openai' as const, model: 'm', apiKey: KEY, baseUrl: '' };

describe('how much of a long chat is sent', () => {
  it('gives history what the window leaves, within limits', () => {
    expect(historyBudget(undefined, 5_000)).toBe(24_000);
    expect(historyBudget(1_000_000, 5_000)).toBe(48_000);
    expect(historyBudget(32_000, 5_000)).toBe(32_000 - 5_000 - 8_192);
    expect(historyBudget(8_000, 5_000)).toBe(1_000);
  });

  it('leaves a chat that fits alone', () => {
    expect(compactionCut(chat(9, 100), 1_000)).toBe(0);
  });

  it('keeps the newest turns from a question on, with room to grow', () => {
    const messages = chat(21, 100);
    const cut = compactionCut(messages, 1_000);
    const kept = messages.slice(cut);
    expect(kept[0]!.role).toBe('user');
    expect(kept.length).toBeGreaterThan(1);
    expect(kept.length * 100).toBeLessThanOrEqual(400);
    expect(compactionCut(kept, 1_000)).toBe(0);
  });

  it('never takes the last question, even when it is too long alone', () => {
    expect(compactionCut(chat(3, 2_000), 1_000)).toBe(2);
    expect(compactionCut(chat(1, 2_000), 1_000)).toBe(0);
  });
});

describe('the summary', () => {
  it('covers up to the last message it was made from, and carries the earlier one on', async () => {
    const prior = { text: 'Studies cells.', through: 2 };
    expect(summaryInput(chat(4, 10), prior, 1_000)).toMatch(/^Summary of what came before:\nStudies cells\.\n\nLearner: 1/);
    const made = await summarizeHistory(TARGET, chat(4, 10), prior, 1_000, new AbortController().signal, reply(`  - Likes cells ${KEY}\n`));
    expect(made).toEqual({ text: '- Likes cells [your key]', through: 4 });
    expect(summaryBlock(made)).toContain('<summary>\n- Likes cells');
    expect(messagesAfter(chat(6, 10), made).map((m) => m.at)).toEqual([5, 6]);
  });

  it('fits long messages into the size of the history it replaces', () => {
    expect(summaryInput(chat(10, 5_000), null, 1_000).length).toBeLessThan(1_000 * 4 + 600);
  });

  it('fails when the model sends nothing', async () => {
    await expect(summarizeHistory(TARGET, chat(2, 10), null, 1_000, new AbortController().signal, reply(''))).rejects.toBeInstanceOf(AiError);
  });

  it('is dropped once the chat goes back to before its end', () => {
    const summary = { text: 's', through: 4 };
    expect(usableSummary(chat(4, 1), summary)).toBe(summary);
    expect(usableSummary(chat(3, 1), summary)).toBeNull();
    expect(usableSummary([], summary)).toBeNull();
  });

  it('is checked when loaded', () => {
    expect(parseSummary({ text: 'ok', through: 3, extra: 1 })).toEqual({ text: 'ok', through: 3 });
    for (const bad of [null, 'x', { text: '', through: 3 }, { text: 'x' }, { text: 'x', through: NaN }]) expect(parseSummary(bad)).toBeUndefined();
  });
});

describe('telling a length refusal from other errors', () => {
  it('reads the status and the wording', () => {
    expect(isTooLong(new AiError("This model's maximum context length is 8192 tokens", 400))).toBe(true);
    expect(isTooLong(new AiError('prompt is too long: 210000 tokens', 400))).toBe(true);
    expect(isTooLong(new AiError('Payload', 413))).toBe(true);
    expect(isTooLong(new AiError('Too many tokens per minute: rate limit', 429))).toBe(false);
    expect(isTooLong(new AiError('Invalid model', 400))).toBe(false);
    expect(isTooLong(new Error('prompt is too long'))).toBe(false);
  });
});

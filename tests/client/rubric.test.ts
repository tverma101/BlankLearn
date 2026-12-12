import { afterEach, describe, expect, it } from 'vitest';
import {
  RubricMarkError,
  markWithAi,
  parseRubricMark,
  rubricCriteria,
  rubricPrompt,
  rubricSend
} from '../../src/client/ai/rubric';
import type { AiSettings } from '../../src/client/ai/connections';
import { startMockAiServer, type MockAiServer } from '../e2e/mock-ai-server';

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

describe('rubric criteria and send summary', () => {
  it('numbers one criterion per line and strips list marks', () => {
    expect(rubricCriteria('- A clear thesis\n2. Evidence used\n\nConclusion follows')).toEqual([
      { id: 'c1', text: 'A clear thesis' },
      { id: 'c2', text: 'Evidence used' },
      { id: 'c3', text: 'Conclusion follows' }
    ]);
    expect(rubricCriteria('   \n')).toEqual([]);
  });

  it('summarises exactly what will be sent, including truncation', () => {
    const long = Array.from({ length: 5000 }, () => 'word').join(' ');
    const send = rubricSend(long, 'Thesis\nEvidence', 'note words here');
    expect(send.criteria).toBe(2);
    expect(send.noteWords).toBe(3);
    expect(send.truncated).toBe(true);
    expect(send.words).toBeLessThan(send.totalWords);
  });

  it('builds a prompt with only the answer, rubric and optional notes', () => {
    const without = rubricPrompt('My answer text.', 'Thesis\nEvidence', null);
    expect(without.user).toContain('My answer text.');
    expect(without.user).toContain('c1: Thesis');
    expect(without.user).not.toContain('<notes>');
    const withNotes = rubricPrompt('My answer text.', 'Thesis', 'SOME NOTE TEXT');
    expect(withNotes.user).toContain('SOME NOTE TEXT');
    expect(withNotes.system).toContain('as advice');
  });
});

describe('rubric mark parsing', () => {
  const good = JSON.stringify({
    marks: [
      { criterion: 'c1', verdict: 'strong', evidence: 'clear claim', suggestion: 'support it' },
      { criterion: 'c2', verdict: 'developing', evidence: 'one example', suggestion: 'add another' }
    ]
  });

  it('accepts strict JSON, bare or fenced, in rubric order', () => {
    expect(parseRubricMark(good, ['c1', 'c2'])).toHaveLength(2);
    expect(parseRubricMark('```json\n' + good + '\n```', ['c1', 'c2'])[0]?.verdict).toBe('strong');
    const reversed = JSON.stringify({ marks: JSON.parse(good).marks.reverse() });
    expect(parseRubricMark(reversed, ['c1', 'c2']).map((m) => m.criterion)).toEqual(['c1', 'c2']);
  });

  it('refuses anything else rather than guessing', () => {
    for (const bad of [
      'not json',
      JSON.stringify({ marks: [] }),
      JSON.stringify({ marks: [{ criterion: 'c1', verdict: 'strong', evidence: 'x', suggestion: 'y' }] }),
      JSON.stringify({
        marks: [
          { criterion: 'c1', verdict: 'brilliant', evidence: 'x', suggestion: 'y' },
          { criterion: 'c2', verdict: 'sound', evidence: 'x', suggestion: 'y' }
        ]
      }),
      JSON.stringify({
        marks: [
          { criterion: 'c9', verdict: 'strong', evidence: 'x', suggestion: 'y' },
          { criterion: 'c2', verdict: 'sound', evidence: 'x', suggestion: 'y' }
        ]
      }),
      JSON.stringify({
        marks: [
          { criterion: 'c1', verdict: 'strong', evidence: 'x', suggestion: 'y' },
          { criterion: 'c1', verdict: 'sound', evidence: 'x', suggestion: 'y' }
        ]
      }),
      JSON.stringify({
        marks: [
          { criterion: 'c1', verdict: 'strong', evidence: '', suggestion: 'y' },
          { criterion: 'c2', verdict: 'sound', evidence: 'x', suggestion: 'y' }
        ]
      }),
      JSON.stringify({
        marks: [
          { criterion: 'c1', verdict: 'strong', evidence: 'x', suggestion: 'y', grade: 'A' },
          { criterion: 'c2', verdict: 'sound', evidence: 'x', suggestion: 'y' }
        ]
      })
    ]) {
      expect(() => parseRubricMark(bad, ['c1', 'c2']), bad).toThrow(RubricMarkError);
    }
  });
});

describe('marking through the mock provider', () => {
  it('returns advice marks for exactly the rubric criteria', async () => {
    mock = await startMockAiServer();
    const marks = await markWithAi({
      ai: ai(mock.baseUrl, 'mock-rubric'),
      answer: 'A long answer with a clear claim but one example.',
      rubric: 'A clear thesis\nEvidence for each point',
      notes: null
    });
    expect(marks.map((m) => [m.criterion, m.verdict])).toEqual([
      ['c1', 'strong'],
      ['c2', 'developing']
    ]);
    const sent = JSON.stringify(mock.requests.map((r) => r.body ?? {}));
    expect(sent).toContain('A long answer with a clear claim');
    expect(sent).toContain('Evidence for each point');
  });

  it('refuses before sending when there is no rubric', async () => {
    mock = await startMockAiServer();
    await expect(
      markWithAi({ ai: ai(mock.baseUrl, 'mock-rubric'), answer: 'text', rubric: '  \n ', notes: null })
    ).rejects.toThrow('Write the rubric first');
    expect(mock.requests.filter((r) => r.url?.includes('chat/completions'))).toHaveLength(0);
  });
});

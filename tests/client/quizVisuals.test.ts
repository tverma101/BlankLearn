import { describe, expect, it } from 'vitest';
import { quizFromReply } from '../../src/client/ai/quizBlock';
import { createQuiz, parseQuiz, quizToCsv } from '../../src/client/quizzes';

const plotFence = '```plot\n{"title": "squares", "fns": ["x^2"]}\n```';
const quizBlock = (questions: unknown[]) => '```quiz\n' + JSON.stringify({ title: 'Reading graphs', questions }) + '\n```';

describe('visual fences inside quiz questions', () => {
  it('keeps a plot fence written inside the prompt string intact', () => {
    const parsed = quizFromReply(
      quizBlock([
        {
          prompt: `Read the chart: what is the value at x=3?\n\n${plotFence}`,
          choices: ['9', '6', '3'],
          answer: 0,
          why: '3 squared is 9.'
        }
      ])
    );
    expect(parsed?.questions[0]?.prompt).toContain('```plot');
    expect(parsed?.questions[0]?.prompt).toContain('x^2');
    expect(parsed?.questions[0]?.answer).toBe(0);
  });

  it('keeps a visual fence inside the explanation string intact', () => {
    const parsed = quizFromReply(
      quizBlock([
        {
          prompt: 'Which step is missing from this diagram?',
          choices: ['Photosynthesis', 'Respiration'],
          answer: 0,
          why: 'The arrow is replaced in this diagram:\n\n```mermaid\nflowchart TD\n  A --> B\n```'
        }
      ])
    );
    expect(parsed?.questions[0]?.why).toContain('```mermaid');
    expect(parsed?.questions[0]?.prompt).toBe('Which step is missing from this diagram?');
  });

  it('appends a visual field to the prompt as a fence (the existing path)', () => {
    const parsed = quizFromReply(
      quizBlock([
        { prompt: 'What is y at x=2?', choices: ['4', '2'], answer: 0, visual: { kind: 'plot', fns: ['x^2'] } }
      ])
    );
    expect(parsed?.questions[0]?.prompt).toContain('```plot');
    expect(parsed?.questions[0]?.prompt).toContain('x^2');
  });

  it('round-trips through a saved quiz and a backup-shaped JSON copy', () => {
    const parsed = quizFromReply(
      quizBlock([{ prompt: `Read the chart.\n\n${plotFence}`, choices: ['9', '6'], answer: 0 }])
    )!;
    const saved = createQuiz({ title: parsed.title, questions: parsed.questions });
    expect(saved).not.toBeNull();
    // Backup stores the quizzes key as JSON; parsing it back must not lose the fence.
    const restored = parseQuiz(JSON.parse(JSON.stringify(saved)));
    expect(restored?.questions[0]?.prompt).toContain('```plot');
    expect(restored?.questions[0]?.choices).toEqual(['9', '6']);
  });

  it('degrades to fence text in CSV export', () => {
    const parsed = quizFromReply(quizBlock([{ prompt: `Read the chart.\n\n${plotFence}`, choices: ['9', '6'], answer: 0 }]))!;
    const csv = quizToCsv({ questions: parsed.questions });
    expect(csv).toContain('plot');
    expect(csv).toContain('x^2');
  });
});

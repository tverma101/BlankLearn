import { describe, expect, it } from 'vitest';
import { QUIZ_FORMAT, quizFromReply, splitAtQuiz } from '../../src/client/ai/quizBlock';

const quizJson = {
  title: 'Cells',
  questions: [
    { prompt: 'Which organelle makes ATP?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: 'It makes ATP.' },
    { prompt: 'Where is DNA held?', choices: ['Nucleus', 'Ribosome'], answer: 0, why: 'The nucleus holds DNA.' }
  ]
};

describe('QUIZ_FORMAT', () => {
  it('asks for one quiz block of JSON', () => {
    expect(QUIZ_FORMAT).toContain('```quiz');
    expect(QUIZ_FORMAT).toContain('"questions"');
    expect(QUIZ_FORMAT).toContain('"right": "..."');
  });

  it('keeps live progress charts out of quizzes', () => {
    expect(QUIZ_FORMAT).not.toMatch(/vega-lite, stats/);
    expect(QUIZ_FORMAT).toContain('Never use stats in a quiz');
  });
});

describe('quizFromReply', () => {
  it('takes the right choice by its text, over a miscounted position', () => {
    const block = (fields: object) => `\`\`\`quiz\n${JSON.stringify({ questions: [{ prompt: 'Q?', choices: ['`super`', '`this`', '4'], ...fields }] })}\n\`\`\``;
    expect(quizFromReply(block({ right: '`this`', answer: 0 }))?.questions[0]?.answer).toBe(1);
    expect(quizFromReply(block({ right: 'this' }))?.questions[0]?.answer).toBe(1);
    expect(quizFromReply(block({ right: 4 }))?.questions[0]?.answer).toBe(2);
    expect(quizFromReply(block({ right: 'none of these' }))).toBeNull();
    // Replies saved before this still give a position.
    expect(quizFromReply(block({ answer: 1 }))?.questions[0]?.answer).toBe(1);
  });

  it('reads a quiz block', () => {
    const text = `Here you go.\n\n\`\`\`quiz\n${JSON.stringify(quizJson)}\n\`\`\`\nDone.`;
    const quiz = quizFromReply(text);
    expect(quiz?.title).toBe('Cells');
    expect(quiz?.questions).toHaveLength(2);
    expect(quiz?.questions[0]).toEqual({ prompt: 'Which organelle makes ATP?', choices: ['Nucleus', 'Mitochondria'], answer: 1, why: 'It makes ATP.' });
  });

  it('reads a bare array and a json fence that holds a quiz', () => {
    const bare = quizFromReply(JSON.stringify(quizJson.questions));
    expect(bare?.questions).toHaveLength(2);
    const fenced = quizFromReply(`\`\`\`json\n${JSON.stringify(quizJson)}\n\`\`\``);
    expect(fenced?.title).toBe('Cells');
  });

  it('keeps a true/false question whose answer is a boolean', () => {
    const text = '```quiz\n{"title":"T","questions":[{"prompt":"The sky is blue.","choices":["True","False"],"answer":true,"why":"It is."},{"prompt":"Water boils at 50 C.","choices":["True","False"],"answer":false,"why":"It boils at 100 C."}]}\n```';
    const quiz = quizFromReply(text);
    expect(quiz?.questions).toHaveLength(2);
    expect(quiz?.questions[0]?.answer).toBe(0);
    expect(quiz?.questions[1]?.answer).toBe(1);
  });

  it('tolerates trailing commas', () => {
    const text = '```quiz\n{"title":"Cells","questions":[{"prompt":"Q?","choices":["a","b",],"answer":0,"why":"w",},]}\n```';
    expect(quizFromReply(text)?.questions[0]?.prompt).toBe('Q?');
  });

  it('accepts the answer as a letter or as the choice text', () => {
    const byLetter = quizFromReply(
      '```quiz\n{"questions":[{"prompt":"Q?","choices":["a","b","c"],"answer":"B"}]}\n```'
    );
    expect(byLetter?.questions[0]?.answer).toBe(1);
    const byText = quizFromReply(
      '```quiz\n{"questions":[{"prompt":"Q?","choices":["a","b","c"],"answer":"c"}]}\n```'
    );
    expect(byText?.questions[0]?.answer).toBe(2);
  });

  it('accepts question, options and explanation aliases', () => {
    const quiz = quizFromReply(
      '```quiz\n{"title":"T","questions":[{"question":"Q?","options":["a","b"],"answer":1,"explanation":"because"}]}\n```'
    );
    expect(quiz?.questions[0]).toEqual({ prompt: 'Q?', choices: ['a', 'b'], answer: 1, why: 'because' });
  });

  it('returns the finished questions of a half-streamed block', () => {
    const half = '```quiz\n{"title":"Cells","questions":[{"prompt":"One?","choices":["a","b"],"answer":0,"why":"w"},{"prompt":"Two is still arrivi';
    const quiz = quizFromReply(half);
    expect(quiz?.title).toBe('Cells');
    expect(quiz?.questions.map((q) => q.prompt)).toEqual(['One?']);
  });

  it('returns null when there is no usable quiz', () => {
    expect(quizFromReply('Just prose, no quiz here.')).toBeNull();
    expect(quizFromReply('```quiz\n{"questions":[{"prompt":"Q?","choices":["only"],"answer":0}]}\n```')).toBeNull();
    expect(quizFromReply('```json\n{"not":"a quiz"}\n```')).toBeNull();
  });

  it('drops questions parseQuestion rejects, like duplicate choices', () => {
    const quiz = quizFromReply(
      '```quiz\n{"questions":[{"prompt":"Bad?","choices":["a","A"],"answer":0},{"prompt":"Good?","choices":["a","b"],"answer":0}]}\n```'
    );
    expect(quiz?.questions.map((q) => q.prompt)).toEqual(['Good?']);
  });
});

describe('splitAtQuiz', () => {
  it('splits the text around the first quiz block', () => {
    const text = `Before.\n\n\`\`\`quiz\n${JSON.stringify(quizJson)}\n\`\`\`\n\nAfter.`;
    expect(splitAtQuiz(text)).toEqual({ before: 'Before.', after: 'After.' });
  });

  it('keeps the whole text as before when there is no quiz block', () => {
    expect(splitAtQuiz('Just prose.')).toEqual({ before: 'Just prose.', after: '' });
  });

  it('runs an unclosed block to the end of the text', () => {
    const text = 'Before.\n\n```quiz\n{"questions":[{"prompt":"Q?","choices":["a","b"],"answer":0}]}';
    expect(splitAtQuiz(text)).toEqual({ before: 'Before.', after: '' });
  });

  it('drops a second quiz block from the after text', () => {
    const block = '```quiz\n{"questions":[{"prompt":"Q?","choices":["a","b"],"answer":0}]}\n```';
    const text = `Start\n\n${block}\n\nmiddle\n\n${block}\n\nend`;
    const after = splitAtQuiz(text).after;
    expect(after).toMatch(/^middle\s+end$/);
    expect(after).not.toContain('```');
  });
});

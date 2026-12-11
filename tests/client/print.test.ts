import { describe, expect, it } from 'vitest';
import { parseCsv } from '../../src/client/cardIO';
import { backOrder, chunk } from '../../src/client/print';
import { quizToCsv, type Quiz } from '../../src/client/quizzes';

describe('print layout helpers', () => {
  it('chunks cards into sheets of eight', () => {
    expect(chunk([1, 2, 3, 4, 5, 6, 7, 8, 9], 8)).toEqual([
      [1, 2, 3, 4, 5, 6, 7, 8],
      [9]
    ]);
    expect(chunk([], 8)).toEqual([]);
  });

  it('mirrors every row of two for duplex backs', () => {
    expect(backOrder([1, 2, 3, 4, 5])).toEqual([2, 1, 4, 3, 5]);
    expect(backOrder(['a'])).toEqual(['a']);
    expect(backOrder([])).toEqual([]);
  });
});

describe('quiz CSV', () => {
  const quiz: Pick<Quiz, 'questions'> = {
    questions: [
      {
        prompt: 'Which organelle, "the powerhouse", makes ATP?',
        choices: ['Nucleus', 'Mitochondria'],
        answer: 1,
        why: 'It runs respiration, mostly.'
      },
      { prompt: 'Water formula?', choices: ['CO2', 'H2O', 'O2', 'N2'], answer: 1, why: '' }
    ]
  };

  it('writes a header and one row per question', () => {
    const csv = quizToCsv(quiz);
    expect(csv.endsWith('\n')).toBe(true);
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual([
      'prompt',
      'choice_a',
      'choice_b',
      'choice_c',
      'choice_d',
      'choice_e',
      'choice_f',
      'answer',
      'answer_text',
      'why'
    ]);
    expect(rows).toHaveLength(3);
  });

  it('quotes fields with commas and quotes, and pads missing choices', () => {
    const rows = parseCsv(quizToCsv(quiz));
    expect(rows[1]?.[0]).toBe('Which organelle, "the powerhouse", makes ATP?');
    expect(rows[1]?.[7]).toBe('B');
    expect(rows[1]?.[8]).toBe('Mitochondria');
    expect(rows[1]?.[9]).toBe('It runs respiration, mostly.');
    expect(rows[1]?.[5]).toBe('');
    expect(rows[2]?.[7]).toBe('B');
    expect(rows[2]?.[8]).toBe('H2O');
  });
});

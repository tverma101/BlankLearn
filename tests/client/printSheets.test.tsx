// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TestPaper, TestResult } from '../../src/core/study';
import { extractCards } from '../../src/core/facts';
import { saveMedia } from '../../src/client/media';
import SetCards from '../../src/client/components/SetCards';
import { pickMore } from './studyPage';
import {
  CardsPrintSheet,
  NotePrintSheet,
  PracticeTestPrintSheet,
  QuizPrintSheet
} from '../../src/client/components/PrintSheets';

afterEach(cleanup);

const cellTexts = (root: HTMLElement, selector: string) =>
  [...root.querySelectorAll(`${selector} .print-card-cell`)].map((c) => c.textContent ?? '');
const cellNums = (root: HTMLElement, selector: string) =>
  [...root.querySelectorAll(`${selector} .print-card-num`)].map((c) => c.textContent ?? '');

describe('cut-out cards print sheet', () => {
  it('prints fronts then backs mirrored per row, so a long-edge duplex lines up', () => {
    const cards = [
      { term: 'Alpha', definition: 'first definition' },
      { term: 'Beta', definition: 'second definition' },
      { term: 'Gamma', definition: 'third definition' }
    ];
    const { container } = render(<CardsPrintSheet title="Greek" cards={cards} />);

    const fronts = cellTexts(container, '.print-cards-front');
    expect(fronts).toHaveLength(8);
    expect(fronts[0]).toContain('Alpha');
    expect(fronts[1]).toContain('Beta');
    expect(fronts[2]).toContain('Gamma');
    expect(fronts[3]).toBe('');

    // Backs: each row of two mirrors (2 behind 1), and card 3 is alone in
    // its row, so its back prints in the right cell behind its front.
    const backs = cellTexts(container, '.print-cards-back');
    expect(backs).toHaveLength(8);
    expect(backs[0]).toContain('second definition');
    expect(backs[1]).toContain('first definition');
    expect(backs[2]).toBe('');
    expect(backs[3]).toContain('third definition');

    // Every back carries the number of the front it belongs behind.
    expect(cellNums(container, '.print-cards-front')).toEqual(['1', '2', '3']);
    expect(cellNums(container, '.print-cards-back')).toEqual(['2', '1', '3']);

    expect(screen.getByLabelText('Cards front, sheet 1 of 1')).toBeTruthy();
    expect(screen.getByLabelText('Cards back, sheet 1 of 1')).toBeTruthy();
  });

  it('starts a fresh front/back pair after eight cards', () => {
    const cards = Array.from({ length: 9 }, (_v, i) => ({
      term: `Term ${i + 1}`,
      definition: `Definition ${i + 1}`
    }));
    const { container } = render(<CardsPrintSheet cards={cards} />);
    expect(screen.getByLabelText('Cards front, sheet 2 of 2')).toBeTruthy();
    expect(screen.getByLabelText('Cards back, sheet 2 of 2')).toBeTruthy();
    const frontNums = cellNums(container, '.print-cards-front');
    expect(frontNums).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    // Sheet 2 back mirrors its single row of two (9 and the empty cell).
    expect(cellNums(container, '.print-cards-back')).toEqual(['2', '1', '4', '3', '6', '5', '8', '7', '9']);
  });

  it('renders nothing without cards', () => {
    const { container } = render(<CardsPrintSheet cards={[]} />);
    expect(container.querySelector('.print-cards-page')).toBeNull();
  });
});

describe('quiz print sheet', () => {
  const questions = [
    { prompt: 'Which organelle makes ATP?', choices: ['Nucleus', 'Mitochondria', 'Ribosome'], answer: 1, why: 'Mitochondria run the Krebs cycle.' },
    { prompt: 'Water is made of?', choices: ['H2O', 'CO2'], answer: 0, why: '' }
  ];

  it('prints the test first and the answers on a separate sheet', () => {
    const { container } = render(<QuizPrintSheet title="Cells" questions={questions} />);
    const test = container.querySelector('.print-test-sheet');
    const answers = container.querySelector('.print-answer-sheet');
    expect(test).toBeTruthy();
    expect(answers).toBeTruthy();
    expect(test?.compareDocumentPosition(answers as Node) ?? 0).toBeTruthy();

    // Questions and lettered choices on the test pages.
    expect(test?.textContent).toContain('Which organelle makes ATP?');
    const at = /([A-F])\. Mitochondria/.exec(test?.textContent ?? '')?.[1];
    expect(at).toBeTruthy();

    // The explanation lives only on the answer sheet.
    expect(test?.textContent).not.toContain('Krebs cycle');
    expect(answers?.textContent).toContain('Answer sheet');
    expect(answers?.textContent).toContain(`1. ${at} — Mitochondria`);
    expect(answers?.textContent).toContain('Mitochondria');
    expect(answers?.textContent).toContain('Krebs cycle');
    expect(answers?.textContent).toMatch(/2\. [A-F] — /);
  });

  it('mixes the choices, and the answer sheet gives the letter as printed', () => {
    const many = Array.from({ length: 12 }, (_, n) => ({ prompt: `Question about topic ${n}?`, choices: [`Right ${n};`, 'Wrong', 'Other', 'Last'], answer: 0, why: '' }));
    const { container } = render(<QuizPrintSheet title="T" questions={many} />);
    const test = container.querySelector('.print-test-sheet')?.textContent ?? '';
    const answers = container.querySelector('.print-answer-sheet')?.textContent ?? '';
    const letters = many.map((_, n) => new RegExp(`([A-D])\\. Right ${n};`).exec(test)?.[1]);
    letters.forEach((at, n) => expect(answers).toContain(`${n + 1}. ${at} — Right ${n};`));
    expect(new Set(letters).size).toBeGreaterThan(2);
  });
});

const paper: TestPaper = {
  testId: 'test-1',
  warnings: [],
  questions: [
    { id: 'q1', type: 'written', answerSide: 'term', prompt: 'Energy currency of the cell' },
    { id: 'q2', type: 'choice', answerSide: 'term', prompt: 'Which organelle makes ATP?', options: ['Nucleus', 'Mitochondria', 'Ribosome'] },
    { id: 'q3', type: 'true-false', answerSide: 'definition', prompt: 'True or false?', shown: 'Mitochondria make ATP.' },
    { id: 'q4', type: 'matching', answerSide: 'definition', prompts: ['ATP', 'DNA'], options: ['energy currency', 'genetic material', 'waste'] }
  ]
};

const result: TestResult = {
  testId: 'test-1',
  correct: 3,
  total: 4,
  results: [
    { id: 'q1', cardIds: ['c1'], correct: true, close: false, expected: ['ATP'], context: ['ATP carries energy.'], cardResults: [{ cardId: 'c1', correct: true }] },
    { id: 'q2', cardIds: ['c2'], correct: true, close: false, expected: ['Mitochondria'], context: ['Makes ATP.'], cardResults: [{ cardId: 'c2', correct: true }] },
    { id: 'q3', cardIds: ['c3'], correct: false, close: false, expected: ['True'], context: ['Makes ATP.'], cardResults: [{ cardId: 'c3', correct: false }] },
    {
      id: 'q4',
      cardIds: ['c4', 'c5'],
      correct: true,
      close: false,
      expected: ['energy currency', 'genetic material'],
      context: [],
      cardResults: [
        { cardId: 'c4', correct: true },
        { cardId: 'c5', correct: true }
      ]
    }
  ]
};

describe('practice test print sheet', () => {
  it('prints every question kind as a worksheet, with no answers before grading', () => {
    const { container } = render(<PracticeTestPrintSheet title="Cells" paper={paper} />);
    expect(container.querySelector('.print-answer-sheet')).toBeNull();
    expect(container.querySelector('.print-blank-line')).toBeTruthy();
    expect(container.querySelector('.print-test-sheet')?.textContent).toContain('Mitochondria make ATP.');
    expect(container.querySelector('.print-test-sheet')?.textContent).toContain('Match each with its definition');
    expect(container.querySelectorAll('.print-match-options li')).toHaveLength(3);
  });

  it('adds a separate answer sheet once the paper has been graded', () => {
    const { container } = render(<PracticeTestPrintSheet title="Cells" paper={paper} result={result} />);
    const answers = container.querySelector('.print-answer-sheet');
    expect(answers).toBeTruthy();
    expect(answers?.textContent).toContain('Answer sheet');
    expect(answers?.textContent).toContain('ATP');
    expect(answers?.textContent).toContain('Mitochondria');
    expect(answers?.textContent).toContain('True');
    expect(answers?.textContent).toContain('1 → energy currency');
    // The test pages themselves stay answer-free until grading feedback.
    const test = container.querySelector('.print-test-sheet');
    expect(test?.textContent).toContain('You scored 3 of 4');
    expect(test?.textContent).not.toContain('Answer sheet');
  });
});

describe('note print sheet', () => {
  it('renders the note Markdown as a reading copy', async () => {
    render(<NotePrintSheet markdown={'# My heading\n\nSome **bold** text.'} />);
    expect(await screen.findByRole('heading', { name: 'My heading' })).toBeTruthy();
  });

  it('prints local pictures without loading unapproved external pictures', async () => {
    const media = await saveMedia(new File([new Uint8Array([137,80,78,71])], 'local.png', {type:'image/png'}), 'local.png');
    const markdown = `Before\n\n![Local diagram](media:${media.id})\n\n![External diagram](https://example.com/cell.png)\n\nAfter`;
    const { container } = render(<NotePrintSheet markdown={markdown} />);
    await screen.findByText('External diagram (external image not loaded)');
    expect(container.querySelectorAll('.print-notes-sheet img')).toHaveLength(1);
    expect(screen.getByRole('img',{name:'Local diagram'}).getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(screen.queryByRole('button', {name:/Load external image/})).toBeNull();
  });

  it('prints only exact URLs approved in the active read view', async () => {
    const approved = 'https://example.com/cell.png';
    const markdown = `![Approved diagram](${approved})\n\n![Other diagram](https://example.com/other.png)`;
    render(<NotePrintSheet markdown={markdown} approvedExternalImages={[approved]} />);
    expect((await screen.findByRole('img', {name:'Approved diagram'})).getAttribute('src')).toBe(approved);
    expect(screen.getByRole('img', {name:'Approved diagram'}).getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(screen.queryByRole('img', {name:'Other diagram'})).toBeNull();
    expect(screen.getByText('Other diagram (external image not loaded)')).toBeTruthy();
  });
});

describe('Print cards button', () => {
  it('mounts the print sheets in a portal and calls the browser print dialog', async () => {
    const cards = extractCards('# Bio\n\n- **Glycolysis**: Splits glucose.\n- **Osmosis**: Water moving.\n');
    const print = vi.fn();
    Object.defineProperty(window, 'print', { value: print, configurable: true });
    render(
      <SetCards
        cards={cards}
        starred={[]}
        onToggleStar={() => {}}
        onEdit={() => {}}
        onAdd={() => {}}
        onUndoDelete={null}
        onExport={() => {}}
        title="Bio"
      />
    );
    await pickMore('Print cards');
    await vi.waitFor(() => {
      expect(document.body.querySelector('.print-area')).not.toBeNull();
    });
    expect(document.body.querySelector('.print-area')?.textContent).toContain('Glycolysis');
    await vi.waitFor(() => expect(print).toHaveBeenCalled());
    expect(document.title).toBe('Bio');
  });
});

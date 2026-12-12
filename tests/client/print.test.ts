// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseCsv } from '../../src/client/cardIO';
import { backOrder, chunk, printViaBrowser, whenInPrintArea } from '../../src/client/print';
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

  it('quotes a field holding a carriage return so the row survives a spreadsheet', () => {
    const csv = quizToCsv({ questions: [{ prompt: 'first\rsecond?', choices: ['a', 'b'], answer: 0, why: '' }] });
    expect(csv).toContain('"first\rsecond?"');
  });

  it('shields formula-leading cells from spreadsheets with a leading apostrophe', () => {
    const rows = parseCsv(
      quizToCsv({
        questions: [
          { prompt: '=cmd or not?', choices: ['+plus', '-minus', '@at', 'plain'], answer: 3, why: '=because' }
        ]
      })
    );
    expect(rows[1]?.[0]).toBe("'=cmd or not?");
    expect(rows[1]?.[1]).toBe("'+plus");
    expect(rows[1]?.[2]).toBe("'-minus");
    expect(rows[1]?.[3]).toBe("'@at");
    expect(rows[1]?.[4]).toBe('plain');
    expect(rows[1]?.[9]).toBe("'=because");
  });
});

describe('printViaBrowser cleanup', () => {
  const stubPrint = (impl?: () => void) => {
    const print = vi.fn(impl ?? (() => {}));
    Object.defineProperty(window, 'print', { value: print, configurable: true });
    return print;
  };

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('restores the title and calls back on afterprint', () => {
    stubPrint();
    document.title = 'Before';
    const done = vi.fn();
    printViaBrowser('Sheet', done);
    expect(document.title).toBe('Sheet');
    window.dispatchEvent(new Event('afterprint'));
    expect(document.title).toBe('Before');
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('finishes when focus returns even if afterprint never fires', () => {
    stubPrint();
    document.title = 'Before';
    const done = vi.fn();
    printViaBrowser('Sheet', done);
    window.dispatchEvent(new Event('focus'));
    expect(document.title).toBe('Before');
    expect(done).toHaveBeenCalledTimes(1);
    // A late afterprint (or any further event) must not finish twice.
    window.dispatchEvent(new Event('afterprint'));
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('finishes on a timeout when neither afterprint nor focus ever comes', () => {
    vi.useFakeTimers();
    stubPrint();
    document.title = 'Before';
    const done = vi.fn();
    printViaBrowser('Sheet', done);
    vi.advanceTimersByTime(59_999);
    expect(document.title).toBe('Sheet');
    expect(done).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(document.title).toBe('Before');
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('finishes at once when print throws or is missing', () => {
    stubPrint(() => {
      throw new Error('no printing here');
    });
    document.title = 'Before';
    const done = vi.fn();
    printViaBrowser('Sheet', done);
    expect(document.title).toBe('Before');
    expect(done).toHaveBeenCalledTimes(1);

    Object.defineProperty(window, 'print', { value: undefined, configurable: true });
    document.title = 'Again';
    const done2 = vi.fn();
    printViaBrowser('Sheet', done2);
    expect(document.title).toBe('Again');
    expect(done2).toHaveBeenCalledTimes(1);
  });
});

describe('whenInPrintArea', () => {
  afterEach(() => {
    document.querySelectorAll('.print-area').forEach((el) => el.remove());
  });

  it('resolves once the selector matches inside the print area', async () => {
    const area = document.createElement('div');
    area.className = 'print-area';
    document.body.appendChild(area);
    const pending = whenInPrintArea('.ready');
    let resolved = false;
    void pending.then(() => {
      resolved = true;
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(resolved).toBe(false);
    const child = document.createElement('div');
    child.className = 'ready';
    area.appendChild(child);
    await pending;
    expect(resolved).toBe(true);
  });

  it('ignores matches outside the print area and resolves at the cap', async () => {
    const stray = document.createElement('div');
    stray.className = 'ready';
    document.body.appendChild(stray);
    const started = Date.now();
    await whenInPrintArea('.ready', 60);
    expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    stray.remove();
  });
});

describe('print stylesheet', () => {
  it('never clips card text inside the fixed-height cells', () => {
    // jsdom cannot lay out print CSS, so guard the declaration itself: an
    // over-long card must overflow visibly, never lose text to overflow: hidden.
    const css = readFileSync(join(process.cwd(), 'src/client/styles/print.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const cellBlock = css.match(/\.print-card-cell\s*\{[^}]*\}/)?.[0] ?? '';
    expect(cellBlock).toContain('overflow: visible');
    expect(cellBlock).not.toContain('overflow: hidden');
  });

  it('wraps long code lines on paper instead of clipping them at the edge', () => {
    // Headless Chromium: the <code> inside a printed note's <pre> kept
    // white-space: pre from the screen stylesheet (overriding the inherited
    // pre-wrap), so a long code line ran off the page and its tail was lost.
    const css = readFileSync(join(process.cwd(), 'src/client/styles/print.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const noteCode = css.match(/\.print-notes \.chat-md pre code\s*\{[^}]*\}/)?.[0] ?? '';
    expect(noteCode).toContain('white-space: pre-wrap');
    const cardCode = css.match(/\.print-area \.md-code\s*\{[^}]*\}/)?.[0] ?? '';
    expect(cardCode).toContain('white-space: pre-wrap');
    expect(cardCode).toContain('overflow-x: visible');
  });

  it('fits card pictures inside their printed cell', () => {
    // The screen stylesheet allows card images 360px (≈95mm) tall, but a
    // printed cell's inner height is 46mm: an image card painted over its
    // neighbours instead of sitting inside its cut-out box.
    const css = readFileSync(join(process.cwd(), 'src/client/styles/print.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const image = css.match(/\.print-cards-page \.media-img\s*\{[^}]*\}/)?.[0] ?? '';
    expect(image).toContain('max-height: 44mm');
  });

  it('leaves screen-only controls off the paper', () => {
    // The code block header's Copy button reached the printed note as a
    // stray "Copy" label above every code block.
    const css = readFileSync(join(process.cwd(), 'src/client/styles/print.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const copyButton = css.match(/\.print-area \.code-head button\s*\{[^}]*\}/)?.[0] ?? '';
    expect(copyButton).toContain('display: none');
  });

  it('keeps every card row the same height however long a card is', () => {
    // Headless Chromium: with flexible rows a 480-character definition
    // stretched its track, pushing the backs below it off the sheet (and
    // adding a blank page at the end). Percentage rows cannot grow:
    // 8 cells per sheet over 2 columns is exactly 4 rows. Fronts and backs
    // share the grid, so this also keeps the duplex alignment exact.
    const css = readFileSync(join(process.cwd(), 'src/client/styles/print.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const gridBlock = css.match(/\.print-cards-grid\s*\{[^}]*\}/)?.[0] ?? '';
    expect(gridBlock).toContain('grid-template-rows: repeat(4, 25%)');
    expect(gridBlock).not.toContain('grid-auto-rows: 1fr');
  });
});

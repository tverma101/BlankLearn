import { describe, expect, it } from 'vitest';
import { fencedLines, markRuns, sourceOffset } from '../../src/client/noteMarks';

const of = (line: string, kind: string) => markRuns(line).filter((run) => run.kind === kind).map((run) => run.text);

describe('note marks', () => {
  it('always joins back into the exact line', () => {
    const lines = ['', '   ', '# Head **bold** tail', '####### not a heading', '- [x] done `a*b*c` **', '1. *one* __two__ ***three***', '> > quote', '**open', '2 * 3 * 4 = 24', 'snake_case_name', '$a_1 * b_2$ and $$x$$', '![alt](https://a.b/c.png) [l](x) [broken](', '``a`b`` `', '\t- tab **é🙂**', '****', '| a | **b** |'];
    for (const line of lines) expect(markRuns(line).map((run) => run.text).join('')).toBe(line);
  });

  it('marks headings, bullets, bold and links', () => {
    expect(of('## Calvin cycle', 'mark')).toEqual(['## ']);
    expect(of('## Calvin cycle', 'heading')).toEqual(['Calvin cycle']);
    expect(of('- **Glucose**: stores energy', 'mark')).toEqual(['- ', '**', '**']);
    expect(of('- **Glucose**: stores energy', 'bold')).toEqual(['Glucose']);
    expect(of('see [the book](https://a.b)', 'link')).toEqual(['the book']);
  });

  it('leaves code, maths, sums and snake_case alone', () => {
    expect(of('`**not bold**`', 'bold')).toEqual([]);
    expect(of('$a * b * c$', 'mark')).toEqual([]);
    expect(of('2 * 3 * 4', 'mark')).toEqual([]);
    expect(of('snake_case_name', 'mark')).toEqual([]);
  });

  it('knows which lines are inside a code fence', () => {
    expect(fencedLines(['a', '```js', '# no', '~~~', '```', '# yes'])).toEqual([false, true, true, true, true, false]);
  });

  it('finds the clicked words in the source', () => {
    const body = '# Light\n\nIn the **thylakoid** membrane';
    expect(sourceOffset(body, 'thylakoid', 3)).toBe(body.indexOf('thylakoid') + 3);
    expect(sourceOffset(body, 'rendered maths', 2)).toBe(-1);
  });

  it('maps a repeated line to the occurrence that was clicked (#364)', () => {
    const body = 'First paragraph.\n\nRepeated line.\n\nRepeated line.';
    expect(sourceOffset(body, 'Repeated line.', 3, 1)).toBe(body.lastIndexOf('Repeated line.') + 3);
    expect(sourceOffset(body, 'Repeated line.', 3, 0)).toBe(body.indexOf('Repeated line.') + 3);
  });

  it('orders repeated nested list items in source order (#364)', () => {
    const nested = '- Repeated line.\n  - Repeated line.';
    expect(sourceOffset(nested, 'Repeated line.', 3, 0, 'li')).toBe(nested.indexOf('Repeated line.') + 3);
    expect(sourceOffset(nested, 'Repeated line.', 3, 1, 'li')).toBe(nested.lastIndexOf('Repeated line.') + 3);
  });

  it('keeps repeated text in different block kinds apart (#364)', () => {
    const listed = '- Repeated line.\n\nRepeated line.';
    expect(sourceOffset(listed, 'Repeated line.', 3, 0, 'li')).toBe(listed.indexOf('Repeated line.') + 3);
    expect(sourceOffset(listed, 'Repeated line.', 3, 0, 'p')).toBe(listed.lastIndexOf('Repeated line.') + 3);
    const headed = '# Repeated line.\n\nRepeated line.';
    expect(sourceOffset(headed, 'Repeated line.', 3, 0, 'h1')).toBe(headed.indexOf('Repeated line.') + 3);
    expect(sourceOffset(headed, 'Repeated line.', 3, 0, 'p')).toBe(headed.lastIndexOf('Repeated line.') + 3);
  });

  it('maps formatted words through their Markdown marks', () => {
    const body = '- **Mitochondria**: makes ATP\n\nRepeated **bold** line.\n\nRepeated **bold** line.';
    expect(sourceOffset(body, 'Mitochondria: makes ATP', 3)).toBe(body.indexOf('Mitochondria') + 3);
    expect(sourceOffset(body, 'Repeated bold line.', 2, 1)).toBe(body.lastIndexOf('Repeated') + 2);
  });

  it('stays quick on a hostile line', { retry: 2 }, () => {
    const start = performance.now();
    for (const line of ['*'.repeat(20_000), '**a'.repeat(7_000), '[a]('.repeat(5_000), '$a'.repeat(10_000), '`'.repeat(20_000), '_a '.repeat(7_000)]) markRuns(line);
    expect(performance.now() - start).toBeLessThan(1500);
  });
});

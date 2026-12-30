import { describe, expect, it } from 'vitest';
import { BOLD, ITALIC, deleteRange, restingPlace, setStyle, sliceRange, step, styleAt, styleOf, typeOver } from '../../src/client/noteStyles';
import { blockLines, inlineSpans, lineLead } from '../../src/client/noteSpans';

/** A line with "|" at the caret, or two of them around what is selected. */
const spot = (marked: string) => {
  const from = marked.indexOf('|');
  const line = marked.replaceAll('|', '');
  const last = marked.lastIndexOf('|');
  return { line, from, to: last === from ? from : last - 1 };
};
const show = (r: { text: string; from: number; to: number } | null) =>
  r && (r.from === r.to ? `${r.text.slice(0, r.from)}|${r.text.slice(r.from)}` : `${r.text.slice(0, r.from)}|${r.text.slice(r.from, r.to)}|${r.text.slice(r.to)}`);
const del = (marked: string) => { const { line, from, to } = spot(marked); return show(deleteRange(line, from, to)); };
const style = (marked: string, bit: number, on: boolean) => { const { line, from, to } = spot(marked); return show(setStyle(line, from, to, bit, on)); };
const type = (marked: string, text: string, bits?: number) => { const { line, from, to } = spot(marked); return show(typeOver(line, from, to, text, bits ?? styleAt(line, from))); };
const kinds = (line: string) => inlineSpans(line).map((s) => `${s.kind} ${line.slice(s.open, s.close)}`);

describe('what a line hides', () => {
  it('finds the marks Read would hide, and leaves the rest', () => {
    expect(kinds('**a *b* c** and `x*y*`')).toEqual(['bold a *b* c', 'italic b', 'code x*y*']);
    expect(kinds('***both*** ~~gone~~ [a **b**](https://x.y/a_b_c)')).toEqual(['italic **both**', 'bold both', 'strike gone', 'link a **b**', 'bold b']);
    for (const line of ['2 * 3 * 4', 'snake_case_name', 'a ** b **', 'https://a.b/x_y_z ok_']) expect(kinds(line)).toEqual([]);
    expect(kinds('$a_b$ and $c_d$')).toEqual(['math $a_b$', 'math $c_d$']);
  });

  it('stays quick on a hostile line', { retry: 2 }, () => {
    const start = performance.now();
    for (const part of ['*', '**a', '[a](', '$a', '`', '_a ', '**a* ', '\\*[', '~~a ~']) inlineSpans(part.repeat(5000).slice(0, 5000));
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it('reads what a line opens with', () => {
    expect(lineLead('## Cells')).toMatchObject({ kind: 'heading', level: 2, to: 3 });
    expect(lineLead('  - [x] done')).toMatchObject({ kind: 'task', checked: true, indent: 2, to: 8 });
    expect(lineLead('> 2. two')).toMatchObject({ kind: 'number', number: 2, quote: 2, to: 5 });
    expect(lineLead('- ')).toMatchObject({ kind: 'bullet', to: 2 });
    for (const line of ['-', '**bold** first', '#hash', '-5 degrees']) expect(lineLead(line).kind).toBe('text');
    expect(lineLead('* * *').kind).toBe('rule');
  });

  it('keeps out of code and maths blocks', () => {
    expect(blockLines(['a', '```js', '**x**', '```', '$$', 'x', '$$', 'b'])).toEqual([null, 'code', 'code', 'code', 'math', 'math', 'math', null]);
    expect(blockLines(['', '    code', '- item', '', '    under it'])).toEqual([null, 'code', null, null, null]);
  });
});

describe('editing words whose marks are hidden', () => {
  it('drops marks left around nothing, and keeps pairs whole', () => {
    expect(del('a **|b|** c')).toBe('a | c');
    expect(del('a **bo|ld** wo|rd')).toBe('a **bo|**rd');
    expect(del('a| **bo|ld** word')).toBe('a|**ld** word');
    expect(del('**one |two|**')).toBe('**one** |');
    expect(del('[|words|](https://a.b) after')).toBe('| after');
    expect(del('see `|x|` here')).toBe('see | here');
    expect(del('**a|a** and *b|b*')).toBe('**a|***b*');
  });

  it('turns styles on and off without leaving a stray mark', () => {
    expect(style('make |this| bold', BOLD, true)).toBe('make **|this|** bold');
    expect(style('make |this |bold', BOLD, true)).toBe('make **|this** |bold');
    expect(style('**all |of| it**', BOLD, false)).toBe('**all** |of| **it**');
    expect(style('**one** |two| **three**', BOLD, true)).toBe('**one** **|two|** **three**');
    expect(style('**on|e** two|', BOLD, true)).toBe('**on|e two|**');
    expect(style('**one |two** three|', ITALIC, true)).toBe('**one *|two*** *three|*');
    expect(style('a _b_ |c|', ITALIC, true)).toBe('a _b_ *|c|*');
    expect(style('[a |link| here](https://a.b)', BOLD, true)).toBe('[a **|link|** here](https://a.b)');
    expect(styleOf('**one two** three', 2, 5)).toBe(BOLD);
    expect(styleOf('**one two** three', 2, 16)).toBe(0);
  });

  it('types on in the same style, across a space too', () => {
    expect(type('**one|**', 'x')).toBeNull();
    expect(type('**one|**', ' ')).toBe('**one** |');
    expect(type('**one** |', 't', BOLD)).toBe('**one t|**');
    expect(type('plain |', 'b', BOLD)).toBe('plain **b|**');
    expect(type('**on|e**', 'x', 0)).toBe('**on**x|**e**');
    expect(type('a **|bold|** b', 'x')).toBe('a **x|** b');
    expect(type('`co|de`', '*')).toBeNull();
  });

  it('copies part of a line with whole marks', () => {
    expect(sliceRange('a **bold** b', 0, 6)).toBe('a **bo**');
    expect(sliceRange('a **bold** b', 6, 12)).toBe('**ld** b');
  });

  it('moves the caret by what is seen', () => {
    const next = (_: string, at: number) => at + 1;
    const back = (_: string, at: number) => at - 1;
    expect(restingPlace('a **b** c', 4)).toBe(2);
    expect(restingPlace('a **b** c', 7)).toBe(5);
    expect(restingPlace('**b** c', 0)).toBe(2);
    expect(restingPlace('a `b` c', 4)).toBe(5);
    expect(step('a **b** c', 2, true, next)).toBe(5);
    expect(step('a **b** c', 5, true, next)).toBe(8);
    expect(step('a **b** c', 7, false, back)).toBe(4);
    expect(step('a **b**', 5, true, next)).toBe(-1);
  });

  it('never loses a letter, whatever is styled or deleted', () => {
    const lines = ['a **b *c* d** e', '***x** y* z', 'see [the **page**](u) and `co*de`', 'x~~y~~ \\*z\\* $a_b$', '_one_ __two__ *three*', '**q:**r *s*'];
    const seen = (line: string) => { const hide = new Set<number>(); for (const s of inlineSpans(line)) if (s.kind !== 'math') { for (let i = s.from; i < s.open; i++) hide.add(i); for (let i = s.close; i < s.to; i++) hide.add(i); } return [...line].filter((_, i) => !hide.has(i)).join(''); };
    for (const line of lines) for (let a = 0; a < line.length; a++) for (let b = a + 1; b <= line.length; b++) for (const bit of [BOLD, ITALIC]) for (const on of [true, false]) {
      const done = setStyle(line, a, b, bit, on);
      if (done) expect(seen(done.text), `${line} ${a}-${b} ${bit} ${on}`).toBe(seen(line));
    }
  });
});

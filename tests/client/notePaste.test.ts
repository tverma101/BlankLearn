// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import Markdown from '../../src/client/components/Markdown';
import { htmlToMarkdown } from '../../src/client/htmlMarkdown';
import { addColumn, addRow, cellAt, findTables, removeColumn, removeRow, rowCells, setCell } from '../../src/client/noteTables';
import { blockLines, inlineSpans } from '../../src/client/noteSpans';

describe('pasting formatted text', () => {
  it('keeps what a web page says, not how it looks', () => {
    const html = '<style>p{color:red}</style><h2>Cell <b>parts</b></h2><p style="color:red">The <strong>nucleus </strong>holds <em>DNA</em>.<br>See <a href="https://a.b/c_(d)">the guide</a>.</p><ul><li>One<ul><li>Deep</li></ul></li><li><p>Two</p></li></ul><ol start="3"><li>c</li></ol><pre>let x = 1;\n</pre><blockquote><p>Said</p></blockquote><hr>';
    expect(htmlToMarkdown(html)).toBe('## Cell parts\n\nThe **nucleus** holds *DNA*.\nSee [the guide](<https://a.b/c_(d)>).\n\n- One\n  - Deep\n- Two\n\n3. c\n\n```\nlet x = 1;\n```\n\n> Said\n\n---');
  });

  it('reads Google Docs, where bold is a style and the wrapper is a <b>', () => {
    const html = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:400">Plain </span><span style="font-weight:700">bold</span></p><ul><li dir="ltr"><p><span style="font-weight:400">a</span></p></li><ul><li><p><span>b</span></p></li></ul></ul></b>';
    expect(htmlToMarkdown(html)).toBe('Plain **bold**\n\n- a\n  - b');
  });

  it('leaves the stars in a heading alone, and marks nothing bold there (#640)', () => {
    expect(htmlToMarkdown('<h2>Use <code>**kwargs</code></h2>')).toBe('## Use `**kwargs`');
    expect(htmlToMarkdown('<h2>The ** operator</h2>')).toBe('## The ** operator');
    expect(htmlToMarkdown('<h2><b>Cell</b> <span style="font-weight:700">parts</span> <a href="https://a.b"><strong>guide</strong></a> <b><code>x</code></b></h2>')).toBe('## Cell parts [guide](https://a.b) `x`');
  });

  it('makes tables tables, and leaves layout tables as text', () => {
    expect(htmlToMarkdown('<table><tr><th>a</th><th>b|c</th></tr><tr><td><b>1</b></td></tr></table>')).toBe('| a | b\\|c |\n| --- | --- |\n| **1** |  |');
    expect(htmlToMarkdown('<table><tr><td><p>only</p></td></tr></table>')).toBe('only');
  });

  it('keeps every cell under its own heading when some are merged', () => {
    const rows = (html: string) => htmlToMarkdown(`<table>${html}</table>`)?.split('\n');
    expect(rows('<tr><th rowspan="2">Part</th><th colspan="2">Found in</th></tr><tr><th>Plant</th><th>Animal</th></tr><tr><td>Wall</td><td>yes</td><td>no</td></tr>'))
      .toEqual(['| Part | Found in |  |', '| --- | --- | --- |', '|  | Plant | Animal |', '| Wall | yes | no |']);
    expect(rows('<tr><td>a</td><td>b</td><td>c</td></tr><tr><td>1</td><td rowspan="0">2</td><td>3</td></tr><tr><td>4</td><td>5</td></tr>'))
      .toEqual(['| a | b | c |', '| --- | --- | --- |', '| 1 | 2 | 3 |', '| 4 |  | 5 |']);
    // Merged wider than the table, or past the end of its heading rows.
    expect(rows('<thead><tr><th rowspan="9">a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr><tr><td colspan="999">all</td></tr></tbody>'))
      .toEqual(['| a | b |', '| --- | --- |', '| 1 | 2 |', '| all |  |']);
  });

  it('keeps the paragraphs of one cell or list item apart', () => {
    expect(htmlToMarkdown('<table><tr><td><p>Term</p></td><td><p>Meaning</p></td></tr><tr><td><p>Osmosis</p></td><td><p>Water moves</p><p>Needs no energy</p></td></tr></table>')).toBe('| Term | Meaning |\n| --- | --- |\n| Osmosis | Water moves Needs no energy |');
    expect(htmlToMarkdown('<ul><li><p><b>Mitosis</b></p><p><b>Two</b> daughter cells</p></li><li>Meiosis</li></ul>')).toBe('- **Mitosis** **Two** daughter cells\n- Meiosis');
    expect(htmlToMarkdown('<ul><li>Rates<table><tr><td>a</td><td>1</td></tr><tr><td>b</td><td>2</td></tr></table></li></ul>')).toBe('- Rates a 1 b 2');
    expect(htmlToMarkdown('<ul><li>Alpha<ul><li>Deep</li></ul>Beta</li></ul>')).toBe('- Alpha Beta\n  - Deep');
    expect(htmlToMarkdown('<h2><div>Part 1</div><div>Cells</div></h2>')).toBe('## Part 1 Cells');
  });

  it('keeps the lines of code in a list item', () => {
    expect(htmlToMarkdown('<ol><li><p>Run this:</p><pre><code>cd app\n\n  npm start\n</code></pre><p>- then wait</p></li><li>Open it</li></ol>')).toBe('1. Run this:\n   ```\n   cd app\n\n     npm start\n   ```\n   \\- then wait\n2. Open it');
    expect(htmlToMarkdown('<ul><li><pre>x = 1\ny = 2</pre></li></ul>')).toBe('- \n  ```\n  x = 1\n  y = 2\n  ```');
    expect(htmlToMarkdown('<ul><li>Run<pre>a<br>b</pre></li></ul>')).toBe('- Run\n  ```\n  a\n  b\n  ```');
    // A checkbox needs words beside it, and a table's row is one line.
    expect(htmlToMarkdown('<ul><li role="checkbox"><pre>a\nb</pre></li></ul>')).toBe('- [ ] `a b`');
    expect(htmlToMarkdown('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>See<pre>x = 1\ny = 2</pre></td></tr></table>')).toBe('| a | b |\n| --- | --- |\n| c | See `x = 1 y = 2` |');
  });

  it('keeps stars and dashes that are words as words, and drops anything that could run', () => {
    expect(htmlToMarkdown('<p>2 *x* 3</p><p>- not a list</p><p>2020. A year</p>')).toBe('2 \\*x\\* 3\n\n\\- not a list\n\n2020\\. A year');
    expect(htmlToMarkdown('<p>a <a href="javascript:alert(1)">b</a><script>x</script><img src="data:image/png;base64,AA" onerror="x"></p>')).toBe('a b');
    expect(htmlToMarkdown('<span>just words</span>')).toBeNull();
    expect(htmlToMarkdown(`${'<div>'.repeat(400)}deep`)).toBeNull();
  });
});

describe('tables in a note', () => {
  const table = ['| a | b |', '|---|:-:|', '| 1 | x \\| y |', '| 2 |'];
  const find = (lines: string[]) => findTables(lines, blockLines(lines));

  it('finds them, and not what only looks like one', () => {
    expect(find(['text', ...table, '', 'a | b', 'more'])).toEqual([{ first: 1, last: 4 }]);
    for (const lines of [['a | b', '---'], ['| a | b |', '| - |'], ['```', '| a |', '| - |', '```'], ['- a | b', '| - | - |'], ['> | a |', '> | - |']]) expect(find(lines)).toEqual([]);
    expect(rowCells(table[2])).toEqual(['1', 'x | y']);
  });

  it('changes one cell and nothing else', () => {
    expect(setCell('|a|   b   | c |', 1, 'x | y')).toBe('|a| x \\| y | c |');
    expect(setCell('| 2 |', 1, 'new')).toBe('| 2 | new |');
    expect(setCell('a | b', 0, 'z')).toBe(' z | b');
  });

  it('writes a bar in maths as one bar, and reads it back as typed', () => {
    const row = setCell('| a | b |', 1, '$|x|$ or $| y$ or $\\left|z\\right|$ | $\\|v\\|$');
    expect(row).toBe('| a | $\\vert x\\vert$ or $\\vert  y$ or $\\left\\vert z\\right\\vert$ \\| $\\|v\\|$ |');
    expect(rowCells(row)[1]).toBe('$|x|$ or $| y$ or $\\left|z\\right|$ | $\\|v\\|$');
    const html = renderToStaticMarkup(createElement(Markdown, { text: `${row}\n| - | - |` }));
    expect([...html.matchAll(/<annotation[^>]*>([^<]*)/g)].map((m) => m[1])).toEqual(['\\vert x\\vert', '\\vert  y', '\\left\\vert z\\right\\vert', '\\|v\\|']);
    expect(html).not.toContain('katex-error');
    // The caret lands by the same letter: the x, one letter after the bar.
    expect(cellAt([row, '| - | - |'], row.indexOf('x'))).toEqual({ row: 0, column: 1, at: 2 });
  });

  it('takes prices for prices, as Read does, and not for maths', () => {
    for (const text of ['costs $5 | $6', '$5|$6', '$5 to $10', '$HOME and $PATH']) expect(inlineSpans(text)).toEqual([]);
    expect(inlineSpans('$5 or $x$').map((span) => span.from)).toEqual([6]);
    const row = setCell('| a |', 0, 'costs $5 | $6 for $|x|$');
    expect(row).toBe('| costs $5 \\| $6 for $\\vert x\\vert$ |');
    expect(rowCells(row)).toEqual(['costs $5 | $6 for $|x|$']);
  });

  it('finds the cell a place in the text falls in', () => {
    const text = table.join('\n');
    expect(cellAt(table, text.indexOf('b'))).toEqual({ row: 0, column: 1, at: 0 });
    // After "x | " in the third line: the bar's backslash is not one of the words.
    expect(cellAt(table, text.indexOf('y'))).toEqual({ row: 1, column: 1, at: 4 });
    expect(cellAt(table, text.length)).toEqual({ row: 2, column: 0, at: 1 });
    expect(cellAt(table, table[0].length + 1)).toEqual({ row: 0, column: 0, at: 0 });
    // A row with too many cells shows only as many as there are heads.
    expect(cellAt(['| a |', '| --- |', '| 1 | extra |'], 22)).toEqual({ row: 1, column: 0, at: 1 });
  });

  it('adds and removes rows and columns', () => {
    expect(addRow(table, 0)).toEqual([...table.slice(0, 2), '|  |  |', ...table.slice(2)]);
    expect(removeRow(table, 1)).toEqual([table[0], table[1], table[3]]);
    expect(addColumn(table, 0)).toEqual(['| a |  | b |', '| --- | --- | :-: |', '| 1 |  | x \\| y |', '| 2 |  |  |']);
    expect(removeColumn(table, 0)).toEqual(['| b |', '| :-: |', '| x \\| y |', '|  |']);
  });
});

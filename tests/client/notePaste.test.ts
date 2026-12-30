// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { htmlToMarkdown } from '../../src/client/htmlMarkdown';
import { addColumn, addRow, findTables, removeColumn, removeRow, rowCells, setCell } from '../../src/client/noteTables';
import { blockLines } from '../../src/client/noteSpans';

describe('pasting formatted text', () => {
  it('keeps what a web page says, not how it looks', () => {
    const html = '<style>p{color:red}</style><h2>Cell <b>parts</b></h2><p style="color:red">The <strong>nucleus </strong>holds <em>DNA</em>.<br>See <a href="https://a.b/c_(d)">the guide</a>.</p><ul><li>One<ul><li>Deep</li></ul></li><li><p>Two</p></li></ul><ol start="3"><li>c</li></ol><pre>let x = 1;\n</pre><blockquote><p>Said</p></blockquote><hr>';
    expect(htmlToMarkdown(html)).toBe('## Cell parts\n\nThe **nucleus** holds *DNA*.\nSee [the guide](<https://a.b/c_(d)>).\n\n- One\n  - Deep\n- Two\n\n3. c\n\n```\nlet x = 1;\n```\n\n> Said\n\n---');
  });

  it('reads Google Docs, where bold is a style and the wrapper is a <b>', () => {
    const html = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:400">Plain </span><span style="font-weight:700">bold</span></p><ul><li dir="ltr"><p><span style="font-weight:400">a</span></p></li><ul><li><p><span>b</span></p></li></ul></ul></b>';
    expect(htmlToMarkdown(html)).toBe('Plain **bold**\n\n- a\n  - b');
  });

  it('makes tables tables, and leaves layout tables as text', () => {
    expect(htmlToMarkdown('<table><tr><th>a</th><th>b|c</th></tr><tr><td><b>1</b></td></tr></table>')).toBe('| a | b\\|c |\n| --- | --- |\n| **1** |  |');
    expect(htmlToMarkdown('<table><tr><td><p>only</p></td></tr></table>')).toBe('only');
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

  it('adds and removes rows and columns', () => {
    expect(addRow(table, 0)).toEqual([...table.slice(0, 2), '|  |  |', ...table.slice(2)]);
    expect(removeRow(table, 1)).toEqual([table[0], table[1], table[3]]);
    expect(addColumn(table, 0)).toEqual(['| a |  | b |', '| --- | --- | :-: |', '| 1 |  | x \\| y |', '| 2 |  |  |']);
    expect(removeColumn(table, 0)).toEqual(['| b |', '| :-: |', '| x \\| y |', '|  |']);
  });
});

// @vitest-environment jsdom
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { describe, expect, it } from 'vitest';
import { blocks } from '../../src/client/richNote';
import { richPaste } from '../../src/client/richPaste';

const TABLE = '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>';

/** The note after pasting `html` where `¦` is in `note` (or over what two of them hold), with `¦` at the caret. */
function pasted(note: string, html: string): string {
  const [head = '', ...others] = note.split('¦');
  const doc = head + others.join('');
  const view = new EditorView({
    parent: document.body,
    state: EditorState.create({ doc, selection: { anchor: head.length, head: head.length + (others.length > 1 ? others[0]!.length : 0) }, extensions: [blocks, richPaste(() => {})] })
  });
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.assign(event, { clipboardData: { files: [], getData: (type: string) => (type === 'text/html' ? html : 'x') } });
  view.contentDOM.dispatchEvent(event);
  const text = view.state.doc.toString();
  const at = view.state.selection.main.head;
  view.destroy();
  return `${text.slice(0, at)}¦${text.slice(at)}`;
}

describe('pasting blocks into a note (#636)', () => {
  it.each([
    ['a heading', '<h2>Cells</h2>', '## Cells'],
    ['a list', '<ul><li>One</li><li>Two</li></ul>', '- One\n- Two'],
    ['a numbered list', '<ol><li>One</li><li>Two</li></ol>', '1. One\n2. Two'],
    ['a quote', '<blockquote><p>Said</p></blockquote>', '> Said'],
    ['code', '<pre>x = 1\n\ny = 2</pre>', '```\nx = 1\n\ny = 2\n```'],
    ['a rule and words', '<hr><p>After</p>', '---\n\nAfter']
  ])('puts %s on lines of its own after words', (_, html, markdown) => {
    expect(pasted('keep¦', html)).toBe(`keep\n\n${markdown}¦`);
  });

  it('puts a table on lines of its own, with a line under it to type on', () => {
    expect(pasted('keep¦', TABLE)).toBe('keep\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n¦');
  });

  it('keeps the words after the caret out of the block', () => {
    expect(pasted('keep¦ rest', '<h2>Cells</h2>')).toBe('keep\n\n## Cells¦\n\nrest');
    expect(pasted('¦rest', TABLE)).toBe('| A | B |\n| --- | --- |\n| 1 | 2 |¦\n\nrest');
    expect(pasted('¦rest', '<pre>x</pre>')).toBe('```\nx\n```¦\n\nrest');
    expect(pasted('keep ¦old¦ rest', '<h2>Cells</h2>')).toBe('keep \n\n## Cells¦\n\nrest');
    expect(pasted('keep¦\nnext', '<ul><li>One</li></ul>')).toBe('keep\n\n- One¦\n\nnext');
    expect(pasted('¦rest', '<p>Words</p><ul><li>One</li></ul>')).toBe('Words\n\n- One¦\n\nrest');
  });

  it('goes on with a list instead of breaking it up', () => {
    expect(pasted('- a¦\n- b', '<ul><li>One</li><li>Two</li></ul>')).toBe('- a\n- One\n- Two¦\n- b');
    expect(pasted('- a\n- ¦', '<ul><li>One</li><li>Two</li></ul>')).toBe('- a\n- One\n- Two¦');
    expect(pasted('- a\n- ¦\n- b', '<ul><li>One</li></ul>')).toBe('- a\n- One¦\n- b');
  });

  it('never turns the line above into a heading', () => {
    expect(pasted('keep\n¦', '<hr><p>After</p>')).toBe('keep\n\n---\n\nAfter¦');
  });

  it('still puts words in at the caret', () => {
    expect(pasted('keep ¦ rest', '<p>the <b>bold</b> one</p>')).toBe('keep the **bold** one¦ rest');
    expect(pasted('- ¦', '<p>the <b>bold</b> one</p>')).toBe('- the **bold** one¦');
    expect(pasted('keep¦ rest', '<p>one</p><p>two</p>')).toBe('keepone\n\ntwo¦ rest');
  });
});

import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { describe, expect, it } from 'vitest';
import { blockLines, noteBlocks } from '../../src/client/noteSpans';

type Node = { type: string; position?: { start: { line: number }; end: { line: number; column: number } }; children?: Node[] };
const read = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
/** Which lines Read's own parser takes for code or maths. */
function asRead(lines: readonly string[]): (string | null)[] {
  const out = lines.map((): string | null => null);
  const walk = (node: Node) => {
    if ((node.type === 'code' || node.type === 'math') && node.position) {
      const { start, end } = node.position;
      // One cut off by the end of its list "ends" before the first character of the next line.
      const last = end.column === 1 && end.line > start.line ? end.line - 1 : end.line;
      for (let n = start.line; n <= last; n += 1) out[n - 1] = node.type;
    }
    node.children?.forEach(walk);
  };
  walk(read.parse(lines.join('\n')) as Node);
  return out;
}

describe('code and maths in lists and quotes', () => {
  it('is found at any depth, and ends where its list or quote does', () => {
    expect(blockLines(['- a', '  - b', '    ```js', '    __init__', '    ```', '    after'])).toEqual([null, null, 'code', 'code', 'code', null]);
    expect(blockLines(['> ```', '> a*b*c', '> ```', '> **x**'])).toEqual(['code', 'code', 'code', null]);
    expect(blockLines(['> ```', '> a*b*c', '**x**'])).toEqual(['code', 'code', null]);
    expect(blockLines(['1. a', '', '   $$', '   x', '   $$'])).toEqual([null, null, 'math', 'math', 'math']);
    expect(blockLines(['- a', '', '      code'])).toEqual([null, null, 'code']);
  });

  it('knows what a line of it stands behind', () => {
    expect(noteBlocks(['> - ```', '>   x', '- a', '  ```', '    y']).behind).toEqual(['>   ', '>   ', '', '  ', '  ']);
  });

  it('is found where Read finds it', () => {
    const leads = ['', '', ' ', '  ', '   ', '    ', '      ', '\t', '> ', '>', '> > ', '- ', '1. ', '2. ', '  - ', '> - ', '- > ', '-\t', '>\t'];
    const bodies = ['', '', '```', '```js', '~~~', '````', '$$', 'word', 'a*b*c', '# head', '---', '$$ x $$', '``` a`b', '- item'];
    let seed = 11;
    const pick = (from: readonly string[]) => from[(seed = (seed * 48271) % 2147483647) % from.length]!;
    for (let run = 0; run < 4000; run += 1) {
      // Not an item with nothing in it: a line indented under an empty one is read in ways not worth copying.
      const lines = Array.from({ length: 2 + (run % 7) }, () => (pick(leads) + pick(bodies)).replace(/^.*(?:-|\d\.)\s*$/, (line) => (line.endsWith('---') ? line : '')));
      const [ours, theirs] = [blockLines(lines), asRead(lines)];
      // An empty line inside a block looks the same either way.
      const seen = (kinds: readonly (string | null)[]) => kinds.map((kind, i) => (lines[i]!.replace(/[>\s]/g, '') ? kind : null));
      expect(seen(ours), JSON.stringify(lines)).toEqual(seen(theirs));
    }
  });
});

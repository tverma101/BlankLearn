// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import Markdown from '../../src/client/components/Markdown';
import { markdownChunks } from '../../src/client/markdownChunks';

afterEach(cleanup);

const section = (i: number) => `## Part ${i}

Some **bold** text, a [plain link](https://example.com/${i}) and a [named one][site].
Setext ${i}
---

- first

- loose second

  still the second

      code in the item
- third

1. one
2. two

| a | b |
|---|---|
| 1 | ${i} |

> quote
> - in it

> another quote

\`\`\`js
const a = ${i};

# not a heading
- not a list
\`\`\`

~~~~
~~~

still code
~~~~

$$
E_{${i}} = mc^2

+ 1
$$

* * *

Last words of ${i}.

`;
const doc = `${Array.from({ length: 12 }, (_, i) => section(i)).join('')}[site]: https://example.org "Site"\n`;
const split = (text: string) => markdownChunks(text, 0, 1);

describe('markdownChunks', () => {
  it('leaves short text whole', () => {
    expect(markdownChunks(doc)).toEqual([{ text: doc, at: 0 }]);
  });

  it('cuts long text into pieces that cover all of it, in order', () => {
    const pieces = split(doc);
    expect(pieces.length).toBeGreaterThan(100);
    const spans = pieces.map((piece, i) => doc.slice(piece.at, pieces[i + 1]?.at));
    expect(spans.join('')).toBe(doc);
    pieces.forEach((piece, i) => expect(piece.text.startsWith(spans[i]!)).toBe(true));
  });

  it('renders the same apart as together, positions included', () => {
    const html = (text: string) => {
      const { container } = render(<Markdown text={text} images />);
      return container.querySelector('.chat-md')!.innerHTML.replace(/\n/g, '');
    };
    const apart = split(doc).map((piece) => html(piece.text)).join('');
    expect(apart).toBe(html(doc));
  });

  it.each([
    ['footnotes', 'One.[^a]\n\nTwo.\n\n[^a]: Note'],
    ['a comment across blank lines', '<!-- one\n\ntwo -->\n\nThree'],
    ['a pre block across blank lines', '<pre>\n\ntwo\n\n</pre>\n\nThree'],
    ['a list item that ends inside its fence', '- item\n\n  ```\n  code\n\nText\n\n```\n\ncode\n\n```'],
    ['one name for two links', '[a]\n\n[a]: /1\n\nTwo\n\n[a]: /2'],
    ['a link address on the next line', '[a]\n\n[a]:\n/1\n\nTwo'],
    ['a link title on the next line', '[a]\n\n[a]: /1\n"Title"\n\nTwo'],
    ['one long list', '- a\n\n- b\n\n- c']
  ])('keeps %s in one piece', (_name, text) => {
    expect(split(text)).toEqual([{ text, at: 0 }]);
  });

  it.each([
    ['a link definition in a blockquote', '> [a]: /quote'],
    ['a footnote definition in a blockquote', '> [^a]: Note']
  ])('keeps a long note with %s whole so both sides render the same', (_name, definition) => {
    const long = `${definition}\n\n${'Paragraph with words.\n\n'.repeat(2500)}Use it here.\n`;
    expect(long.length).toBeGreaterThan(40_000);
    expect(split(long)).toEqual([{ text: long, at: 0 }]);
    const html = (text: string) => {
      const { container } = render(<Markdown text={text} images />);
      return container.querySelector('.chat-md')!.innerHTML.replace(/\n/g, '');
    };
    expect(split(long).map((piece) => html(piece.text)).join('')).toBe(html(long));
  });
});

it('draws a long note piece by piece, with every word placed in the whole note', async () => {
  const long = Array.from({ length: 1200 }, (_, i) => `Paragraph ${i} has a few plain words in it to read.\n\n`).join('');
  const { container } = render(<Markdown text={long} images sourcePositions gradual />);
  expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
  expect(container.querySelectorAll('p').length).toBeLessThan(1200);
  await waitFor(() => expect(container.querySelector('[aria-busy="false"]')).toBeTruthy());
  const words = [...container.querySelectorAll<HTMLElement>('p > span')];
  expect(words).toHaveLength(1200);
  for (const span of words) expect(long.slice(Number(span.dataset.sourceStart), Number(span.dataset.sourceEnd))).toBe(span.textContent);
});

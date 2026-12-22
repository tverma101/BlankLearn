/** Ids a model prints for the learner become links named for the item (issue: "bloat IDs" in Ask AI replies). */
import { describe, expect, it } from 'vitest';
import { tidyReplyIds, type ReplyItem } from '../../src/client/ai/replyIds';

const items = new Map<string, ReplyItem>([
  ['mxxlxcr31hy7ygb', { title: 'Java Classes', href: '#/folder/mxxlxcr31hy7ygb' }],
  ['mxxlxcr50mn3iek', { title: 'Java Classes', href: '#/note/mxxlxcr50mn3iek' }],
  ['mxxlxct01po3ywc', { title: 'Java Classes Flashcards', href: '#/set/mxxlxct01po3ywc' }],
  ['mxxlxcw91oktpjn', { title: 'Java Classes Quiz', href: '#/quiz/mxxlxcw91oktpjn' }]
]);

describe('tidyReplyIds', () => {
  it('drops an "IDs for reference" list and links addresses printed as code (the reported reply)', () => {
    const reply = [
      '**What was created:**',
      '',
      '- **Quiz:** `Java Classes Quiz` – 5 questions',
      '',
      '** IDs for reference:**',
      '',
      '- Folder: `mxxlxcr31hy7ygb`',
      '- Note: `mxxlxcr50mn3iek`',
      '- Flashcard set: `mxxlxct01po3ywc`',
      '- Quiz: `mxxlxcw91oktpjn`',
      '',
      '**Next steps you can choose:**',
      '',
      '- Open the flashcard set to study: `#/set/mxxlxct01po3ywc/flashcards`',
      '- Take the quiz: `#/quiz/mxxlxcw91oktpjn`'
    ].join('\n');
    const out = tidyReplyIds(reply, items);
    expect(out).not.toMatch(/IDs for reference|mxxlxcr31hy7ygb|mxxlxcr50mn3iek|`#\//);
    expect(out).toContain('- Open the flashcard set to study: [Java Classes Flashcards](#/set/mxxlxct01po3ywc/flashcards)');
    expect(out).toContain('- Take the quiz: [Java Classes Quiz](#/quiz/mxxlxcw91oktpjn)');
    // A title in code links to the one item with it; the text around the removed list keeps its spacing.
    expect(out).toContain('- **Quiz:** [Java Classes Quiz](#/quiz/mxxlxcw91oktpjn) – 5 questions\n\n**Next steps you can choose:**');
  });

  it('links a bare id in code to the item it names', () => {
    expect(tidyReplyIds('Saved as `mxxlxcw91oktpjn`.', items)).toBe('Saved as [Java Classes Quiz](#/quiz/mxxlxcw91oktpjn).');
  });

  it('leaves code it does not recognise, fenced code and an ids list with other rows alone', () => {
    const code = '```java\nString id = `mxxlxcw91oktpjn`;\n```';
    expect(tidyReplyIds(code, items)).toBe(code);
    expect(tidyReplyIds('Call `toString()` or `#/review`.', items)).toBe('Call `toString()` or `#/review`.');
    const mixed = 'IDs:\n- Folder: `mxxlxcr31hy7ygb`\n- Remember: ids are unique';
    expect(tidyReplyIds(mixed, items)).toBe('IDs:\n- Folder: [Java Classes](#/folder/mxxlxcr31hy7ygb)\n- Remember: ids are unique');
  });

  it('preserves shorter or different fence markers inside Markdown examples', () => {
    const outer = '````markdown\n```sh\necho `mxxlxcw91oktpjn`\n```\n````';
    const other = '~~~markdown\n```sh\necho `mxxlxcw91oktpjn`\n```\n~~~';
    const nested = '- Markdown example\n\n    ````markdown\n    ```sh\n    echo `mxxlxcw91oktpjn`\n    ```\n    ````';
    for (const code of [outer, other, nested]) {
      expect(tidyReplyIds(`${code}\nSaved as \`mxxlxcw91oktpjn\`.`, items)).toBe(
        `${code}\nSaved as [Java Classes Quiz](#/quiz/mxxlxcw91oktpjn).`
      );
    }
  });

  it('protects code in blockquotes, lists and indented blocks without suppressing links after them', () => {
    const code = 'echo `mxxlxcw91oktpjn`';
    for (const block of [`> \`\`\`sh\n> ${code}\n> \`\`\``, `- \`\`\`sh\n  ${code}\n  \`\`\``, `    \`\`\`sh\n    ${code}`]) {
      expect(tidyReplyIds(`${block}\n\nSaved as \`mxxlxcw91oktpjn\`.`, items)).toBe(
        `${block}\n\nSaved as [Java Classes Quiz](#/quiz/mxxlxcw91oktpjn).`
      );
    }
  });

  it('preserves literal backticks in multi-backtick inline code, math, existing links and escaped text', () => {
    const text = '`` `mxxlxcw91oktpjn` `` and $`mxxlxcw91oktpjn`$ and [`mxxlxcw91oktpjn`](https://example.test) and \\`mxxlxcw91oktpjn\\`.';
    expect(tidyReplyIds(text, items)).toBe(text);
    expect(tidyReplyIds(`${text} Saved: \`mxxlxcw91oktpjn\`.`, items)).toBe(`${text} Saved: [Java Classes Quiz](#/quiz/mxxlxcw91oktpjn).`);
  });

  it('never deletes an indented code block formatted like an IDs list', () => {
    const text = '    IDs for reference:\n    - Set: `mxxlxct01po3ywc`';
    expect(tidyReplyIds(text, items)).toBe(text);
  });

  it('uses matching source offsets without changing mixed line endings or unrelated prose', () => {
    expect(tidyReplyIds('intro\r`mxxlxcw91oktpjn`\nuntouched completely\r\nlast', items)).toBe(
      'intro\r[Java Classes Quiz](#/quiz/mxxlxcw91oktpjn)\nuntouched completely\r\nlast'
    );
    expect(tidyReplyIds('> ```sh\r> echo `mxxlxcw91oktpjn`\r> ```\r\n\r\n`mxxlxcw91oktpjn`', items)).toBe(
      '> ```sh\r> echo `mxxlxcw91oktpjn`\r> ```\r\n\r\n[Java Classes Quiz](#/quiz/mxxlxcw91oktpjn)'
    );
  });

  it('keeps normal long streaming replies linked but defers ambiguous long replies until complete', () => {
    const prefix = 'A paragraph with `ATP` and plain words.\n'.repeat(500);
    const saved = 'Saved as `mxxlxcw91oktpjn`.';
    const linked = 'Saved as [Java Classes Quiz](#/quiz/mxxlxcw91oktpjn).';
    expect(tidyReplyIds(prefix + saved, items, true)).toBe(prefix + linked);
    const code = '> ```sh\n> echo `mxxlxcw91oktpjn`\n> ```\n\n';
    expect(tidyReplyIds(prefix + code + saved, items, true)).toBe(prefix + code + saved);
    expect(tidyReplyIds(prefix + code + saved, items)).toBe(prefix + code + linked);
  });

  it('handles ids and addresses this browser does not hold, and a name two things share', () => {
    expect(tidyReplyIds('Study: `#/set/zz9unknown/flashcards`, or `#/quiz/zz9other`.', items)).toBe(
      'Study: [Open flashcards](#/set/zz9unknown/flashcards), or [Open quiz](#/quiz/zz9other).'
    );
    expect(tidyReplyIds('IDs for reference:\n- Set: `zz9unknown1`\n- Quiz: `mxxlxcw91oktpjn`\n\nDone.', items)).toBe('Done.');
    // "Java Classes" is both the folder and the note: plain words, not a guess.
    expect(tidyReplyIds('**Folder:** `Java Classes`', items)).toBe('**Folder:** Java Classes');
  });

  it('keeps a link the model already wrote, and text with no code untouched', () => {
    const good = 'Made [Java Classes Quiz](#/quiz/mxxlxcw91oktpjn).';
    expect(tidyReplyIds(good, items)).toBe(good);
  });
});

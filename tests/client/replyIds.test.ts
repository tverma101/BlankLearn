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

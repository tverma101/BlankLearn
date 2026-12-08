import { describe, expect, it } from 'vitest';
import { generateCloze } from '../../src/core/index.js';

const source = [
  'The National Assembly in 1789 declared the Third Estate sovereign.',
  '',
  'The Storming of the Bastille became a symbol of royal authority collapsing.',
].join('\n');

function blankTexts(difficulty: number): string[] {
  return generateCloze({ sourceMarkdown: source, difficulty }).blanks.map((blank) =>
    source.slice(blank.range.start, blank.range.end),
  );
}

describe('name-span head boundaries', () => {
  it('never treats a function word or past predicate as a name head', () => {
    for (const difficulty of [25, 50, 75, 100]) {
      const texts = blankTexts(difficulty);
      expect(texts, `difficulty ${difficulty}`).not.toContain('National Assembly in');
      expect(texts, `difficulty ${difficulty}`).not.toContain('Bastille became');
      expect(texts, `difficulty ${difficulty}`).not.toContain(
        'Storming of the Bastille became',
      );
    }
    // The complete name is still blankable; the boundary fix must not silence it.
    expect(blankTexts(50)).toContain('National Assembly');
  });
});

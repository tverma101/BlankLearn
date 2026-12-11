import { describe, expect, it } from 'vitest';
import { generateCloze } from '../../src/core/generate.js';

function answers(markdown: string, difficulty = 65): string[] {
  const result = generateCloze({ sourceMarkdown: markdown, difficulty });
  return result.blanks.map((blank) => markdown.slice(blank.range.start, blank.range.end));
}

describe('HTML comments and answer visibility', () => {
  it('does not treat an answer inside an HTML comment as visible', () => {
    const markdown =
      'The mitochondrion produces ATP in the cell. <!-- ATP -->\n\nChlorophyll absorbs sunlight in chloroplasts during photosynthesis.';
    expect(answers(markdown)).toContain('ATP');
  });

  it('still suppresses a blank whose answer is visible as real text', () => {
    const markdown =
      'The mitochondrion produces ATP in the cell. ATP powers the cell. Chlorophyll absorbs sunlight in chloroplasts during photosynthesis.';
    expect(answers(markdown)).not.toContain('ATP');
  });

  it('still suppresses a blank whose answer appears in a code block', () => {
    const markdown =
      'The mitochondrion produces ATP in the cell. Chlorophyll absorbs sunlight in chloroplasts during photosynthesis.\n\n```\nATP\n```';
    expect(answers(markdown)).not.toContain('ATP');
  });
});

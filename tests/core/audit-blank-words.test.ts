import { describe, expect, it } from 'vitest';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { extractCandidates } from '../../src/core/candidates.js';
import { generateCloze } from '../../src/core/generate.js';

function wordCandidate(sourceMarkdown: string, surface: string) {
  const parsed = parseMarkdownDocument(sourceMarkdown);
  return extractCandidates(parsed, {
    sourceMarkdown,
    difficulty: 65,
    options: { targetBlankCount: 8, maxBlanksPerBlock: 20 },
  }).candidates.find((candidate) => candidate.surface === surface && candidate.kind === 'word');
}

describe('titles are not blanks', () => {
  it('does not offer "Prof" as a word blank', () => {
    const source = 'Prof. Lee wrote about glucose concentration in the sample.';
    const candidate = wordCandidate(source, 'Prof');
    expect(candidate).toBeDefined();
    expect(candidate?.eligible).toBe(false);
  });

  it('never blanks the title even when more blanks are requested', () => {
    const source = 'Prof. Lee wrote about glucose concentration in the sample.';
    const answers = generateCloze({
      sourceMarkdown: source,
      difficulty: 65,
      options: { targetBlankCount: 8, maxBlanksPerBlock: 20 },
    }).blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
    expect(answers).not.toContain('Prof');
    expect(answers).toContain('glucose concentration');
  });
});

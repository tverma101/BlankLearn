import { describe, expect, it } from 'vitest';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { extractCandidates } from '../../src/core/candidates.js';
import { generateCloze } from '../../src/core/generate.js';

function unitSurfaces(sourceMarkdown: string): string[] {
  const parsed = parseMarkdownDocument(sourceMarkdown);
  return extractCandidates(parsed, {
    sourceMarkdown,
    difficulty: 85,
    options: { targetBlankCount: 8, maxBlanksPerBlock: 20 },
  }).candidates
    .filter((candidate) => candidate.kind === 'unit')
    .map((candidate) => candidate.surface);
}

function blankAnswers(sourceMarkdown: string): string[] {
  return generateCloze({ sourceMarkdown, difficulty: 85, options: { targetBlankCount: 8, maxBlanksPerBlock: 20 } }).blanks.map(
    (blank) => sourceMarkdown.slice(blank.range.start, blank.range.end),
  );
}

describe('quantity followed by an acronym name', () => {
  it('does not swallow NASA into the quantity in "5 NASA engineers"', () => {
    const source = 'The 5 NASA engineers launched the rocket at dawn today.';
    expect(unitSurfaces(source)).not.toContain('5 NASA');
    expect(blankAnswers(source)).not.toContain('5 NASA');
  });

  it('does not swallow MIT into the quantity in "Chapter 3 MIT lectures"', () => {
    const source = 'Chapter 3 MIT lectures cover physics in depth.';
    expect(unitSurfaces(source)).not.toContain('3 MIT');
    expect(blankAnswers(source)).not.toContain('3 MIT');
  });

  it('still keeps counted molecules as one quantity', () => {
    expect(unitSurfaces('Glycolysis makes 2 ATP in the cytoplasm.')).toContain('2 ATP');
    expect(unitSurfaces('Glycolysis makes 2 ATP.')).toContain('2 ATP');
  });
});

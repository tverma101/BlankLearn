import { describe, expect, it } from 'vitest';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { narrativeSentenceRanges } from '../../src/core/narrative.js';
import { generateCloze } from '../../src/core/generate.js';

function blankAnswers(sourceMarkdown: string): string[] {
  return generateCloze({ sourceMarkdown, difficulty: 65 }).blanks.map((blank) =>
    sourceMarkdown.slice(blank.range.start, blank.range.end),
  );
}

function narrativeTexts(sourceMarkdown: string): string[] {
  return narrativeSentenceRanges(parseMarkdownDocument(sourceMarkdown)).map((range) =>
    sourceMarkdown.slice(range.start, range.end),
  );
}

describe('narrative sentences carrying a quantity', () => {
  it('keeps the percent result in "Glucose yield was 25% of input carbon."', () => {
    const source = 'Glucose yield was 25% of input carbon.';
    expect(narrativeTexts(source)).toEqual([]);
    expect(blankAnswers(source)).toContain('25%');
  });

  it('keeps the percent result in "The reaction efficiency reached 50% …"', () => {
    const source = 'The reaction efficiency reached 50% under bright light.';
    expect(narrativeTexts(source)).toEqual([]);
    expect(blankAnswers(source)).toContain('50%');
  });

  it('keeps a weighed quantity in the past tense', () => {
    const source = 'The sample weighed 5 kilograms in the lab.';
    expect(narrativeTexts(source)).toEqual([]);
    expect(blankAnswers(source)).toContain('5 kilograms');
  });

  it('still treats a staging anecdote without a quantity as narrative', () => {
    const source = 'The lecture began with a map of Paris and a short timeline.';
    expect(narrativeTexts(source)).toHaveLength(1);
  });

  it('still treats "began at 9 in the morning" as narrative (9 in is no quantity)', () => {
    const source = 'The lecture began at 9 in the morning with a map.';
    expect(narrativeTexts(source)).toHaveLength(1);
  });
});

describe('abbreviations are not sentence ends', () => {
  it('keeps "Dr. Smith measured …" as one named-subject sentence', () => {
    const source = 'Dr. Smith measured glucose concentration in the sample.';
    expect(narrativeTexts(source)).toEqual([]);
    expect(blankAnswers(source)).toContain('glucose concentration');
  });

  it('keeps an initial with its name ("J. Smith measured …")', () => {
    const source = 'J. Smith measured glucose concentration in the sample.';
    expect(narrativeTexts(source)).toEqual([]);
  });

  it('keeps "Prof. Lee said …" as one sentence', () => {
    const source = 'Prof. Lee said ATP production rose yesterday.';
    expect(narrativeTexts(source)).toEqual([]);
    expect(blankAnswers(source)).toContain('ATP production');
  });
});

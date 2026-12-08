import { describe, expect, it } from 'vitest';
import { generateClozeInternal } from '../../src/core/generate.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { narrativeSentenceRanges } from '../../src/core/narrative.js';

function narrativeSentences(markdown: string): string[] {
  return narrativeSentenceRanges(parseMarkdownDocument(markdown)).map((range) =>
    markdown.slice(range.start, range.end),
  );
}

function blanks(markdown: string, difficulty: number): string[] {
  return generateClozeInternal({ sourceMarkdown: markdown, difficulty }).blanks.map((blank) =>
    markdown.slice(blank.range.start, blank.range.end),
  );
}

describe('narrative sentence eligibility', () => {
  it('marks a past-tense anecdote with a plain subject as narrative', () => {
    const markdown = [
      'The lecture began with a map of Paris and a short timeline.',
      '',
      'The experiment ran at room temperature.',
      '',
      'The readings were recorded every thirty seconds.',
    ].join('\n');

    expect(narrativeSentences(markdown)).toEqual([
      'The lecture began with a map of Paris and a short timeline.',
      'The experiment ran at room temperature.',
      'The readings were recorded every thirty seconds.',
    ]);
  });

  it('keeps definitions: present tense or a named subject is not narrative', () => {
    const markdown = [
      'The Estates-General was the representative assembly of the three estates.',
      '',
      'A catalyst lowers activation energy without changing the equilibrium constant.',
      '',
      'The Third Estate declared itself the National Assembly in 1789.',
    ].join('\n');

    expect(narrativeSentences(markdown)).toEqual([]);
  });

  it('reads one sentence at a time, so a definition after an anecdote stays eligible', () => {
    const markdown = [
      'The demonstration used a small beaker and a thermometer.',
      '',
      'Entropy measures the number of accessible microstates.',
    ].join('\n');

    expect(narrativeSentences(markdown)).toEqual([
      'The demonstration used a small beaker and a thermometer.',
    ]);
  });

  it('ignores headings, table headers and code blocks', () => {
    const markdown = [
      '## The class compared notes',
      '',
      '| The students wrote | The tutor drew |',
      '| --- | --- |',
      '| the formula | a graph |',
      '',
      '```ts',
      'const readings = recorded;',
      '```',
    ].join('\n');

    expect(narrativeSentences(markdown)).toEqual([]);
  });

  it('does not blank an anecdote while the guide still blanks its definition term', () => {
    const markdown = [
      '# Cell energy',
      '',
      'Glycolysis splits glucose into two pyruvate molecules.',
      '',
      'The class reviewed the diagram before the quiz.',
    ].join('\n');

    const selected = blanks(markdown, 100);
    expect(selected).toContain('glucose');
    expect(selected).not.toContain('diagram');
    expect(selected).not.toContain('quiz');
  });

  it('still blanks both sides of a definition separated by one predicate', () => {
    const markdown = [
      '# Energy and disorder',
      '',
      'A catalyst lowers activation energy without changing the equilibrium constant.',
    ].join('\n');

    expect(blanks(markdown, 100)).toEqual([
      'catalyst',
      'activation energy',
      'equilibrium constant',
    ]);
  });
});

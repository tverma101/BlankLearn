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

describe('line boundaries', () => {
  // Consecutive `Term: definition` lines form one Markdown paragraph, but a
  // blank joining the end of one line to the term opening the next
  // (`oxygen⏎Chlorophyll`) is not an answer anyone could give.
  const glossary = [
    'Photosynthesis: the process by which green plants convert sunlight water and carbon dioxide into glucose and oxygen',
    'Chlorophyll: the green pigment in leaves that absorbs sunlight and gives plants their colour',
    'Stomata: tiny pores on the underside of leaves that let carbon dioxide in and oxygen out',
    'Glucose: a simple sugar made in photosynthesis that plants use for energy',
  ].join('\n');

  it('never puts one blank across a line break', () => {
    for (const difficulty of [0, 25, 50, 75, 100]) {
      const texts = generateCloze({ sourceMarkdown: glossary, difficulty }).blanks.map((blank) =>
        glossary.slice(blank.range.start, blank.range.end),
      );
      for (const text of texts) expect(text, `difficulty ${difficulty}`).not.toContain('\n');
    }
  });
});

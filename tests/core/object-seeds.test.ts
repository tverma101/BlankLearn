import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateCloze } from '../../src/core/generate.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { buildObjectSeeds } from '../../src/core/object-seeds.js';

function fixture(id: string): string {
  return readFileSync(new URL(`../quality/fixtures/${id}.md`, import.meta.url), 'utf8');
}

function blankTexts(source: string, difficulty: number): string[] {
  return generateCloze({ sourceMarkdown: source, difficulty }).blanks.map((blank) =>
    source.slice(blank.range.start, blank.range.end),
  );
}

describe('object/complement seeds', () => {
  it('fills complete object and complement terms the prover rejects as verb-shaped', () => {
    expect(blankTexts(fixture('acid-base'), 50)).toContain('hydrogen ion concentration');
    expect(blankTexts(fixture('cell-energy'), 75)).toContain('ADP');
    expect(blankTexts(fixture('derivatives'), 50)).toEqual(
      expect.arrayContaining(['composition', 'concavity']),
    );
    expect(blankTexts(fixture('spanish-preterite'), 75)).toContain('habitual past actions');
  });

  it('tests both sides of a definition when one visible predicate separates them', () => {
    const source = fixture('spanish-preterite');
    for (const difficulty of [50, 75, 100]) {
      const result = generateCloze({ sourceMarkdown: source, difficulty });
      const blanks = result.blanks.map((blank) =>
        source.slice(blank.range.start, blank.range.end),
      );
      expect(blanks, `@${difficulty}`).toEqual(
        expect.arrayContaining(['preterite tense', 'completed actions']),
      );
      const subject = result.blanks.find(
        (blank) => source.slice(blank.range.start, blank.range.end) === 'preterite tense',
      );
      const object = result.blanks.find(
        (blank) => source.slice(blank.range.start, blank.range.end) === 'completed actions',
      );
      expect(subject && object, `@${difficulty}`).toBeTruthy();
      expect(source.slice(subject!.range.end, object!.range.start).trim()).toBe('describes');
    }
  });

  it('never fills the interior tail of a complete object term', () => {
    const source = fixture('spanish-preterite');
    for (const difficulty of [50, 75, 100]) {
      const blanks = blankTexts(source, difficulty);
      expect(blanks, `@${difficulty}`).not.toContain('actions in the past');
      expect(blanks, `@${difficulty}`).not.toContain('the past');
    }
  });

  it('blanks the complete Golgi apparatus term, never its head alone', () => {
    const source = 'The Golgi apparatus modifies and packages proteins for secretion.';
    for (const difficulty of [50, 75, 100]) {
      const blanks = blankTexts(source, difficulty);
      expect(blanks, `@${difficulty}`).toContain('Golgi apparatus');
      expect(blanks, `@${difficulty}`).not.toContain('Golgi');
      expect(blanks, `@${difficulty}`).not.toContain('apparatus');
    }
  });

  it('never emits a predicate phrase as an object', () => {
    const sentences = [
      'The Golgi apparatus modifies and packages proteins for secretion.',
      'B cells mediate immunity.',
      'These proteins upregulate transcription.',
    ];
    for (const source of sentences) {
      for (const difficulty of [45, 70, 85]) {
        const blanks = blankTexts(source, difficulty);
        for (const blank of blanks) {
          expect(blank, source).not.toMatch(
            /^(?:packages proteins|mediate immunity|upregulate transcription)$/,
          );
        }
      }
    }
  });

  it('never blanks a truncated subject fragment', () => {
    const source = [
      'Mitochondrial outer membrane proteins regulate transport.',
      '',
      'Sodium dependent glucose transport requires ATP.',
      '',
      'Hypoxia inducible factor target genes respond to oxygen.',
    ].join('\n');
    const forbidden = [
      'Mitochondrial outer membrane',
      'Sodium dependent glucose',
      'Hypoxia inducible factor target',
    ];
    for (const difficulty of [45, 70, 85]) {
      const blanks = blankTexts(source, difficulty);
      for (const fragment of forbidden) {
        expect(blanks, `@${difficulty}`).not.toContain(fragment);
      }
    }
  });

  it('is deterministic for identical input and difficulty', () => {
    const source = fixture('derivatives');
    expect(generateCloze({ sourceMarkdown: source, difficulty: 50 })).toEqual(
      generateCloze({ sourceMarkdown: source, difficulty: 50 }),
    );
  });

  it('never reads an object from the next clause after punctuation', () => {
    const objectSurfaces = (sourceMarkdown: string): string[] =>
      buildObjectSeeds(parseMarkdownDocument(sourceMarkdown), 4, []).candidates.map(
        (candidate) => candidate.surface,
      );
    expect(
      objectSurfaces('ATP synthase uses the proton gradient, and the vacuole stores water.'),
    ).toEqual(['proton gradient']);
    expect(
      objectSurfaces('ATP synthase uses the proton gradient; the vacuole stores water.'),
    ).toEqual(['proton gradient']);
    expect(
      objectSurfaces('ATP synthase uses the proton gradient: the vacuole stores water.'),
    ).toEqual(['proton gradient']);
    // The infinitive path is not a clause boundary: both objects are real.
    expect(
      objectSurfaces('ATP synthase uses the proton gradient to phosphorylate ADP.'),
    ).toEqual(['proton gradient', 'ADP']);
  });
});

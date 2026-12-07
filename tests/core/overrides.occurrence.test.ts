import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractCandidates } from '../../src/core/candidates.js';
import { generateCloze } from '../../src/core/generate.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';

const CASES = [
  {
    source: 'The unfolded protein response is triggered by stress.',
    term: 'unfolded protein response',
    head: 'protein',
    tail: 'response',
  },
  {
    source: 'The protein quality control system depends on chaperones.',
    term: 'protein quality control',
    head: 'protein',
    tail: 'control',
  },
  {
    source: 'The membrane trafficking pathway moves cargo between compartments.',
    term: 'membrane trafficking',
    head: 'membrane',
    tail: 'trafficking',
  },
  {
    source: 'The sodium dependent glucose transporters move sugars.',
    term: 'sodium dependent glucose transporters',
    head: 'sodium',
    tail: 'transporters',
  },
] as const;

function surfaces(source: string, result: ReturnType<typeof generateCloze>): string[] {
  return result.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
}

describe('occurrence-based manual overrides', () => {
  it('includes verbatim terms the extractor never catalogued', () => {
    for (const { source, term } of CASES) {
      const result = generateCloze({
        sourceMarkdown: source,
        difficulty: 85,
        overrides: { include: [{ text: term }] },
      });
      expect(surfaces(source, result), term).toContain(term);
    }
  });

  it('excludes the containing phrase instead of leaving a fragment', () => {
    for (const { source, term, head, tail } of CASES) {
      for (const selector of [term, head, tail]) {
        const result = generateCloze({
          sourceMarkdown: source,
          difficulty: 85,
          overrides: { exclude: [{ text: selector }] },
        });
        const blankTexts = surfaces(source, result);
        expect(blankTexts, `${term}: exclude ${selector}`).not.toContain(head);
        expect(blankTexts, `${term}: exclude ${selector}`).not.toContain(tail);
        expect(
          blankTexts.some((text) => term.split(' ').includes(text)),
          `${term}: exclude ${selector} left a word of the term`,
        ).toBe(false);
      }
    }
  });

  it('rejects a one-word range include that is part of a longer phrase', () => {
    const source = 'The protein quality control system depends on chaperones.';
    const start = source.indexOf('protein');
    const result = generateCloze({
      sourceMarkdown: source,
      difficulty: 85,
      options: { targetBlankCount: 0 },
      overrides: { include: [{ range: { start, end: start + 'protein'.length } }] },
    });
    const blankTexts = surfaces(source, result);
    expect(blankTexts).not.toContain('protein');
    expect(result.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_REJECTED')).toBe(
      true,
    );
  });

  it('rejects bare function-word includes in text, range, and candidateId forms', () => {
    const source =
      'The sodium channels open together during the pulse because they are not slow and the signal remains very strong despite fatigue, whether or not the cell rests.';
    const words = ['during', 'the', 'and', 'they', 'are', 'not', 'together', 'very', 'whether', 'despite'];
    const parsed = parseMarkdownDocument(source);
    const extraction = extractCandidates(parsed, { sourceMarkdown: source, difficulty: 70 });

    for (const word of words) {
      const textResult = generateCloze({
        sourceMarkdown: source,
        difficulty: 70,
        options: { targetBlankCount: 0 },
        overrides: { include: [{ text: word }] },
      });
      expect(surfaces(source, textResult), `text ${word}`).not.toContain(word);
      expect(
        textResult.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_REJECTED'),
        `text ${word} warning`,
      ).toBe(true);

      const start = source.indexOf(word);
      const rangeResult = generateCloze({
        sourceMarkdown: source,
        difficulty: 70,
        options: { targetBlankCount: 0 },
        overrides: { include: [{ range: { start, end: start + word.length } }] },
      });
      expect(surfaces(source, rangeResult), `range ${word}`).not.toContain(word);
      expect(
        rangeResult.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_REJECTED'),
        `range ${word} warning`,
      ).toBe(true);

      const candidate = extraction.candidates.find((entry) => entry.surface === word);
      expect(candidate, `candidate ${word}`).toBeDefined();
      const idResult = generateCloze({
        sourceMarkdown: source,
        difficulty: 70,
        options: { targetBlankCount: 0 },
        overrides: { include: [{ candidateId: candidate!.candidateId }] },
      });
      expect(surfaces(source, idResult), `candidateId ${word}`).not.toContain(word);
      expect(
        idResult.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_REJECTED'),
        `candidateId ${word} warning`,
      ).toBe(true);
    }
  });

  it('keeps whole terms that contain function words includable', () => {
    const guide = readFileSync(
      new URL('../../examples/thermodynamics-study-guide.md', import.meta.url),
      'utf8',
    );
    for (const term of ['part of the universe', 'number of accessible microstates']) {
      for (const difficulty of [45, 70, 85]) {
        const result = generateCloze({
          sourceMarkdown: guide,
          difficulty,
          overrides: { include: [{ text: term }] },
        });
        expect(surfaces(guide, result), `${term} @${difficulty}`).toContain(term);
      }
    }
  });

  it('rejects one-word includes that are part of a longer phrase', () => {
    for (const { source, term, head, tail } of CASES) {
      for (const selector of [head, tail]) {
        const result = generateCloze({
          sourceMarkdown: source,
          difficulty: 85,
          options: { targetBlankCount: 0 },
          overrides: { include: [{ text: selector }] },
        });
        const blankTexts = surfaces(source, result);
        expect(blankTexts, `${term}: include ${selector}`).not.toContain(selector);
        expect(
          result.warnings.some((warning) => warning.code === 'MANUAL_OVERRIDE_REJECTED'),
          `${term}: include ${selector} warning`,
        ).toBe(true);
      }
    }
  });
});

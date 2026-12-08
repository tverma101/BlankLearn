import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { extractCandidates } from '../../src/core/candidates.js';
import { generateCloze } from '../../src/core/generate.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import type { GenerationInput } from '../../src/core/types.js';

/** The engine is the single owner of include safety: an unsafe selector must
 * refuse the whole request, not return an exercise with the selector dropped. */
function refusalCode(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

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

  // Regression for the audit defect on 2d5a9e0: include safety lived only in
  // the HTTP layer, so calling the engine directly blanked a tail, a
  // function-word phrase, or a mid-token range instead of refusing.
  it('refuses fragments through direct engine calls in every selector form', () => {
    const tailSource = 'Sodium dependent glucose transporters move sugars.';
    const functionWordSource = 'Each of the carrier proteins imports one glucose molecule.';
    const tailStart = tailSource.indexOf('glucose transporters');
    const parsed = parseMarkdownDocument(tailSource);
    const extraction = extractCandidates(parsed, {
      sourceMarkdown: tailSource,
      difficulty: 70,
    });
    const dependent = extraction.candidates.find((entry) => entry.surface === 'dependent');
    expect(dependent, 'dependent candidate').toBeDefined();

    for (const difficulty of [45, 70, 85]) {
      const requests: Array<{
        label: string;
        sourceMarkdown: string;
        overrides: GenerationInput['overrides'];
      }> = [
        {
          label: 'tail text',
          sourceMarkdown: tailSource,
          overrides: { include: [{ text: 'glucose transporters' }] },
        },
        {
          label: 'function-word phrase',
          sourceMarkdown: functionWordSource,
          overrides: { include: [{ text: 'of the' }] },
        },
        {
          label: 'mid-token range',
          sourceMarkdown: tailSource,
          overrides: {
            include: [
              {
                range: {
                  start: tailStart,
                  end: tailStart + 'glucose transporte'.length,
                },
              },
            ],
          },
        },
        {
          label: 'candidateId fragment',
          sourceMarkdown: tailSource,
          overrides: { include: [{ candidateId: dependent!.candidateId }] },
        },
      ];

      for (const { label, sourceMarkdown, overrides } of requests) {
        expect(
          refusalCode(() => generateCloze({ sourceMarkdown, difficulty, overrides })),
          `${label} @${difficulty}`,
        ).toBe('OVERRIDE_FRAGMENT');
      }
    }
  });

  it('rejects a one-word range include that is part of a longer phrase', () => {
    const source = 'The protein quality control system depends on chaperones.';
    const start = source.indexOf('protein');
    expect(
      refusalCode(() =>
        generateCloze({
          sourceMarkdown: source,
          difficulty: 85,
          options: { targetBlankCount: 0 },
          overrides: { include: [{ range: { start, end: start + 'protein'.length } }] },
        }),
      ),
    ).toBe('OVERRIDE_FRAGMENT');
  });

  it('rejects bare function-word includes in text, range, and candidateId forms', () => {
    const source =
      'The sodium channels open together during the pulse because they are not slow and the signal remains very strong despite fatigue, whether or not the cell rests.';
    const words = ['during', 'the', 'and', 'they', 'are', 'not', 'together', 'very', 'whether', 'despite'];
    const parsed = parseMarkdownDocument(source);
    const extraction = extractCandidates(parsed, { sourceMarkdown: source, difficulty: 70 });

    for (const word of words) {
      expect(
        refusalCode(() =>
          generateCloze({
            sourceMarkdown: source,
            difficulty: 70,
            options: { targetBlankCount: 0 },
            overrides: { include: [{ text: word }] },
          }),
        ),
        `text ${word}`,
      ).toBe('OVERRIDE_FRAGMENT');

      const start = source.indexOf(word);
      expect(
        refusalCode(() =>
          generateCloze({
            sourceMarkdown: source,
            difficulty: 70,
            options: { targetBlankCount: 0 },
            overrides: { include: [{ range: { start, end: start + word.length } }] },
          }),
        ),
        `range ${word}`,
      ).toBe('OVERRIDE_FRAGMENT');

      const candidate = extraction.candidates.find((entry) => entry.surface === word);
      expect(candidate, `candidate ${word}`).toBeDefined();
      expect(
        refusalCode(() =>
          generateCloze({
            sourceMarkdown: source,
            difficulty: 70,
            options: { targetBlankCount: 0 },
            overrides: { include: [{ candidateId: candidate!.candidateId }] },
          }),
        ),
        `candidateId ${word}`,
      ).toBe('OVERRIDE_FRAGMENT');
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
        expect(
          refusalCode(() =>
            generateCloze({
              sourceMarkdown: source,
              difficulty: 85,
              options: { targetBlankCount: 0 },
              overrides: { include: [{ text: selector }] },
            }),
          ),
          `${term}: include ${selector}`,
        ).toBe('OVERRIDE_FRAGMENT');
      }
    }
  });

  it('refuses an include that names a predicate clause', () => {
    // A verb-headed span is not an includable term, even when its object is
    // a valid automatic blank.
    const source = 'Ames test detects mutations.';
    for (const difficulty of [70, 85]) {
      expect(
        refusalCode(() =>
          generateCloze({
            sourceMarkdown: source,
            difficulty,
            options: { targetBlankCount: 0 },
            overrides: { include: [{ text: 'detects mutations' }] },
          }),
        ),
        `detects mutations @${difficulty}`,
      ).toBe('OVERRIDE_FRAGMENT');
    }
  });

  it('keeps the canonical refusal of an object include after a term subject', () => {
    // `4c98cf4` and `8c9bc2b` both refuse this selector. The sentence-initial
    // term owns the clause, so the object is not an independently includable
    // term at this occurrence; this is not a #88 regression.
    const source = 'Facilitated diffusion moves glucose.';
    for (const difficulty of [70, 85]) {
      expect(
        refusalCode(() =>
          generateCloze({
            sourceMarkdown: source,
            difficulty,
            options: { targetBlankCount: 0 },
            overrides: { include: [{ text: 'glucose' }] },
          }),
        ),
        `glucose @${difficulty}`,
      ).toBe('OVERRIDE_FRAGMENT');
    }
  });
});

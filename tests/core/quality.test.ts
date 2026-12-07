import { describe, expect, it } from 'vitest';
import { analyzeCandidates, generateCloze } from '../../src/core/index.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';

function blankTexts(source: string, difficulty: number) {
  return generateCloze({ sourceMarkdown: source, difficulty }).blanks.map((blank) =>
    source.slice(blank.range.start, blank.range.end),
  );
}

describe('automatic blank quality', () => {
  it('never blanks a numeral used only as a heading label or attached quantity', () => {
    const source = [
      '# 5. Why the balloon stays flat',
      '',
      'Aerobic respiration consumes 6 O2 molecules and produces 6 CO2 molecules.',
      '',
      'The reaction uses 1/2 mole of carbon at 300 °C.',
    ].join('\n');

    for (const difficulty of [45, 70, 85]) {
      const blanks = blankTexts(source, difficulty);
      expect(blanks.filter((text) => /^\d+$/.test(text))).toEqual([]);
      expect(blanks).not.toContain('6');
      // Prose fractions are quantities, not structural labels: keep them.
      expect(blanks).toContain('1/2');
    }
  });

  it('never blanks definition cues, light nouns, or bare predicates from prose', () => {
    const source = [
      'First, notice what **did** stick on that quiz.',
      '',
      'Check for the **P**: P means photosynthesis in NADP+.',
      '',
      'The plus sign means the carrier is missing electrons.',
      '',
      'When a plant builds glucose to release energy, the process is exergonic.',
    ].join('\n');

    const banned = new Set([
      'stick',
      'Check',
      'means',
      'sign',
      'release',
      'release energy',
      'means photosynthesis',
    ]);
    for (const difficulty of [45, 70, 85]) {
      const blanks = blankTexts(source, difficulty);
      expect(blanks.filter((text) => banned.has(text))).toEqual([]);
    }
    // The quality rule must not silence the concepts around the cues.
    expect(blankTexts(source, 85)).toEqual(expect.arrayContaining(['carrier', 'electrons']));
  });

  it('never blanks a prefix of a nominal run it cannot blank whole', () => {
    const source =
      'Oxygen sits at the end of the electron transport chain as the final electron acceptor.';
    const run = 'end of the electron transport chain';

    for (const difficulty of [45, 70, 85]) {
      const generated = generateCloze({ sourceMarkdown: source, difficulty });
      const eligible = analyzeCandidates({ sourceMarkdown: source, difficulty }).candidates.filter(
        (candidate) => candidate.eligible,
      );
      for (const blank of generated.blanks) {
        const text = source.slice(blank.range.start, blank.range.end);
        expect(run.startsWith(text) && text !== run).toBe(false);
        for (const longer of eligible) {
          const contains =
            longer.range.start <= blank.range.start && blank.range.end <= longer.range.end;
          if (contains && longer.surface.length > text.length && longer.surface.startsWith(text)) {
            throw new Error(`blank ${JSON.stringify(text)} is a prefix of ${JSON.stringify(longer.surface)}`);
          }
        }
      }
    }
  });

  it('keeps illustrative examples intact while blanking the surrounding concept', () => {
    const source =
      '**Entropy** measures the number of accessible microstates. ' +
      'For example, compressing a gas in an insulated cylinder raises its temperature because work is done on the system.';
    const parsed = parseMarkdownDocument(source);
    expect(parsed.illustrativeSpans.length).toBeGreaterThan(0);

    for (const difficulty of [45, 70, 85]) {
      const generated = generateCloze({ sourceMarkdown: source, difficulty });
      expect(generated.blanks.length).toBeGreaterThan(0);
      for (const blank of generated.blanks) {
        for (const span of parsed.illustrativeSpans) {
          const overlaps = blank.range.start < span.range.end && span.range.start < blank.range.end;
          expect(overlaps, `blank overlaps an example: ${source.slice(blank.range.start, blank.range.end)}`).toBe(false);
        }
      }
      expect(generated.clozeMarkdown).toContain(
        'For example, compressing a gas in an insulated cylinder',
      );
    }
  });
});

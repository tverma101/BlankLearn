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

  it('keeps a definition cue out of the blank at every position in the span', () => {
    const cueWords = new Set([
      'mean',
      'means',
      'meant',
      'called',
      'known',
      'defined',
      'refers',
      'referred',
      'denote',
      'denotes',
      'represent',
      'represents',
      'describe',
      'describes',
      'stand',
      'stands',
      'sign',
      'check',
    ]);
    const sources = [
      'Oxidation means loss of electrons.',
      'Photosynthesis means plants make sugar.',
      'P means photosynthesis is the process.',
      'This process is called osmosis.',
    ];

    for (const source of sources) {
      for (const difficulty of [45, 70, 85]) {
        for (const text of blankTexts(source, difficulty)) {
          const words = text.toLowerCase().match(/[\p{L}]+/gu) ?? [];
          expect(
            words.filter((word) => cueWords.has(word)),
            `blank ${JSON.stringify(text)} contains a definition cue`,
          ).toEqual([]);
        }
      }
    }

    // Cue at the tail: the concept before it is the blank, not `Oxidation means`.
    expect(blankTexts('Oxidation means loss of electrons.', 85)).toContain('Oxidation');
    expect(blankTexts('Oxidation means loss of electrons.', 85)).not.toContain(
      'Oxidation means',
    );
    // Cue at the head: the phrase after it is the remaining concept, not the cue.
    expect(blankTexts('P means photosynthesis is the process.', 85)).toContain(
      'photosynthesis',
    );
    expect(blankTexts('P means photosynthesis is the process.', 85)).not.toContain(
      'means photosynthesis',
    );
    // A determiner-led noun use is not a definition cue; keep the term.
    expect(blankTexts('A means of transport moves cargo.', 85)).toContain(
      'means of transport',
    );
    // A light noun in the middle does not turn the word before it into a
    // standalone truncated blank.
    expect(blankTexts('The control check confirms the result.', 85)).not.toContain(
      'control',
    );
  });

  it('recalls a content noun from an ordinary definitional sentence', () => {
    const cases = [
      { source: 'Glycolysis splits glucose in half.', expected: 'glucose', predicate: 'splits' },
      { source: 'Rubisco fixes carbon dioxide.', expected: 'carbon dioxide', predicate: 'fixes' },
      { source: '1. First concept is osmosis.', expected: 'osmosis', predicate: 'is' },
      { source: 'The first concept is osmosis.', expected: 'osmosis', predicate: 'is' },
      { source: 'Mitochondria produce ATP.', expected: 'ATP', predicate: 'produce' },
      { source: 'Insulin regulates blood sugar.', expected: 'blood sugar', predicate: 'regulates' },
      { source: 'Chlorophyll absorbs light energy.', expected: 'light energy', predicate: 'absorbs' },
    ];
    for (const { source, expected, predicate } of cases) {
      const blanks = blankTexts(source, 85);
      expect(blanks, source).toContain(expected);
      expect(blanks, source).not.toContain(predicate);
    }

    // A sentence-initial noun that also looks like a third-person verb is the
    // subject, not a predicate that opens an object.
    for (const difficulty of [45, 70, 85]) {
      expect(blankTexts('Cells decarboxylate.', difficulty)).toEqual([]);
    }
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

import { describe, expect, it } from 'vitest';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { extractCandidates } from '../../src/core/candidates.js';
import { generateCloze, gradeAnswers } from '../../src/core/index.js';

const OPTIONS = { targetBlankCount: 1, maxBlanksPerBlock: 20 };

function generate(sourceMarkdown: string, options = OPTIONS) {
  return generateCloze({ sourceMarkdown, difficulty: 85, options });
}

function blankTexts(sourceMarkdown: string, options = OPTIONS) {
  return generate(sourceMarkdown, options).blanks.map((blank) =>
    sourceMarkdown.slice(blank.range.start, blank.range.end),
  );
}

function quantityCandidates(sourceMarkdown: string) {
  const parsed = parseMarkdownDocument(sourceMarkdown);
  return extractCandidates(parsed, {
    sourceMarkdown,
    difficulty: 85,
    options: { targetBlankCount: 8, maxBlanksPerBlock: 20 },
  }).candidates.filter((candidate) => candidate.kind === 'unit');
}

const atomicCases: Array<{ name: string; source: string; quantity: string }> = [
  {
    name: 'integer ATP count',
    source: 'Glycolysis splits glucose in half and makes 2 ATP in the cytoplasm.',
    quantity: '2 ATP',
  },
  {
    name: 'zero ATP count',
    source: 'Fermentation produces 0 ATP but regenerates NAD+.',
    quantity: '0 ATP',
  },
  {
    name: 'negative temperature',
    source: 'Store the sample at -40 °C for one week.',
    quantity: '-40 °C',
  },
  {
    name: 'attached degree temperature',
    source: 'Incubate the sample at 37°C overnight.',
    quantity: '37°C',
  },
  {
    name: 'decimal compound unit',
    source: 'The acceleration is 9.8 m/s² during the fall.',
    quantity: '9.8 m/s²',
  },
  {
    name: 'caret exponent unit',
    source: 'The acceleration is 9.8 m/s^2 during the fall.',
    quantity: '9.8 m/s^2',
  },
  {
    name: 'volume exponent',
    source: 'The volume is 3 m³ after compression.',
    quantity: '3 m³',
  },
  {
    name: 'area exponent',
    source: 'The area is 4 cm² after cutting.',
    quantity: '4 cm²',
  },
  {
    name: 'thousands separator',
    source: 'The sample mass is 1,000 kg after drying.',
    quantity: '1,000 kg',
  },
  {
    name: 'fraction with unit',
    source: 'The reaction uses 1/2 mol of carbon at 25 °C.',
    quantity: '1/2 mol',
  },
  {
    name: 'percentage range',
    source: 'The enzyme is active across 5–10% of the range.',
    quantity: '5–10%',
  },
  {
    name: 'spaced percentage range',
    source: 'The enzyme is active across 5 – 10 % of the range.',
    quantity: '5 – 10 %',
  },
  {
    name: 'microgram prefix',
    source: 'The dose is 5 µg per kilogram of body mass.',
    quantity: '5 µg',
  },
  {
    name: 'kilohertz prefix',
    source: 'The signal is 12 kHz across the channel.',
    quantity: '12 kHz',
  },
  {
    name: 'milliliter prefix',
    source: 'The volume is 2.5 mL after transfer.',
    quantity: '2.5 mL',
  },
  {
    name: 'en dash range',
    source: 'Oxidative phosphorylation makes 32–34 ATP per glucose.',
    quantity: '32–34 ATP',
  },
  {
    name: 'em dash range',
    source: 'Oxidative phosphorylation makes 32—34 ATP per glucose.',
    quantity: '32—34 ATP',
  },
  {
    name: 'spaced en dash range',
    source: 'Oxidative phosphorylation makes 32 – 34 ATP per glucose.',
    quantity: '32 – 34 ATP',
  },
  {
    name: 'spaced em dash range',
    source: 'Oxidative phosphorylation makes 32 — 34 ATP per glucose.',
    quantity: '32 — 34 ATP',
  },
  {
    name: 'hyphen range',
    source: 'Oxidative phosphorylation makes 32-34 ATP per glucose.',
    quantity: '32-34 ATP',
  },
  {
    name: 'spaced hyphen range',
    source: 'Oxidative phosphorylation makes 32 - 34 ATP per glucose.',
    quantity: '32 - 34 ATP',
  },
  {
    name: 'to range',
    source: 'Oxidative phosphorylation makes 32 to 34 ATP per glucose.',
    quantity: '32 to 34 ATP',
  },
  {
    name: 'negative range',
    source: 'The potential ranges from -70 – -60 mV across the membrane.',
    quantity: '-70 – -60 mV',
  },
  {
    name: 'unicode minus range',
    source: 'The potential ranges from −70 to −60 mV across the membrane.',
    quantity: '−70 to −60 mV',
  },
  {
    name: 'non-breaking space',
    source: 'The quantity is 2\u00a0ATP with a non-breaking space.',
    quantity: '2\u00a0ATP',
  },
  {
    name: 'narrow no-break space',
    source: 'The dose is 5\u202fµg with a narrow space.',
    quantity: '5\u202fµg',
  },
  {
    name: 'sentence boundary',
    source: 'Glycolysis makes 2 ATP. Fermentation makes 0 ATP.',
    quantity: '2 ATP',
  },
  {
    name: 'line boundary',
    source: 'Glycolysis makes 2 ATP\nFermentation makes 0 ATP.',
    quantity: '2 ATP',
  },
];

describe('atomic quantity candidates', () => {
  for (const { name, source, quantity } of atomicCases) {
    it(`keeps ${name} as one blankable candidate`, () => {
      const candidates = quantityCandidates(source).filter(
        (candidate) => candidate.surface === quantity,
      );
      expect(candidates, name).toHaveLength(1);
      expect(candidates[0]?.eligible, name).toBe(true);
      expect(candidates[0]?.range, name).toEqual({
        start: source.indexOf(quantity),
        end: source.indexOf(quantity) + quantity.length,
      });

      const first = generate(source).blanks[0];
      expect(first, name).toBeDefined();
      expect(source.slice(first!.range.start, first!.range.end), name).toBe(quantity);
    });
  }

  it('never leaves a partial quantity blank at higher density', () => {
    const source = 'Oxidative phosphorylation makes 32–34 ATP per glucose molecule.';
    const texts = blankTexts(source, { targetBlankCount: 8, maxBlanksPerBlock: 20 });

    expect(texts).toContain('32–34 ATP');
    expect(texts).not.toContain('32');
    expect(texts).not.toContain('34');
    expect(texts).not.toContain('ATP');
  });

  it('keeps the fraction usable even when it has no unit', () => {
    const source = 'The reaction uses 1/2 mole of carbon at 300 °C.';
    const candidates = quantityCandidates(source).map((candidate) => candidate.surface);
    expect(candidates).toContain('300 °C');
    expect(candidates).not.toContain('1/2 mole');
    expect(blankTexts(source, { targetBlankCount: 8, maxBlanksPerBlock: 20 })).toContain('1/2');
  });

  it('keeps the range intact across a line break without eating the next line', () => {
    const source = 'The yield is 32–34 ATP\nand the control is 0 ATP.';
    const candidate = quantityCandidates(source).find((c) => c.surface === '32–34 ATP');
    expect(candidate?.range).toEqual({ start: 13, end: 22 });
  });
});

describe('quantity near misses and protected structure', () => {
  it('does not turn arbitrary nouns into units', () => {
    const source = 'The basket holds 2 apples and 3 oranges.';
    expect(quantityCandidates(source)).toEqual([]);
  });

  it('does not attach a numeral to a longer symbol', () => {
    expect(quantityCandidates('The word ATPase appears near 2 ATPase here.')).toEqual([]);
  });

  it('leaves chemistry formulas on their existing attached-symbol path', () => {
    const source = 'Aerobic respiration consumes 6 O2 molecules and produces 6 CO2 molecules.';
    expect(quantityCandidates(source)).toEqual([]);

    const parsed = parseMarkdownDocument(source);
    const candidates = extractCandidates(parsed, {
      sourceMarkdown: source,
      difficulty: 85,
      options: { targetBlankCount: 8, maxBlanksPerBlock: 20 },
    }).candidates.filter((candidate) => candidate.surface === '6');
    for (const candidate of candidates) {
      expect(candidate.eligible).toBe(false);
      expect(candidate.ineligibleReasons).toContain('bare-number');
    }
  });

  it('never blanks quantities in headings, code spans, or examples', () => {
    const source = [
      '# 7 ATP heading',
      '',
      '`8 ATP` stays literal.',
      '',
      'For example, the sample contains 5 ATP in the cytoplasm.',
      '',
      'Glycolysis makes 2 ATP in the cytoplasm.',
    ].join('\n');
    const parsed = parseMarkdownDocument(source);
    const generated = generate(source, { targetBlankCount: 8, maxBlanksPerBlock: 20 });
    const headingEnd = source.indexOf('\n');
    const codeStart = source.indexOf('`8 ATP`');
    const codeEnd = codeStart + '`8 ATP`'.length;

    for (const blank of generated.blanks) {
      expect(blank.range.start).toBeGreaterThanOrEqual(headingEnd);
      expect(blank.range.start < codeEnd && codeStart < blank.range.end).toBe(false);
      for (const span of parsed.illustrativeSpans) {
        const overlaps = blank.range.start < span.range.end && span.range.start < blank.range.end;
        expect(overlaps, JSON.stringify(source.slice(blank.range.start, blank.range.end))).toBe(false);
      }
    }

    const proseQuantity = source.indexOf('Glycolysis makes 2 ATP');
    expect(
      generated.blanks.some(
        (blank) =>
          blank.range.start === proseQuantity + 'Glycolysis makes '.length &&
          source.slice(blank.range.start, blank.range.end) === '2 ATP',
      ),
    ).toBe(true);
  });
});

describe('quantity stress corpus', () => {
  it('keeps every quantity atomic across a generated mixed corpus', () => {
    const quantities = [
      '2 ATP',
      '0 ATP',
      '32–34 ATP',
      '32—34 ATP',
      '32-34 ATP',
      '32 to 34 ATP',
      '2\u00a0ATP',
      '-70 – -60 mV',
      '−70 to −60 mV',
      '9.8 m/s²',
      '1,000 kg',
      '1/2 mol',
      '5–10%',
      '-40 °C',
      '37°C',
      '5 µg',
      '5\u202fµg',
      '12 kHz',
      '2.5 mL',
      '3 m³',
      '4 cm²',
    ];
    const nearMisses = ['2 apples', '2 ATPase', '6 O2 molecules', '1/2 cup', 'page 7'];
    const source = [
      ...quantities.map((quantity, i) => `Trial ${i + 1} records ${quantity} in the sample.`),
      ...nearMisses.map((near, i) => `Control ${i + 1} mentions ${near} without a quantity.`),
    ].join('\n\n');

    const extraction = extractCandidates(parseMarkdownDocument(source), {
      sourceMarkdown: source,
      difficulty: 85,
      options: { targetBlankCount: 200, maxBlanksPerBlock: 20 },
    });
    const unitSurfaces = new Set(
      extraction.candidates.filter((candidate) => candidate.kind === 'unit').map((candidate) => candidate.surface),
    );
    for (const quantity of quantities) expect(unitSurfaces, quantity).toContain(quantity);
    for (const near of nearMisses) {
      expect(
        [...unitSurfaces].some((surface) => surface.includes(near)),
        near,
      ).toBe(false);
    }

    const generated = generate(source, { targetBlankCount: 200, maxBlanksPerBlock: 20 });
    const ranges = quantities.map((quantity) => {
      const start = source.indexOf(quantity);
      return { quantity, start, end: start + quantity.length };
    });
    for (const blank of generated.blanks) {
      for (const range of ranges) {
        const overlaps = blank.range.start < range.end && range.start < blank.range.end;
        if (!overlaps) continue;
        expect(source.slice(blank.range.start, blank.range.end)).toBe(range.quantity);
      }
    }

    const answers = generated.blanks.map((blank) => ({
      blankId: blank.blankId,
      value: source.slice(blank.range.start, blank.range.end),
    }));
    const graded = gradeAnswers({
      generationInput: { sourceMarkdown: source, difficulty: 85, options: { targetBlankCount: 200, maxBlanksPerBlock: 20 } },
      exerciseId: generated.exerciseId,
      answers,
    });
    expect(graded.score.correct).toBe(generated.blanks.length);
  });
});

describe('quantity answer-key round-trip', () => {
  it('grades the whole quantity back to the exact source text', () => {
    const sourceMarkdown = [
      'Glycolysis makes 2 ATP in the cytoplasm.',
      'Fermentation produces 0 ATP but regenerates NAD+.',
      'Oxidative phosphorylation makes 32–34 ATP per glucose molecule.',
      'The membrane potential is -70 – -60 mV across the membrane.',
    ].join('\n\n');
    const options = { targetBlankCount: 10, maxBlanksPerBlock: 20 };
    const generated = generate(sourceMarkdown, options);
    const quantityTexts = generated.blanks
      .map((blank) => sourceMarkdown.slice(blank.range.start, blank.range.end))
      .filter((text) => text.includes('ATP') || text.includes('mV'));

    expect(quantityTexts).toEqual(
      expect.arrayContaining(['2 ATP', '0 ATP', '32–34 ATP', '-70 – -60 mV']),
    );
    for (const text of quantityTexts) {
      expect(text).not.toMatch(/^\d+$/);
      expect(text).not.toMatch(/^[−-]?\d+$/);
    }

    const answers = generated.blanks.map((blank) => ({
      blankId: blank.blankId,
      value: sourceMarkdown.slice(blank.range.start, blank.range.end),
    }));
    const graded = gradeAnswers({
      generationInput: {
        sourceMarkdown,
        difficulty: 85,
        options,
      },
      exerciseId: generated.exerciseId,
      answers,
    });

    expect(graded.score).toMatchObject({
      correct: generated.blanks.length,
      incorrect: 0,
      unanswered: 0,
      total: generated.blanks.length,
    });
    for (const result of graded.results) {
      const blank = generated.blanks.find((candidate) => candidate.blankId === result.blankId);
      expect(blank).toBeDefined();
      expect(result.expected).toBe(sourceMarkdown.slice(blank!.range.start, blank!.range.end));
    }
  });
});

import { describe, expect, it } from 'vitest';
import { exportAnkiCloze } from '../../src/core/export.js';
import type { AnkiExportBlank, AnkiExportInput } from '../../src/core/export.js';
import type { EngineResult, InternalBlank } from '../../src/core/types.js';

function makeBlank(
  blankId: string,
  answer: string,
  extra: Partial<InternalBlank> = {},
): InternalBlank {
  return {
    blankId,
    candidateId: `cand-${blankId}`,
    blockId: 'block-1',
    range: { start: 0, end: answer.length },
    displayLength: answer.length,
    hint: { length: answer.length },
    answer,
    normalizedAnswer: answer,
    acceptedAnswers: [],
    score: 1,
    kind: 'word',
    source: 'auto',
    ...extra,
  };
}

function makeEngine(
  clozeMarkdown: string,
  blanks: InternalBlank[],
): EngineResult {
  return {
    exerciseId: 'ex-1',
    algorithmVersion: 'test-v1',
    difficulty: {
      slider: 50,
      blanksPer100Words: 10,
      phraseMaxWords: 2,
      includeMathExpressions: true,
      hintLevel: 'length',
      minCandidateScore: 0,
    },
    clozeMarkdown,
    blanks,
    warnings: [],
    stats: {
      wordCount: 10,
      candidateCount: blanks.length,
      selectedCount: blanks.length,
      protectedSpanCount: 0,
    },
  };
}

describe('exportAnkiCloze: placeholder mode (EngineResult)', () => {
  it('replaces placeholders with sequential Anki cloze deletions', () => {
    const engine = makeEngine(
      'The process is \u27E6BL000001\u27E7 and the product is \u27E6BL000002\u27E7.',
      [makeBlank('BL000001', 'photosynthesis'), makeBlank('BL000002', 'oxygen')],
    );
    expect(exportAnkiCloze(engine)).toBe(
      'The process is {{c1::photosynthesis}} and the product is {{c2::oxygen}}.',
    );
  });

  it('maps deletions by blank id, not by position in the text', () => {
    const engine = makeEngine(
      '\u27E6BL000002\u27E7 then \u27E6BL000001\u27E7',
      [makeBlank('BL000001', 'photosynthesis'), makeBlank('BL000002', 'oxygen')],
    );
    expect(exportAnkiCloze(engine)).toBe(
      '{{c2::oxygen}} then {{c1::photosynthesis}}',
    );
  });

  it('still maps placeholders when blank ids use a different format', () => {
    const engine = makeEngine('A \u27E6BL000001\u27E7 B \u27E6BL000002\u27E7', [
      makeBlank('blank-1', 'one'),
      makeBlank('blank-2', 'two'),
    ]);
    expect(exportAnkiCloze(engine)).toBe('A {{c1::one}} B {{c2::two}}');
  });

  it('accepts a plain { clozeMarkdown, blanks } object', () => {
    const input: AnkiExportInput = {
      clozeMarkdown: 'Water: \u27E6BL000001\u27E7',
      blanks: [makeBlank('BL000001', 'H2O')],
    };
    expect(exportAnkiCloze(input)).toBe('Water: {{c1::H2O}}');
  });

  it('leaves placeholders with no matching blank untouched', () => {
    const engine = makeEngine('Lost \u27E6BL000009\u27E7 here', []);
    expect(exportAnkiCloze(engine)).toBe('Lost \u27E6BL000009\u27E7 here');
  });
});

describe('exportAnkiCloze: math preservation and escaping', () => {
  it('preserves math answers and surrounding math verbatim', () => {
    const engine = makeEngine(
      'Formula \u27E6BL000001\u27E7 and $x^{2}$ stays.',
      [makeBlank('BL000001', '$\\text{H}_2\\text{O}$')],
    );
    expect(exportAnkiCloze(engine)).toBe(
      'Formula {{c1::$\\text{H}_2\\text{O}$}} and $x^{2}$ stays.',
    );
  });

  it('escapes a closing-brace sequence inside the answer', () => {
    const engine = makeEngine('\u27E6BL000001\u27E7', [
      makeBlank('BL000001', 'a}}b'),
    ]);
    expect(exportAnkiCloze(engine)).toBe('{{c1::a&#125;}b}}');
  });

  it('escapes a trailing brace so it cannot close the deletion early', () => {
    const engine = makeEngine('\u27E6BL000001\u27E7', [
      makeBlank('BL000001', '\\text{H}_2\\text{O}'),
    ]);
    expect(exportAnkiCloze(engine)).toBe('{{c1::\\text{H}_2\\text{O&#125;}}');
  });

  it('escapes :: inside the answer so it is not read as a hint separator', () => {
    const engine = makeEngine('\u27E6BL000001\u27E7', [
      makeBlank('BL000001', 'std::vector'),
    ]);
    expect(exportAnkiCloze(engine)).toBe('{{c1::std:&#58;vector}}');
  });

  it('collapses whitespace inside answers', () => {
    const engine = makeEngine('\u27E6BL000001\u27E7', [
      makeBlank('BL000001', 'final\n  electron   acceptor'),
    ]);
    expect(exportAnkiCloze(engine)).toBe('{{c1::final electron acceptor}}');
  });
});

describe('exportAnkiCloze: numbering and hints', () => {
  it('numbers repeated answers separately by default', () => {
    const engine = makeEngine(
      '\u27E6BL000001\u27E7 and \u27E6BL000002\u27E7',
      [makeBlank('BL000001', 'ATP'), makeBlank('BL000002', 'ATP')],
    );
    expect(exportAnkiCloze(engine)).toBe('{{c1::ATP}} and {{c2::ATP}}');
  });

  it('shares a cloze number for identical answers with byAnswer numbering', () => {
    const engine = makeEngine(
      '\u27E6BL000001\u27E7 and \u27E6BL000002\u27E7',
      [makeBlank('BL000001', 'ATP'), makeBlank('BL000002', 'ATP')],
    );
    expect(exportAnkiCloze(engine, { numbering: 'byAnswer' })).toBe(
      '{{c1::ATP}} and {{c1::ATP}}',
    );
  });

  it('omits hints by default and adds them when requested', () => {
    const engine = makeEngine('\u27E6BL000001\u27E7', [
      makeBlank('BL000001', 'photosynthesis', {
        hint: { length: 14, firstLetter: 'p' },
      }),
    ]);
    expect(exportAnkiCloze(engine)).toBe('{{c1::photosynthesis}}');
    expect(exportAnkiCloze(engine, { includeHints: true })).toBe(
      '{{c1::photosynthesis::Hint: p\u2026 (14 chars)}}',
    );
  });
});

describe('exportAnkiCloze: source-range mode', () => {
  it('exports from (sourceMarkdown, blanks) recovering answers from ranges', () => {
    const source = 'Cells make ATP today.';
    const blanks: AnkiExportBlank[] = [
      { blankId: 'BL000001', range: { start: 11, end: 14 }, hint: { length: 3 } },
    ];
    expect(exportAnkiCloze(source, blanks)).toBe('Cells make {{c1::ATP}} today.');
  });

  it('exports from a { sourceMarkdown, blanks } object using internal answers', () => {
    const input: AnkiExportInput = {
      sourceMarkdown: 'Oxygen forms water.',
      blanks: [
        makeBlank('BL000001', 'water', { range: { start: 13, end: 18 } }),
      ],
    };
    expect(exportAnkiCloze(input)).toBe('Oxygen forms {{c1::water}}.');
  });

  it('skips overlapping later blanks deterministically (earliest wins)', () => {
    const source = 'abcdefghij';
    const blanks: AnkiExportBlank[] = [
      { blankId: 'BL000001', answer: 'abcde', range: { start: 0, end: 5 } },
      { blankId: 'BL000002', answer: 'defgh', range: { start: 3, end: 8 } },
    ];
    expect(exportAnkiCloze(source, blanks)).toBe('{{c1::abcde}}fghij');
  });
});

describe('exportAnkiCloze: invalid input', () => {
  it('throws when neither clozeMarkdown nor sourceMarkdown is available', () => {
    expect(() => exportAnkiCloze({ blanks: [] })).toThrow(TypeError);
  });

  it('throws for a missing blanks argument in two-argument form', () => {
    expect(() =>
      exportAnkiCloze('some source', undefined as unknown as AnkiExportBlank[]),
    ).toThrow(TypeError);
  });
});

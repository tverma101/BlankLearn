import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  Candidate,
  ClozeWarning,
  GenerationInput,
  ProtectedSpan,
} from '../../src/core/types.js';
import type { CandidateExtraction } from '../../src/core/internal.js';
import { candidateIdFor } from '../../src/core/hash.js';

type SelectImpl = (extraction: CandidateExtraction) => Candidate[];

const state = vi.hoisted(() => ({
  protectedSpans: [] as ProtectedSpan[],
  parsedWarnings: [] as ClozeWarning[],
  extractWarnings: [] as ClozeWarning[],
  candidates: [] as Candidate[],
  selectImpl: null as SelectImpl | null,
  parseThrows: false,
}));

vi.mock('../../src/core/markdown.js', () => ({
  parseMarkdownDocument: (source: string) => {
    if (state.parseThrows) throw new Error('parse boom');
    return {
    sourceMarkdown: source,
    blocks: [{ blockId: 'b1', type: 'paragraph', range: { start: 0, end: source.length } }],
    textNodes: [
      {
        nodeId: 'n1',
        blockId: 'b1',
        text: source,
        range: { start: 0, end: source.length },
        context: {
          inStrong: false,
          inEmphasis: false,
          inLink: false,
          inListItem: false,
          inBlockquote: false,
          inTableCell: false,
        },
      },
    ],
    protectedSpans: state.protectedSpans,
    warnings: state.parsedWarnings,
    wordCount: source.match(/\S+/g)?.length ?? 0,
    };
  },
}));

vi.mock('../../src/core/candidates.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/core/candidates.js')>();
  return {
    ...actual,
    extractCandidates: () => ({
      candidates: state.candidates,
      warnings: state.extractWarnings,
    }),
  };
});

vi.mock('../../src/core/select.js', () => ({
  selectCandidates: (extraction: CandidateExtraction) =>
    state.selectImpl
      ? { selected: state.selectImpl(extraction), warnings: [] }
      : {
          selected: extraction.candidates.filter((candidate) => candidate.eligible),
          warnings: [],
        },
}));

import { resolveDifficulty } from '../../src/core/difficulty.js';
import { generateCloze, generateClozeInternal } from '../../src/core/generate.js';
import { placeholderFor } from '../../src/core/output.js';

type Spec = {
  surface: string;
  kind?: Candidate['kind'];
  score?: number;
  eligible?: boolean;
  blockId?: string;
};

/** Build candidates for successive occurrences of each spec surface, in spec order. */
function buildCandidates(source: string, specs: Spec[]): Candidate[] {
  const searchFrom = new Map<string, number>();
  const occurrenceCounts = new Map<string, number>();
  return specs.map((spec) => {
    const from = searchFrom.get(spec.surface) ?? 0;
    const start = source.indexOf(spec.surface, from);
    if (start < 0) throw new Error(`surface not found: ${spec.surface}`);
    const end = start + spec.surface.length;
    searchFrom.set(spec.surface, end);
    const occurrence = occurrenceCounts.get(spec.surface) ?? 0;
    occurrenceCounts.set(spec.surface, occurrence + 1);
    const range = { start, end };
    const blockId = spec.blockId ?? 'b1';
    return {
      candidateId: candidateIdFor({ surface: spec.surface, range, blockId, occurrence }),
      surface: spec.surface,
      normalizedSurface: spec.surface.toLowerCase(),
      kind: spec.kind ?? 'word',
      range,
      blockId,
      score: spec.score ?? 0.8,
      reasons: ['test'],
      eligible: spec.eligible ?? true,
      ineligibleReasons: [],
      occurrence,
    } satisfies Candidate;
  });
}

function setup(source: string, specs: Spec[], options: {
  protectedSpans?: ProtectedSpan[];
  parsedWarnings?: ClozeWarning[];
  selectImpl?: SelectImpl;
} = {}): Candidate[] {
  void source;
  const candidates = buildCandidates(source, specs);
  state.candidates = candidates;
  state.protectedSpans = options.protectedSpans ?? [];
  state.parsedWarnings = options.parsedWarnings ?? [];
  state.extractWarnings = [];
  state.selectImpl = options.selectImpl ?? null;
  return candidates;
}

function internalInput(source: string, extra: Partial<GenerationInput> = {}): GenerationInput {
  return { sourceMarkdown: source, difficulty: 50, ...extra };
}

describe('generateClozeInternal', () => {
  beforeEach(() => {
    state.candidates = [];
    state.protectedSpans = [];
    state.parsedWarnings = [];
    state.extractWarnings = [];
    state.selectImpl = null;
    state.parseThrows = false;
  });

  it('formats placeholders in document order even when selection order differs', () => {
    const source = 'alpha beta gamma delta';
    const candidates = buildCandidates(source, [{ surface: 'alpha' }, { surface: 'gamma' }]);
    state.candidates = candidates;
    state.selectImpl = () => [candidates[1]!, candidates[0]!];

    const result = generateClozeInternal(internalInput(source, { difficulty: 100 }));

    expect(placeholderFor(1)).toBe('⟦BL000001⟧');
    expect(placeholderFor(12)).toBe('⟦BL000012⟧');
    expect(result.clozeMarkdown).toBe('⟦BL000001⟧ beta ⟦BL000002⟧ delta');
    expect(result.clozeMarkdown.match(/⟦BL\d{6}⟧/g)).toHaveLength(result.blanks.length);
    expect(result.blanks.map((b) => b.blankId)).toEqual(['BL000001', 'BL000002']);
    expect(result.blanks.map((b) => b.answer)).toEqual(['alpha', 'gamma']);
    expect(result.blanks[0]?.range).toEqual({ start: 0, end: 5 });
    expect(result.blanks[1]?.range).toEqual({ start: 11, end: 16 });
  });

  it('replaces ranges right-to-left so later offsets stay intact', () => {
    const source = 'one two three four five';
    setup(source, [{ surface: 'one' }, { surface: 'three' }, { surface: 'five' }]);

    const result = generateClozeInternal(internalInput(source, { difficulty: 100 }));

    expect(result.clozeMarkdown).toBe('⟦BL000001⟧ two ⟦BL000002⟧ four ⟦BL000003⟧');
    expect(result.stats.selectedCount).toBe(3);
  });

  it('keeps answers only in the internal result, never in the public response', () => {
    const source = 'The mitochondria produce energy.';
    setup(source, [{ surface: 'mitochondria' }]);
    const input = internalInput(source);

    const internal = generateClozeInternal(input);
    expect(internal.blanks).toHaveLength(1);
    expect(internal.blanks[0]).toMatchObject({
      answer: 'mitochondria',
      normalizedAnswer: 'mitochondria',
      acceptedAnswers: ['mitochondria'],
      source: 'auto',
      kind: 'word',
    });

    const pub = generateCloze(input);
    expect(pub.blanks[0]?.candidateId).toMatch(/^cand_[0-9a-f]{20}$/);
    expect(JSON.stringify(pub)).not.toContain('mitochondria');
    expect(JSON.stringify(pub)).not.toContain('Mitochondria');
    for (const blank of pub.blanks) {
      expect(blank).not.toHaveProperty('answer');
      expect(blank).not.toHaveProperty('normalizedAnswer');
      expect(blank).not.toHaveProperty('acceptedAnswers');
      expect(Object.keys(blank).sort()).toEqual(
        ['blankId', 'blockId', 'candidateId', 'displayLength', 'hint', 'range']
      );
    }
  });

  it('is deterministic across repeats and object key order, and varies with difficulty', () => {
    const source = 'alpha beta gamma delta epsilon';
    setup(source, [{ surface: 'alpha' }, { surface: 'gamma' }]);

    const first = generateClozeInternal({
      sourceMarkdown: source,
      difficulty: 50,
      options: { targetBlankCount: 2, hintLevel: 'length' },
    });
    const second = generateClozeInternal({
      options: { hintLevel: 'length', targetBlankCount: 2 },
      difficulty: 50,
      sourceMarkdown: source,
    });
    const differentDifficulty = generateClozeInternal({
      sourceMarkdown: source,
      difficulty: 51,
      options: { targetBlankCount: 2, hintLevel: 'length' },
    });

    expect(second).toEqual(first);
    expect(first.exerciseId).toMatch(/^ex_[0-9a-f]{20}$/);
    expect(differentDifficulty.exerciseId).not.toBe(first.exerciseId);
  });

  it('preserves unicode text and uses UTF-16 source offsets', () => {
    const source = '😀 Caf\u00e9 e\u0301 photosynthesis and \u6771\u4eac metabolism.';
    const smileStart = source.indexOf('😀');
    const candidates = setup(source, [
      { surface: '😀' },
      { surface: 'photosynthesis' },
      { surface: 'metabolism' },
    ]);

    const result = generateClozeInternal(
      internalInput(source, { difficulty: 100, options: { hintLevel: 'first-and-length' } })
    );

    expect(result.blanks.map((b) => b.range)).toEqual(candidates.map((c) => c.range));
    expect(result.blanks[0]?.range).toEqual({ start: smileStart, end: smileStart + 2 });
    // displayLength / hint length count code points, not UTF-16 units.
    expect(result.blanks[0]?.displayLength).toBe(1);
    expect(result.blanks[0]?.hint).toEqual({ length: 1 });
    expect(result.blanks[1]?.answer).toBe('photosynthesis');
    expect(result.clozeMarkdown).toContain('Caf\u00e9 e\u0301 ');
    expect(result.clozeMarkdown).toContain('\u6771\u4eac ');
    expect(result.clozeMarkdown).toBe(
      '⟦BL000001⟧ Caf\u00e9 e\u0301 ⟦BL000002⟧ and \u6771\u4eac ⟦BL000003⟧.'
    );
  });

  it('preserves math and code spans verbatim', () => {
    const source = 'Energy is $E = mc^2$ in physics and code `x=1` stays.';
    const mathRange = {
      start: source.indexOf('$E = mc^2$'),
      end: source.indexOf('$E = mc^2$') + '$E = mc^2$'.length,
    };
    const codeRange = {
      start: source.indexOf('`x=1`'),
      end: source.indexOf('`x=1`') + '`x=1`'.length,
    };
    setup(source, [{ surface: 'Energy' }, { surface: 'physics' }], {
      protectedSpans: [
        { kind: 'inline-math', raw: '$E = mc^2$', range: mathRange, blockId: 'b1' },
        { kind: 'inline-code', raw: '`x=1`', range: codeRange, blockId: 'b1' },
      ],
    });

    const result = generateClozeInternal(internalInput(source, { difficulty: 100 }));

    expect(result.clozeMarkdown).toContain('$E = mc^2$');
    expect(result.clozeMarkdown).toContain('`x=1`');
    expect(result.clozeMarkdown).not.toMatch(/\$⟦BL\d{6}⟧\$/);
    expect(result.blanks.map((b) => b.answer)).toEqual(['Energy', 'physics']);
    expect(result.stats.protectedSpanCount).toBe(2);
  });

  it('passes parser warnings through', () => {
    const source = 'alpha and $unclosed math';
    setup(source, [{ surface: 'alpha' }], {
      parsedWarnings: [{ code: 'UNCLOSED_MATH', message: 'Unclosed math span.' }],
    });

    const result = generateClozeInternal(internalInput(source));

    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'UNCLOSED_MATH' })
    );
  });

  it('forces include overrides by candidateId even when selection dropped them', () => {
    const source = 'alpha beta gamma';
    const candidates = setup(source, [
      { surface: 'alpha' },
      { surface: 'beta' },
      { surface: 'gamma', score: 0.1 },
    ], { selectImpl: () => [candidates[0]!] });

    const result = generateClozeInternal(
      internalInput(source, {
        overrides: { include: [{ candidateId: candidates[2]!.candidateId }] },
      })
    );

    expect(result.blanks.map((b) => b.answer)).toEqual(['alpha', 'gamma']);
    expect(result.blanks.find((b) => b.answer === 'gamma')?.source).toBe('override');
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'MANUAL_OVERRIDE_APPLIED' })
    );
  });

  it('forces include overrides by text and 0-based occurrence', () => {
    const source = 'alpha, beta and alpha, gamma';
    const candidates = buildCandidates(source, [
      { surface: 'alpha' },
      { surface: 'beta' },
      { surface: 'alpha' },
      { surface: 'gamma' },
    ]);
    state.candidates = candidates;
    state.selectImpl = () => [candidates[1]!, candidates[3]!];

    // Both occurrences are explicit so the repeated answer is fully hidden;
    // a single occurrence would be a self-answering blank and is rejected.
    const result = generateClozeInternal(
      internalInput(source, {
        overrides: {
          include: [
            { text: 'alpha', occurrence: 0 },
            { text: 'alpha', occurrence: 1 },
          ],
        },
      })
    );

    expect(result.blanks.map((b) => b.answer)).toEqual(['alpha', 'beta', 'alpha', 'gamma']);
    const forced = result.blanks.find((b) => b.range.start === candidates[2]!.range.start)!;
    expect(forced.range).toEqual(candidates[2]!.range);
    expect(forced.source).toBe('override');
  });

  it('creates an explicit blank from a range include override', () => {
    const source = 'the quick brown fox jumps';
    setup(source, [{ surface: 'quick' }]);
    const range = {
      start: source.indexOf('brown'),
      end: source.indexOf('fox') + 3,
    };

    const result = generateClozeInternal(
      internalInput(source, { overrides: { include: [{ range }] } })
    );

    expect(result.blanks.map((b) => b.answer)).toEqual(['quick', 'brown fox']);
    const explicit = result.blanks[1]!;
    expect(explicit.kind).toBe('explicit');
    expect(explicit.source).toBe('override');
    expect(result.clozeMarkdown).toBe('the ⟦BL000001⟧ ⟦BL000002⟧ jumps');
  });

  it('records acceptedAnswers aliases from include overrides', () => {
    const source = 'alpha beta';
    const candidates = setup(source, [{ surface: 'alpha' }, { surface: 'beta' }]);

    const result = generateClozeInternal(
      internalInput(source, {
        overrides: {
          include: [
            {
              candidateId: candidates[0]!.candidateId,
              acceptedAnswers: ['alpha ', 'one'],
            },
          ],
        },
      })
    );

    const blank = result.blanks.find((b) => b.answer === 'alpha')!;
    expect(blank.acceptedAnswers).toEqual(['alpha', 'alpha ', 'one']);
  });

  it('applies exclude overrides by candidateId, text, and range', () => {
    const source = 'alpha, beta, gamma, delta, epsilon.';
    const candidates = setup(source, [
      { surface: 'alpha' },
      { surface: 'beta' },
      { surface: 'gamma' },
      { surface: 'delta' },
      { surface: 'epsilon' },
    ]);

    const result = generateClozeInternal(
      internalInput(source, {
        difficulty: 100,
        overrides: {
          exclude: [
            { candidateId: candidates[1]!.candidateId },
            { text: 'delta' },
            { range: candidates[4]!.range },
          ],
        },
      })
    );

    expect(result.blanks.map((b) => b.answer)).toEqual(['alpha', 'gamma']);
  });

  it('clamps an oversized explicit target to the available candidates', () => {
    const source = 'alpha beta';
    setup(source, [{ surface: 'alpha' }, { surface: 'beta' }]);

    const result = generateClozeInternal(
      internalInput(source, { options: { targetBlankCount: 99 } })
    );

    expect(result.blanks).toHaveLength(2);
    expect(result.stats.selectedCount).toBe(2);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'TARGET_CLAMPED' })
    );
  });

  it('caps selection at an explicit target, keeping the highest scores', () => {
    const source = 'alpha beta gamma';
    setup(source, [
      { surface: 'alpha', score: 0.9 },
      { surface: 'beta', score: 0.5 },
      { surface: 'gamma', score: 0.7 },
    ]);

    const result = generateClozeInternal(
      internalInput(source, { options: { targetBlankCount: 1 } })
    );

    expect(result.blanks.map((b) => b.answer)).toEqual(['alpha']);
  });

  it('does not resurrect candidates the selector rejected to meet an explicit target', () => {
    const source = 'alpha beta gamma';
    const candidates = setup(source, [
      { surface: 'alpha', score: 0.9 },
      { surface: 'beta', score: 0.5 },
      { surface: 'gamma', score: 0.7 },
    ], { selectImpl: () => [candidates[0]!] });

    const result = generateClozeInternal(
      internalInput(source, { options: { targetBlankCount: 2 } })
    );

    expect(result.blanks.map((b) => b.answer)).toEqual(['alpha']);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'TARGET_CLAMPED' })
    );
  });

  it('resolves difficulty through the real request/difficulty boundary', () => {
    const source = 'alpha beta';
    setup(source, [{ surface: 'alpha' }]);

    const result = generateClozeInternal({ sourceMarkdown: source, difficulty: 67 });

    expect(result.difficulty).toEqual(resolveDifficulty(67));
  });

  it('clamps difficulty into 0..100', () => {
    const source = 'alpha beta';
    setup(source, [{ surface: 'alpha' }]);

    const high = generateClozeInternal({ sourceMarkdown: source, difficulty: 250 });
    const low = generateClozeInternal({ sourceMarkdown: source, difficulty: -3 });

    expect(high.difficulty.slider).toBe(100);
    expect(low.difficulty.slider).toBe(0);
    expect(high.warnings).toContainEqual(expect.objectContaining({ code: 'TARGET_CLAMPED' }));
  });

  it('honors hint levels', () => {
    const source = 'glucose breaks down';
    setup(source, [{ surface: 'glucose' }]);

    const firstAndLength = generateClozeInternal(
      internalInput(source, { options: { hintLevel: 'first-and-length' } })
    );
    const none = generateClozeInternal(
      internalInput(source, { options: { hintLevel: 'none' } })
    );

    expect(firstAndLength.blanks[0]?.hint).toEqual({ length: 7, firstLetter: 'g' });
    expect(none.blanks[0]?.hint).toEqual({ length: 7 });
    expect(none.blanks[0]?.hint).not.toHaveProperty('firstLetter');
  });

  it('keeps repeated answers only when explicitly opted in and every occurrence is hidden', () => {
    const source = 'cell grows and cell divides';
    setup(source, [{ surface: 'cell' }, { surface: 'cell' }]);

    const repeated = generateClozeInternal(
      internalInput(source, { difficulty: 100, options: { allowRepeatAnswers: true } })
    );
    const unique = generateClozeInternal(internalInput(source, { difficulty: 100 }));

    // Opting in lets both occurrences be blanked, hiding the answer.
    expect(repeated.blanks).toHaveLength(2);
    // The default allows one blank per answer, but the second "cell" would
    // remain readable, so the leak rule removes the lone blank entirely.
    expect(unique.blanks).toHaveLength(0);
  });

  it('resolves overlapping candidates deterministically by score', () => {
    const source = 'oxidative phosphorylation pathway';
    setup(source, [
      { surface: 'oxidative phosphorylation', score: 0.9 },
      { surface: 'phosphorylation', score: 0.99 },
    ]);

    const result = generateClozeInternal(internalInput(source));

    expect(result.blanks).toHaveLength(1);
    expect(result.blanks[0]?.answer).toBe('phosphorylation');
  });

  it('warns when forced blanks end up adjacent', () => {
    const source = 'alpha beta gamma';
    const candidates = setup(source, [{ surface: 'alpha' }, { surface: 'beta' }], {
      selectImpl: () => [],
    });

    const result = generateClozeInternal(
      internalInput(source, {
        overrides: {
          include: [
            { candidateId: candidates[0]!.candidateId },
            { candidateId: candidates[1]!.candidateId },
          ],
        },
      })
    );

    expect(result.blanks).toHaveLength(2);
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'ADJACENT_BLANKS' }));
  });

  it('respects maxBlanksPerBlock for automatic blanks', () => {
    const source = 'alpha beta gamma';
    setup(source, [
      { surface: 'alpha', score: 0.9 },
      { surface: 'beta', score: 0.8 },
    ]);

    const result = generateClozeInternal(
      internalInput(source, { options: { maxBlanksPerBlock: 1 } })
    );

    expect(result.blanks.map((b) => b.answer)).toEqual(['alpha']);
  });

  it('fails gracefully on empty and pathological input', () => {
    setup('', []);
    const empty = generateClozeInternal({ sourceMarkdown: '', difficulty: 50 });
    expect(empty.clozeMarkdown).toBe('');
    expect(empty.blanks).toEqual([]);
  });

  it('fails gracefully when parsing throws', () => {
    const source = 'alpha beta $broken';
    setup(source, [{ surface: 'alpha' }]);
    state.parseThrows = true;

    const result = generateClozeInternal(internalInput(source));
    const repeat = generateClozeInternal(internalInput(source));

    expect(result.clozeMarkdown).toBe(source);
    expect(result.blanks).toEqual([]);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'UNSUPPORTED_MARKDOWN_SKIPPED' })
    );
    expect(result.exerciseId).toMatch(/^ex_[0-9a-f]{20}$/);
    expect(repeat.exerciseId).toBe(result.exerciseId);
  });
});

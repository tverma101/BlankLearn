import { describe, expect, it } from 'vitest';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { extractCandidates } from '../../src/core/candidates.js';
import { resolveDifficulty, selectCandidates } from '../../src/core/select.js';
import type { Candidate, GenerationInput } from '../../src/core/types.js';

function run(sourceMarkdown: string, difficulty = 50, options?: GenerationInput['options'], overrides?: GenerationInput['overrides']) {
  const parsed = parseMarkdownDocument(sourceMarkdown);
  const input: GenerationInput = { sourceMarkdown, difficulty, options, overrides };
  const extraction = extractCandidates(parsed, input);
  const selection = selectCandidates(extraction, parsed, input);
  return { parsed, extraction, selection, input };
}

function assertNoOverlaps(selected: Candidate[]): void {
  const sorted = [...selected].sort((a, b) => a.range.start - b.range.start);
  for (let i = 1; i < sorted.length; i += 1) {
    expect(sorted[i]!.range.start).toBeGreaterThanOrEqual(sorted[i - 1]!.range.end);
  }
}

describe('resolveDifficulty', () => {
  it('resolves endpoints', () => {
    expect(resolveDifficulty(0)).toEqual({
      slider: 0,
      blanksPer100Words: 4,
      phraseMaxWords: 1,
      includeMathExpressions: false,
      hintLevel: 'first-and-length',
      minCandidateScore: 10,
    });
    expect(resolveDifficulty(100)).toEqual({
      slider: 100,
      blanksPer100Words: 22,
      phraseMaxWords: 4,
      includeMathExpressions: true,
      hintLevel: 'none',
      minCandidateScore: 4,
    });
  });

  it('clamps out-of-range input and defaults non-finite input to 50', () => {
    expect(resolveDifficulty(-40).slider).toBe(0);
    expect(resolveDifficulty(250).slider).toBe(100);
    expect(resolveDifficulty(Number.NaN).slider).toBe(50);
    expect(resolveDifficulty(50).blanksPer100Words).toBe(13);
    expect(resolveDifficulty(50).hintLevel).toBe('length');
  });

  it('is monotonic in density and minimum score', () => {
    let prevBlanks = -Infinity;
    let prevMin = Infinity;
    for (let s = 0; s <= 100; s += 10) {
      const r = resolveDifficulty(s);
      expect(r.blanksPer100Words).toBeGreaterThanOrEqual(prevBlanks);
      expect(r.minCandidateScore).toBeLessThanOrEqual(prevMin);
      prevBlanks = r.blanksPer100Words;
      prevMin = r.minCandidateScore;
    }
  });

  it('applies documented thresholds', () => {
    expect(resolveDifficulty(24).phraseMaxWords).toBe(1);
    expect(resolveDifficulty(25).phraseMaxWords).toBe(2);
    expect(resolveDifficulty(74).phraseMaxWords).toBe(3);
    expect(resolveDifficulty(75).phraseMaxWords).toBe(4);
    expect(resolveDifficulty(59).includeMathExpressions).toBe(false);
    expect(resolveDifficulty(60).includeMathExpressions).toBe(true);
    expect(resolveDifficulty(33).hintLevel).toBe('first-and-length');
    expect(resolveDifficulty(34).hintLevel).toBe('length');
    expect(resolveDifficulty(66).hintLevel).toBe('length');
    expect(resolveDifficulty(67).hintLevel).toBe('none');
  });

  it('lets explicit options override the slider', () => {
    expect(resolveDifficulty(0, { includeMathExpressions: true }).includeMathExpressions).toBe(true);
    expect(resolveDifficulty(100, { includeMathExpressions: false }).includeMathExpressions).toBe(false);
    expect(resolveDifficulty(0, { hintLevel: 'length' }).hintLevel).toBe('length');
    expect(resolveDifficulty(0, { hintLevel: 'auto' }).hintLevel).toBe('first-and-length');
    expect(resolveDifficulty(100, { allowPhrases: false }).phraseMaxWords).toBe(1);
  });
});

describe('selectCandidates', () => {
  it('filters by minimum score: plain sentences yield nothing at difficulty 0', () => {
    const source = 'the cat sat on a mat near the door today';
    expect(run(source, 0).selection.selected).toHaveLength(0);
    const hard = run(source, 100, { allowPhrases: false }).selection.selected;
    expect(hard.map((c) => c.surface)).toEqual(['cat', 'mat']);
    assertNoOverlaps(hard);
  });

  it('respects an explicit targetBlankCount', () => {
    const source =
      '**alpha** bravo charlie delta echo foxtrot.\n\n**golf** hotel india juliet kilo lima.\n\n**mike** november oscar papa quebec romeo.';
    const { selection } = run(source, 50, { targetBlankCount: 2 });
    expect(selection.selected.map((c) => c.surface)).toEqual(['alpha', 'golf']);
    assertNoOverlaps(selection.selected);
  });

  it('clamps an impossible target with a TARGET_CLAMPED warning (quality over quota)', () => {
    const source = 'the cat sat on a mat near the door today';
    const { selection } = run(source, 0, { targetBlankCount: 5 });
    expect(selection.selected).toHaveLength(0);
    expect(selection.warnings.some((w) => w.code === 'TARGET_CLAMPED')).toBe(true);
  });

  it('enforces the default per-block cap for headings and honours maxBlanksPerBlock', () => {
    const source = '# **Alpha Beta Gamma Delta Epsilon Zeta**\n\nBody text follows here with several **important** concept terms inside.';
    const { parsed, selection } = run(source, 100, { minTokenGapWithinBlock: 0 });
    const heading = parsed.blocks.find((b) => b.type === 'heading');
    expect(selection.selected.filter((c) => c.blockId === heading?.blockId)).toHaveLength(1);

    const overridden = run(source, 100, { minTokenGapWithinBlock: 0, maxBlanksPerBlock: 3 });
    expect(overridden.selection.selected.filter((c) => c.blockId === heading?.blockId)).toHaveLength(3);
  });

  it('enforces minimum token spacing within a block', () => {
    const source = '**alpha** bravo **echo** charlie delta foxtrot golf hotel.';
    const { selection } = run(source, 100, { allowPhrases: false });
    expect(selection.selected.map((c) => c.surface)).toEqual(['alpha', 'charlie']);
  });

  it('never selects overlapping candidates (phrase wins over its words)', () => {
    const source = 'The water cycle drives weather systems across the planet today.';
    const { selection } = run(source, 90);
    assertNoOverlaps(selection.selected);
    expect(selection.selected.some((c) => c.kind === 'phrase')).toBe(true);
    expect(selection.selected[0]?.surface).toContain('water');
    const overlapsWater = selection.selected.filter(
      (c) => c.range.start < selection.selected[0]!.range.end && selection.selected[0]!.range.start < c.range.end,
    );
    expect(overlapsWater).toHaveLength(1);
  });

  it('honours allowRepeatAnswers', () => {
    const source = '**DNA** stores hereditary information in cells.\n\n**DNA** determines traits in organisms.';
    const repeated = run(source, 100).selection.selected;
    expect(repeated.filter((c) => c.surface === 'DNA')).toHaveLength(2);
    const unique = run(source, 100, { allowRepeatAnswers: false }).selection.selected;
    expect(unique.filter((c) => c.surface === 'DNA')).toHaveLength(1);
  });

  it('breaks score ties by reading order', () => {
    const source =
      '**zebra** stripes cover equids in savanna grasslands today.\n\n**apple** orchards grow in temperate valleys during spring.';
    const { selection } = run(source, 50, { targetBlankCount: 1 });
    expect(selection.selected[0]?.surface).toBe('zebra');
  });

  it('returns selections in reading order regardless of score order', () => {
    const source = 'delta appears after **alpha** rises in this small group today.';
    const { selection } = run(source, 100, { allowPhrases: false });
    expect(selection.selected.map((c) => c.surface)).toEqual(['delta', 'alpha']);
  });

  it('selects atomic math only when enabled', () => {
    const source = 'The variable $x=2$ determines the final answer value today.';
    const hard = run(source, 100, { targetBlankCount: 1 });
    expect(hard.selection.selected[0]?.kind).toBe('math');
    expect(hard.selection.selected[0]?.surface).toBe('$x=2$');

    const easy = run(source, 100, { targetBlankCount: 1, includeMathExpressions: false });
    expect(easy.selection.selected[0]?.kind).not.toBe('math');

    const lowDifficulty = run(source, 0, { targetBlankCount: 1 });
    expect(lowDifficulty.selection.selected).toHaveLength(0);
  });

  it('applies exclude overrides by text', () => {
    const source = '**photosynthesis** is a process plants use daily in sunlight today.';
    const { selection } = run(source, 100, undefined, { exclude: [{ text: 'photosynthesis' }] });
    expect(selection.selected.some((c) => c.surface === 'photosynthesis')).toBe(false);
    expect(selection.warnings.some((w) => w.code === 'MANUAL_OVERRIDE_APPLIED')).toBe(true);
  });

  it('forces include overrides by range even below the score threshold', () => {
    const source = 'the quiet river flows through the valley today';
    const range = { start: source.indexOf('river'), end: source.indexOf('river') + 'river'.length };
    const { selection } = run(source, 0, undefined, { include: [{ range }] });
    expect(selection.selected.map((c) => c.surface)).toContain('river');
    expect(selection.warnings.some((w) => w.code === 'MANUAL_OVERRIDE_APPLIED')).toBe(true);
  });

  it('forces include overrides by candidateId and by text occurrence', () => {
    const source = 'the quiet river flows through the valley today near cells and cells divide';
    const parsed = parseMarkdownDocument(source);
    const extraction = extractCandidates(parsed, { sourceMarkdown: source, difficulty: 0 });
    const valley = extraction.candidates.find((c) => c.surface === 'valley');
    expect(valley).toBeTruthy();
    const byId = selectCandidates(extraction, parsed, {
      sourceMarkdown: source,
      difficulty: 0,
      overrides: { include: [{ candidateId: valley!.candidateId }] },
    });
    expect(byId.selected.map((c) => c.surface)).toContain('valley');

    const secondCells = run(source, 0, undefined, { include: [{ text: 'cells', occurrence: 1 }] });
    const picked = secondCells.selection.selected.find((c) => c.surface === 'cells');
    expect(picked?.range.start).toBe(source.lastIndexOf('cells'));
  });

  it('rejects fabricated candidates that overlap protected spans', () => {
    const source = 'Use `codeword` in this important sentence about entropy today.';
    const parsed = parseMarkdownDocument(source);
    const extraction = extractCandidates(parsed, { sourceMarkdown: source, difficulty: 100 });
    const start = source.indexOf('codeword');
    const fake: Candidate = {
      candidateId: 'c999999',
      surface: 'codeword',
      normalizedSurface: 'codeword',
      kind: 'word',
      range: { start, end: start + 'codeword'.length },
      blockId: parsed.blocks[0]!.blockId,
      score: 999,
      reasons: ['fabricated'],
      eligible: true,
      ineligibleReasons: [],
      occurrence: 0,
    };
    const selection = selectCandidates(
      { candidates: [fake, ...extraction.candidates], warnings: [] },
      parsed,
      { sourceMarkdown: source, difficulty: 100, options: { targetBlankCount: 1 } },
    );
    expect(selection.selected.map((c) => c.surface)).not.toContain('codeword');
  });

  it('warns when a prose block has no eligible candidates', () => {
    const source = 'This is it and that is all of it here.';
    const { selection } = run(source, 50);
    expect(selection.warnings.some((w) => w.code === 'NO_CANDIDATES_IN_BLOCK')).toBe(true);
  });

  it('never selects stopwords or protected-overlap candidates', () => {
    const source = 'Entropy increases when $value = entropy here steadily and the system cools.';
    const { selection } = run(source, 100);
    assertNoOverlaps(selection.selected);
    for (const c of selection.selected) {
      expect(c.normalizedSurface).not.toBe('the');
      expect(c.ineligibleReasons).toEqual([]);
    }
    expect(selection.selected.some((c) => c.surface === '$value = entropy here steadily and the system cools.')).toBe(false);
  });
});

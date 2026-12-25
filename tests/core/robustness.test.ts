import { describe, expect, it } from 'vitest';
import { MAX_SOURCE_BYTES } from '../../src/core/constants.js';
import { analyzeCandidates, generateCloze, gradeAnswers } from '../../src/core/index.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import { extractCandidates } from '../../src/core/candidates.js';
import type { GenerationInput } from '../../src/core/types.js';

function generate(input: unknown) {
  return generateCloze(input as GenerationInput);
}

function pseudoWord(index: number): string {
  let value = index;
  let word = '';
  for (let i = 0; i < 6; i += 1) {
    word += String.fromCharCode(97 + (value % 26));
    value = Math.floor(value / 26);
  }
  return word;
}

describe('generation robustness', () => {
  it('degrades gracefully on empty, whitespace-only, and non-string sources', () => {
    for (const source of ['', '   \n\n\t  ', null, undefined, 42, { toString: () => 'x' }]) {
      const result = generate({ sourceMarkdown: source, difficulty: 50 });
      expect(result.blanks).toEqual([]);
      expect(typeof result.clozeMarkdown).toBe('string');
      expect(result.exerciseId).toMatch(/^ex_[0-9a-f]{20}$/);
    }

    const noObject = generate(null);
    expect(noObject.blanks).toEqual([]);
    expect(noObject.clozeMarkdown).toBe('');
  });

  it('rejects oversized sources without parsing or throwing', { retry: 2 }, () => {
    const source = 'Photosynthesis converts light energy. '.repeat(
      Math.ceil((MAX_SOURCE_BYTES + 1) / 38),
    );
    expect(new TextEncoder().encode(source).byteLength).toBeGreaterThan(MAX_SOURCE_BYTES);
    const started = Date.now();
    const result = generate({ sourceMarkdown: source, difficulty: 60 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result.blanks).toEqual([]);
    expect(result.clozeMarkdown).toBe(source);
    expect(result.warnings.some((warning) => warning.code === 'SOURCE_TOO_LARGE')).toBe(true);

    const analysis = analyzeCandidates({ sourceMarkdown: source, difficulty: 60 });
    expect(analysis.candidates).toEqual([]);
    expect(analysis.warnings.some((warning) => warning.code === 'SOURCE_TOO_LARGE')).toBe(true);
  });

  it('subdivides a long single paragraph so a pasted note stays quiz-sized', () => {
    const words = Array.from({ length: 1200 }, (_, index) => pseudoWord(index));
    // Each pseudo-word sits in a determiner-led noun phrase so the test is
    // about chunking, not about proving arbitrarily shaped tokens are nouns.
    const source = words.map((word) => `The ${word}.`).join(' ');
    const parsed = parseMarkdownDocument(source);
    expect(parsed.blocks.filter((block) => block.type === 'paragraph')).toHaveLength(1);

    const result = generate({ sourceMarkdown: source, difficulty: 85 });
    expect(result.blanks.length).toBeGreaterThanOrEqual(30);
    const answers = result.blanks.map((blank) =>
      source.slice(blank.range.start, blank.range.end).trim().toLowerCase(),
    );
    expect(new Set(answers).size).toBe(answers.length);

    // An explicit cap is still a cap for the real paragraph, not each chunk.
    const capped = generate({
      sourceMarkdown: source,
      difficulty: 85,
      options: { maxBlanksPerBlock: 2 },
    });
    expect(capped.blanks).toHaveLength(2);
  });

  it('warns instead of silently returning an unusable all-repeat document', () => {
    const unit = 'mitochondria is the powerhouse of the cell. ';
    const source = unit.repeat(Math.ceil((95 * 1024) / unit.length)).slice(0, 95 * 1024);
    const result = generate({ sourceMarkdown: source, difficulty: 85 });

    expect(result.blanks).toEqual([]);
    const warning = result.warnings.find((entry) => entry.code === 'NO_USABLE_BLANKS');
    expect(warning).toBeDefined();
    expect(warning?.message).toMatch(/visible|usable blank/i);
  }, 15_000);

  it('treats throwing option and override getters as malformed input', () => {
    const throwing = new Proxy({}, {
      get() {
        throw new Error('untrusted getter');
      },
    });
    const source = 'Entropy increases steadily in an isolated thermodynamic system.';

    for (const input of [
      { sourceMarkdown: source, difficulty: 80, options: throwing },
      { sourceMarkdown: source, difficulty: 80, overrides: throwing },
    ]) {
      const result = generate(input);
      expect(result.exerciseId).toMatch(/^ex_[0-9a-f]{20}$/);
      expect(result.blanks.length).toBeGreaterThan(0);
    }
  });

  it('expands a manual range that splits a surrogate pair', () => {
    const source = 'The atom is 😀 and energy flows through the thermodynamic system.';
    const emoji = source.indexOf('😀');
    const result = generate({
      sourceMarkdown: source,
      difficulty: 50,
      overrides: { include: [{ range: { start: emoji + 1, end: emoji + 2 } }] },
    });

    expect(result.blanks).toHaveLength(1);
    const [blank] = result.blanks;
    expect(blank).toBeDefined();
    expect(source.slice(blank!.range.start, blank!.range.end)).toBe('😀');
    expect(result.clozeMarkdown).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
    );
  });

  it('survives malformed Markdown without corrupting the source', () => {
    const inputs = [
      '# ![unclosed\n\n**for example** `code $x',
      'Use `broken code here today',
      'Entropy rises when $value = rate is broken',
      '```ts\nconst x = 1;',
      '*'.repeat(2000) + ' entropy ' + '*'.repeat(2000),
      'Entropy\u0000increases\u0000with\u0000heat',
      'Emoji 😀 photosynthesis chloroplast energy.',
      'Left-to-right \u202E override and lone surrogate \uD800 still parse.',
      '| broken | table\n|---\n| cell',
      '⟦BL000001⟧ literal token before photosynthesis.',
    ];

    for (const source of inputs) {
      const result = generate({ sourceMarkdown: source, difficulty: 80 });
      expect(result.clozeMarkdown.length).toBeGreaterThan(0);
      expect(result.blanks.length).toBeLessThanOrEqual(4000);
      for (const blank of result.blanks) {
        expect(blank.range.start).toBeGreaterThanOrEqual(0);
        expect(blank.range.end).toBeLessThanOrEqual(source.length);
        expect(blank.range.end).toBeGreaterThan(blank.range.start);
      }
    }
  });

  it('clamps invalid difficulty and targets deterministically', () => {
    const source = 'Entropy measures disorder in a thermodynamic system.';
    for (const difficulty of [Number.NaN, Number.POSITIVE_INFINITY, -50, 250]) {
      const left = generate({ sourceMarkdown: source, difficulty });
      const right = generate({ sourceMarkdown: source, difficulty });
      expect(left).toEqual(right);
      expect(left.difficulty.slider).toBeGreaterThanOrEqual(0);
      expect(left.difficulty.slider).toBeLessThanOrEqual(100);
    }

    const hugeTarget = generate({
      sourceMarkdown: source,
      difficulty: 80,
      options: { targetBlankCount: 1_000_000 },
    });
    expect(hugeTarget.blanks.length).toBeLessThanOrEqual(4000);
    expect(hugeTarget.warnings.some((warning) => warning.code === 'TARGET_CLAMPED')).toBe(true);

    const negativeTarget = generate({
      sourceMarkdown: source,
      difficulty: 80,
      options: { targetBlankCount: -5 },
    });
    expect(negativeTarget.blanks).toEqual([]);
  });

  it('ignores malformed manual override shapes instead of crashing', () => {
    const source = 'Entropy increases with heat in an isolated system today.';
    const cyclicRange: Record<string, unknown> = {};
    cyclicRange.range = cyclicRange;
    const overrides: unknown[] = [
      { exclude: [{ range: null }] },
      { exclude: ['x'] },
      { include: [{ text: 5 }] },
      { exclude: 'nope' },
      { include: [null] },
      { include: [{ candidateId: 42 }] },
      { include: [cyclicRange] },
    ];

    for (const override of overrides) {
      const result = generate({ sourceMarkdown: source, difficulty: 70, overrides: override });
      expect(Array.isArray(result.blanks)).toBe(true);
      expect(result.exerciseId).toMatch(/^ex_[0-9a-f]{20}$/);
    }
  });

  it('refuses a normalized-but-unresolvable selector with a documented code', () => {
    const source = 'Entropy increases with heat in an isolated system today.';
    const overrides: unknown[] = [
      { include: [{ text: 'x', occurrence: 'a' }] },
      { include: [{ range: { start: Number.NaN, end: 4 } }] },
    ];

    for (const override of overrides) {
      let code: string | undefined;
      try {
        generate({ sourceMarkdown: source, difficulty: 70, overrides: override });
      } catch (error) {
        code = (error as { code?: string }).code;
      }
      expect(code).toBe('OVERRIDE_NOT_FOUND');
    }
  });

  it('degrades candidate extraction when the complexity budget is reached', () => {
    // parseMarkdownDocument has no size cap of its own; generateCloze and
    // analyzeCandidates guard before parsing. Calling extraction directly on a
    // larger parsed document exercises the hard candidate budget.
    // Complete four-word terms produce several valid phrase candidates per
    // sentence without relying on the truncated windows the boundary policy
    // now rejects.
    let source = '';
    while (source.length < 520 * 1024) {
      source += 'abc bcd cde def. ';
    }
    const parsed = parseMarkdownDocument(source);
    const extraction = extractCandidates(parsed, { sourceMarkdown: source, difficulty: 100 });
    expect(extraction.candidates.length).toBeLessThanOrEqual(120_000);
    expect(extraction.warnings.some((warning) => warning.code === 'INPUT_LIMIT_REACHED')).toBe(
      true,
    );
  }, 15_000);

  it('does not hang on one giant word or one giant line', { retry: 2, timeout: 15_000 }, () => {
    // A pasted blob (base64, minified code, one unpunctuated paragraph) at the
    // 100 KiB limit must generate promptly: the sentence splitter used to
    // rescan the whole fragment for every position when it did not end in a
    // period, which froze the tab for many seconds.
    const giantWord = 'a'.repeat(MAX_SOURCE_BYTES);
    const startedWord = Date.now();
    const wordResult = generate({ sourceMarkdown: giantWord, difficulty: 45 });
    expect(Date.now() - startedWord).toBeLessThan(2000);
    expect(wordResult.clozeMarkdown).toBe(giantWord);
    expect(wordResult.blanks).toEqual([]);

    const giantLine = 'word '.repeat(MAX_SOURCE_BYTES / 5);
    const lineResult = generate({ sourceMarkdown: giantLine, difficulty: 45 });
    expect(lineResult.clozeMarkdown).toBe(giantLine);
    expect(lineResult.blanks).toEqual([]);
  });

  it('handles deeply nested blockquotes and bracket-dense notes without throwing', { retry: 2 }, () => {
    const deep = '> '.repeat(2000) + 'photosynthesis chloroplast energy.';
    const deepResult = generate({ sourceMarkdown: deep, difficulty: 85 });
    expect(typeof deepResult.clozeMarkdown).toBe('string');

    const brackets = '['.repeat(5000) + ' photosynthesis ' + ']'.repeat(5000);
    const started = Date.now();
    const bracketResult = generate({ sourceMarkdown: brackets, difficulty: 85 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(bracketResult.blanks).toEqual([]);
    expect(bracketResult.clozeMarkdown).toBe(brackets);
    expect(
      bracketResult.warnings.some((warning) => warning.code === 'UNSUPPORTED_MARKDOWN_SKIPPED'),
    ).toBe(true);
  });

  it('blanks NFD words whole and grades NFC and NFD spellings equal', () => {
    const source =
      'The cafe\u0301 culture matters; photosynthesis converts sunlight in chloroplast cells daily.';
    const result = generate({ sourceMarkdown: source, difficulty: 85 });
    expect(result.clozeMarkdown).not.toContain('\u0301');
    const blank = result.blanks[0];
    expect(blank).toBeDefined();
    expect(source.slice(blank!.range.start, blank!.range.end)).toContain('\u0301');

    const gradeWith = (value: string) =>
      gradeAnswers({
        generationInput: { sourceMarkdown: source, difficulty: 85 },
        exerciseId: result.exerciseId,
        answers: result.blanks.map((b) => ({ blankId: b.blankId, value })),
      });
    expect(gradeWith('café culture').results[0]?.status).toBe('correct');
    expect(gradeWith('cafe\u0301 culture').results[0]?.status).toBe('correct');
    // An omitted accent is credited as close (the exact spelling is shown), like Learn and Test.
    expect(gradeWith('cafe culture').results[0]).toMatchObject({ status: 'correct', close: true });
    expect(gradeWith('café culture').results[0]?.close).toBeUndefined();
  });

  it('keeps generation deterministic and answer-free on adversarial input', () => {
    const source =
      '# Title ⟦BL000001⟧\n\nFor example, `code` and $x=2$ stay intact. **Entropy**  \n\n- item one\n- item two';
    const first = generate({ sourceMarkdown: source, difficulty: 70 });
    const second = generate({ sourceMarkdown: source, difficulty: 70 });
    expect(first).toEqual(second);
    for (const blank of first.blanks) {
      expect(blank).not.toHaveProperty('answer');
      expect(blank).not.toHaveProperty('acceptedAnswers');
    }
  });
});

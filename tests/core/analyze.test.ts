import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ALGORITHM_VERSION } from '../../src/core/constants.js';
import type { Candidate, ProtectedSpan } from '../../src/core/types.js';
import type { CandidateExtraction, ParsedDocument } from '../../src/core/internal.js';

const mocks = vi.hoisted(() => ({
  parse: (_source: string): ParsedDocument => {
    throw new Error('parse mock not configured');
  },
  extract: (_parsed: ParsedDocument, _input: unknown): CandidateExtraction => {
    throw new Error('extract mock not configured');
  },
}));

vi.mock('../../src/core/markdown.js', () => ({
  parseMarkdownDocument: (source: string) => mocks.parse(source),
}));

vi.mock('../../src/core/candidates.js', () => ({
  extractCandidates: (parsed: ParsedDocument, input: unknown) => mocks.extract(parsed, input),
}));

import { analyzeCandidates } from '../../src/core/analyze.js';

function makeParsed(
  source: string,
  overrides: Partial<ParsedDocument> = {}
): ParsedDocument {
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
    protectedSpans: [],
    illustrativeSpans: [],
    warnings: [],
    wordCount: source.match(/\S+/g)?.length ?? 0,
    ...overrides,
  };
}

function makeCandidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    candidateId: 'cand-1',
    surface: 'glucose',
    normalizedSurface: 'glucose',
    kind: 'word',
    range: { start: 0, end: 7 },
    blockId: 'b1',
    score: 0.9,
    reasons: ['content-word'],
    eligible: true,
    ineligibleReasons: [],
    occurrence: 0,
    ...overrides,
  };
}

describe('analyzeCandidates', () => {
  beforeEach(() => {
    mocks.parse = (source: string) => makeParsed(source);
    mocks.extract = () => ({ candidates: [makeCandidate()], warnings: [] });
  });

  it('returns candidates, protected spans, warnings, and stats from the pipeline', () => {
    const source = 'Glucose is $x^2$ here.';
    const span: ProtectedSpan = {
      kind: 'inline-math',
      raw: '$x^2$',
      range: { start: 11, end: 16 },
      blockId: 'b1',
    };
    mocks.parse = () =>
      makeParsed(source, {
        protectedSpans: [span],
        warnings: [{ code: 'UNCLOSED_MATH', message: 'Unclosed math span.', range: { start: 11, end: 12 } }],
        wordCount: 4,
      });
    mocks.extract = () => ({
      candidates: [
        makeCandidate(),
        makeCandidate({
          candidateId: 'cand-2',
          surface: 'the',
          eligible: false,
          ineligibleReasons: ['stopword'],
        }),
      ],
      warnings: [{ code: 'NO_CANDIDATES_IN_BLOCK', message: 'No candidates found in block.' }],
    });

    const result = analyzeCandidates({ sourceMarkdown: source, difficulty: 40 });

    expect(result.algorithmVersion).toBe(ALGORITHM_VERSION);
    expect(result.candidates).toHaveLength(2);
    // Extractor ids are remapped to stable content hashes at this boundary.
    for (const candidate of result.candidates) {
      expect(candidate.candidateId).toMatch(/^cand_[0-9a-f]{20}$/);
    }
    expect(result.candidates[0]?.candidateId).not.toBe('cand-1');
    expect(result.protectedSpans).toEqual([span]);
    expect(result.warnings.map((w) => w.code)).toEqual([
      'UNCLOSED_MATH',
      'NO_CANDIDATES_IN_BLOCK',
    ]);
    expect(result.stats).toEqual({
      wordCount: 4,
      candidateCount: 2,
      eligibleCandidateCount: 1,
      protectedSpanCount: 1,
    });
  });

  it('defaults difficulty to 50 when omitted and passes it to extraction', () => {
    let seenDifficulty: unknown;
    mocks.extract = (_parsed, input) => {
      seenDifficulty = (input as { difficulty?: unknown }).difficulty;
      return { candidates: [], warnings: [] };
    };

    analyzeCandidates({ sourceMarkdown: 'abc' });

    expect(seenDifficulty).toBe(50);
  });

  it('clamps out-of-range difficulty and warns', () => {
    const seen: number[] = [];
    mocks.extract = (_parsed, input) => {
      seen.push((input as { difficulty: number }).difficulty);
      return { candidates: [], warnings: [] };
    };

    const high = analyzeCandidates({ sourceMarkdown: 'abc', difficulty: 150 });
    const low = analyzeCandidates({ sourceMarkdown: 'abc', difficulty: -5 });

    expect(seen).toEqual([100, 0]);
    expect(high.warnings).toContainEqual(
      expect.objectContaining({ code: 'TARGET_CLAMPED' })
    );
    expect(low.warnings).toContainEqual(
      expect.objectContaining({ code: 'TARGET_CLAMPED' })
    );
  });

  it('fails gracefully when parsing throws', () => {
    mocks.parse = () => {
      throw new Error('boom');
    };

    const result = analyzeCandidates({ sourceMarkdown: 'one two three', difficulty: 50 });

    expect(result.candidates).toEqual([]);
    expect(result.protectedSpans).toEqual([]);
    expect(result.stats.candidateCount).toBe(0);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'UNSUPPORTED_MARKDOWN_SKIPPED' })
    );
  });

  it('fails gracefully when extraction throws but keeps protected spans', () => {
    const source = 'abc $x$ def';
    const span: ProtectedSpan = {
      kind: 'inline-math',
      raw: '$x$',
      range: { start: 4, end: 7 },
      blockId: 'b1',
    };
    mocks.parse = () => makeParsed(source, { protectedSpans: [span] });
    mocks.extract = () => {
      throw new Error('boom');
    };

    const result = analyzeCandidates({ sourceMarkdown: source, difficulty: 50 });

    expect(result.candidates).toEqual([]);
    expect(result.protectedSpans).toEqual([span]);
    expect(result.warnings).toContainEqual(
      expect.objectContaining({ code: 'UNSUPPORTED_MARKDOWN_SKIPPED' })
    );
  });
});

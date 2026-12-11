import { describe, expect, it } from 'vitest';
import { extractCandidates } from '../../src/core/candidates.js';
import { buildFactSeeds } from '../../src/core/fact-seeds.js';
import { extractFactTermRanges } from '../../src/core/facts.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';

function seedsAt(sourceMarkdown: string, difficulty: number, phraseMaxWords = 4) {
  const parsed = parseMarkdownDocument(sourceMarkdown);
  const extraction = extractCandidates(parsed, { sourceMarkdown, difficulty });
  return buildFactSeeds(parsed, phraseMaxWords, extraction.candidates, extractFactTermRanges(parsed)).map((seed) => seed.surface);
}

describe('fact-card seeds', () => {
  it('reuses a structurally proven phrase even when the difficulty only gates its length', () => {
    expect(seedsAt('Binary search finds a target in an ordered sequence.', 15)).toEqual(['Binary search']);
  });

  it('accepts a proven complete subject before a copula/passive continuation', () => {
    expect(seedsAt('The preterite tense is used for completed actions.', 15)).toEqual(['preterite tense']);
  });

  it('still refuses an ambiguous plural sentence-initial subject', () => {
    expect(seedsAt('Sodium ions flow inward through channels.', 15)).toEqual([]);
    expect(seedsAt('Gap junctions connect cells.', 15)).toEqual([]);
  });
});

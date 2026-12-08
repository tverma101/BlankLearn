import { describe, expect, it } from 'vitest';
import { detectIllustrativeContent } from '../../src/core/illustrative.js';
import { parseMarkdownDocument } from '../../src/core/markdown.js';
import {
  buildRangeIndex,
  IntervalSet,
  mergeRanges,
  validSourceRange,
} from '../../src/core/ranges.js';

describe('range index', () => {
  it('answers overlap, containment and coverage', () => {
    const index = buildRangeIndex([
      { start: 0, end: 5 },
      { start: 5, end: 10 },
      { start: 20, end: 25 },
    ]);

    expect(index.overlaps(4, 6)).toBe(true);
    expect(index.overlaps(10, 20)).toBe(false);
    expect(index.contains(0, 5)).toBe(true);
    expect(index.contains(1, 6)).toBe(false);
    expect(index.covers(0, 10)).toBe(true);
    expect(index.covers(0, 11)).toBe(false);
    expect(index.overlapsOther(0, 5, 0, 5)).toBe(false);
  });

  it('merges touching ranges and ignores malformed intervals', () => {
    expect(
      mergeRanges([
        { start: 10, end: 12 },
        { start: 0, end: 4 },
        { start: 3, end: 8 },
        { start: 8, end: 10 },
      ]),
    ).toEqual([{ start: 0, end: 12 }]);
    expect(mergeRanges([{ start: 4, end: 4 }, { start: Number.NaN, end: 2 }])).toEqual([]);
  });

  it('moves a manual range outward to complete a surrogate pair', () => {
    const source = 'The atom is 😀 and energy flows.';
    const emoji = source.indexOf('😀');
    expect(validSourceRange({ start: emoji + 1, end: emoji + 2 }, source)).toEqual({
      start: emoji,
      end: emoji + 2,
    });
    expect(validSourceRange({ start: -1, end: 2 }, source)).toBeNull();
  });

  it('keeps IntervalSet inserts non-overlapping', () => {
    const set = new IntervalSet();
    set.add(0, 5);
    set.add(3, 8);
    set.add(5, 9);
    expect(set.overlaps(2, 3)).toBe(true);
    expect(set.overlaps(9, 10)).toBe(false);
  });
});

describe('illustrative content detection', () => {
  function spansFor(source: string) {
    const parsed = parseMarkdownDocument(source);
    return detectIllustrativeContent({
      sourceMarkdown: source,
      blocks: parsed.blocks,
      textNodes: parsed.textNodes,
    });
  }

  it('protects a worked-example section until the next heading', () => {
    const source =
      '# Cell transport\n\n## Worked example\n\nThe sodium pump exports three ions.\n\n## Transport\n\nThe pump maintains the gradient.';
    const spans = spansFor(source);
    const section = spans.find((span) => span.kind === 'example-section');

    expect(section).toBeDefined();
    expect(source.slice(section!.range.start, section!.range.end)).toContain('exports three ions');
    expect(source.slice(section!.range.start, section!.range.end)).not.toContain('maintains the gradient');
  });

  it('protects an example sentence without swallowing ordinary prose', () => {
    const source =
      '# Transport\n\nThe pump is central to the cell. For example, it exports sodium. The pump maintains the gradient.';
    const spans = spansFor(source);
    const sentence = spans.find((span) => span.kind === 'example-sentence');

    expect(sentence).toBeDefined();
    expect(source.slice(sentence!.range.start, sentence!.range.end).trim()).toBe(
      'For example, it exports sodium.',
    );
  });

  it('protects example table columns and structural Step labels', () => {
    // A Step/No./Index column is a row label, not subject matter, so it is
    // protected alongside the Example column. Other columns stay blankable.
    const source =
      '| Step | Example |\n| --- | --- |\n| 1 | ice melts |\n| 2 | water boils |\n\n' +
      '| Process | Example |\n| --- | --- |\n| Osmosis | water crosses a membrane. |';
    const spans = spansFor(source);
    const protectedText = spans
      .map((span) => source.slice(span.range.start, span.range.end))
      .join('\n');

    expect(protectedText).toContain('ice melts');
    expect(protectedText).toContain('water boils');
    expect(protectedText).toContain('| Step |');
    expect(protectedText).toContain('| 1 |');
    expect(protectedText).not.toContain('| Osmosis |');
  });
});

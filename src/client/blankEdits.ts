/**
 * UX-1: learner edits to which words are blanked, kept as manual overrides on
 * the generation input. Ranges are offsets into the notes, so overrides only
 * apply while the notes text is unchanged. Pure functions.
 */

import { literalSpans } from '../core/card-text';
import type { BlankMetadata, ManualOverrides, SourceRange } from '../core/types';

type Selector = NonNullable<ManualOverrides['exclude']>[number];

const rangeOf = (selector: Selector): SourceRange | null => ('range' in selector ? selector.range : null);
const overlaps = (a: SourceRange, b: SourceRange) => a.start < b.end && b.start < a.end;
const clean = (o: ManualOverrides): ManualOverrides | undefined => {
  const out: ManualOverrides = {};
  if (o.include?.length) out.include = o.include;
  if (o.exclude?.length) out.exclude = o.exclude;
  return out.include || out.exclude ? out : undefined;
};

export function hasOverrides(o: ManualOverrides | undefined): boolean {
  return Boolean(o?.include?.length || o?.exclude?.length);
}

/** Stop blanking this range. An earlier "blank this" over it is dropped too. */
export function removeBlank(o: ManualOverrides | undefined, range: SourceRange): ManualOverrides | undefined {
  const include = (o?.include ?? []).filter((s) => {
    const r = rangeOf(s);
    return !r || !overlaps(r, range);
  });
  return clean({ include, exclude: [...(o?.exclude ?? []), { range: { start: range.start, end: range.end } }] });
}

/** Always blank this range. Any exclude over it is dropped, since excludes win. */
export function addBlank(o: ManualOverrides | undefined, range: SourceRange): ManualOverrides | undefined {
  const exclude = (o?.exclude ?? []).filter((s) => {
    const r = rangeOf(s);
    return !r || !overlaps(r, range);
  });
  return clean({ include: [...(o?.include ?? []), { range: { start: range.start, end: range.end } }], exclude });
}

/** Link destinations and autolinks: blanking inside one would break the link. */
function linkSpans(source: string): SourceRange[] {
  const spans: SourceRange[] = [];
  for (const match of source.matchAll(/\]\(([^)\n]*)\)|<[a-z][a-z0-9+.-]*:[^>\s]*>/gi)) {
    spans.push({ start: match.index, end: match.index + match[0].length });
  }
  return spans;
}

/**
 * Where a word or phrase sits in the notes. Skips occurrences that are already
 * blanked so "blank it" twice reaches the next one, and places the engine
 * never blanks (code, math, link destinations) so "blank it" cannot silently
 * do nothing. Matches whole words only.
 */
export function findInSource(source: string, text: string, taken: readonly SourceRange[] = []): SourceRange | null {
  const needle = text.replace(/\s+/g, ' ').trim();
  if (!needle) return null;
  const protectedSpans: SourceRange[] = [
    ...literalSpans(source).map(([start, end]) => ({ start, end })),
    ...linkSpans(source)
  ];
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'gu');
  for (const match of source.matchAll(re)) {
    const range = { start: match.index, end: match.index + match[0].length };
    if (taken.some((t) => overlaps(t, range))) continue;
    if (protectedSpans.some((t) => overlaps(t, range))) continue;
    return range;
  }
  return null;
}

/** Keep typed answers for blanks that survive a regenerate, matched by source range. */
export function carryAnswers(
  before: readonly BlankMetadata[],
  answers: Readonly<Record<string, string>>,
  after: readonly BlankMetadata[]
): Record<string, string> {
  const byRange = new Map(before.map((b) => [`${b.range.start}:${b.range.end}`, answers[b.blankId] ?? ''] as const));
  return Object.fromEntries(after.map((b) => [b.blankId, byRange.get(`${b.range.start}:${b.range.end}`) ?? '']));
}

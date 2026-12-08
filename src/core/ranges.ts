import type { SourceRange } from './types.js';

/**
 * Immutable interval index used by candidate extraction and selection.
 *
 * The engine asks three kinds of questions constantly:
 * - does a candidate overlap any protected / illustrative span?
 * - does a candidate lie wholly inside one prose text node?
 * - is a block completely covered by illustrative content?
 *
 * Answering those by scanning every span once per candidate is quadratic on
 * adversarial input (thousands of inline-code spans times thousands of
 * candidates). The index answers overlap and containment in O(log n), which
 * keeps 100 KiB documents interactive.
 */

function normalizeRange(raw: unknown): SourceRange | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const range = raw as Partial<SourceRange>;
  if (typeof range.start !== 'number' || typeof range.end !== 'number') return null;
  if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) return null;
  if (range.start < 0 || range.end <= range.start) return null;
  return { start: range.start, end: range.end };
}

/** Merge intervals that are already normalized and sorted by start, then end. */
function mergeSortedRanges(ranges: readonly SourceRange[]): SourceRange[] {
  const merged: SourceRange[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) {
      if (range.end > last.end) last.end = range.end;
      continue;
    }
    merged.push({ start: range.start, end: range.end });
  }
  return merged;
}

/** Sort by start, then end, and merge overlapping or touching intervals. */
export function mergeRanges(ranges: readonly SourceRange[]): SourceRange[] {
  const valid = ranges
    .map(normalizeRange)
    .filter((range): range is SourceRange => range !== null)
    .sort((a, b) => a.start - b.start || a.end - b.end);
  return mergeSortedRanges(valid);
}

export type RangeIndex = {
  /** Any indexed interval overlaps `[start, end)`. */
  overlaps(start: number, end: number): boolean;
  /** Any indexed interval other than exactly `[exceptStart, exceptEnd)` overlaps. */
  overlapsOther(start: number, end: number, exceptStart: number, exceptEnd: number): boolean;
  /** Some indexed interval wholly contains `[start, end)`. */
  contains(start: number, end: number): boolean;
  /** The merged union of the indexed intervals covers `[start, end)`. */
  covers(start: number, end: number): boolean;
};

class SortedRangeIndex implements RangeIndex {
  private readonly ranges: SourceRange[];
  private readonly prefixMaxEnd: number[];
  private readonly merged: SourceRange[];

  constructor(ranges: readonly SourceRange[]) {
    this.ranges = ranges
      .map(normalizeRange)
      .filter((range): range is SourceRange => range !== null)
      .sort((a, b) => a.start - b.start || a.end - b.end);
    this.prefixMaxEnd = new Array<number>(this.ranges.length);
    let maxEnd = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < this.ranges.length; i += 1) {
      const end = (this.ranges[i] as SourceRange).end;
      if (end > maxEnd) maxEnd = end;
      this.prefixMaxEnd[i] = maxEnd;
    }
    // The constructor already normalized and sorted; avoid a second full sort
    // on every visible-answer pass, which is the hot path on long documents.
    this.merged = mergeSortedRanges(this.ranges);
  }

  /** Index of the last range whose start is < `end`, or -1. */
  private lastStartBefore(end: number): number {
    let lo = 0;
    let hi = this.ranges.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.ranges[mid] as SourceRange).start < end) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }

  overlaps(start: number, end: number): boolean {
    if (!(end > start)) return false;
    const last = this.lastStartBefore(end);
    if (last < 0) return false;
    return (this.prefixMaxEnd[last] as number) > start;
  }

  overlapsOther(start: number, end: number, exceptStart: number, exceptEnd: number): boolean {
    if (!(end > start)) return false;
    let i = this.lastStartBefore(end);
    while (i >= 0 && (this.prefixMaxEnd[i] as number) > start) {
      const range = this.ranges[i] as SourceRange;
      if (
        range.start < end &&
        start < range.end &&
        !(range.start === exceptStart && range.end === exceptEnd)
      ) {
        return true;
      }
      i -= 1;
    }
    return false;
  }

  contains(start: number, end: number): boolean {
    if (!(end > start)) return false;
    const last = this.lastStartBefore(start + 1);
    if (last < 0) return false;
    // A container must start at or before `start` and end at or after `end`.
    // prefixMaxEnd[last] is the furthest end among all ranges starting <= start.
    return (this.prefixMaxEnd[last] as number) >= end;
  }

  covers(start: number, end: number): boolean {
    if (!(end > start)) return true;
    if (this.merged.length === 0) return false;
    // Last merged interval that starts at or before `start`.
    let lo = 0;
    let hi = this.merged.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.merged[mid] as SourceRange).start <= start) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    if (found < 0) return false;
    return (this.merged[found] as SourceRange).end >= end;
  }
}

export function buildRangeIndex(ranges: readonly SourceRange[] | undefined | null): RangeIndex {
  return new SortedRangeIndex(Array.isArray(ranges) ? ranges : []);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/**
 * Move a range boundary outward when it falls between the two UTF-16 code
 * units of one Unicode code point. A manual include that starts inside an
 * emoji must blank the whole emoji, never a lone surrogate half.
 */
function alignStartToCodePoint(source: string, index: number): number {
  if (
    index > 0 &&
    index < source.length &&
    isHighSurrogate(source.charCodeAt(index - 1)) &&
    isLowSurrogate(source.charCodeAt(index))
  ) {
    return index - 1;
  }
  return index;
}

function alignEndToCodePoint(source: string, index: number): number {
  if (
    index > 0 &&
    index < source.length &&
    isHighSurrogate(source.charCodeAt(index - 1)) &&
    isLowSurrogate(source.charCodeAt(index))
  ) {
    return index + 1;
  }
  return index;
}

/**
 * Validate and integer-normalize a caller-supplied range against the source.
 *
 * Boundaries are moved outward to complete a split surrogate pair. This is
 * deliberately permissive: malformed manual ranges degrade to the smallest
 * surrounding code-point-safe range rather than producing invalid text.
 */
export function validSourceRange(raw: unknown, source: string): SourceRange | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { start, end } = raw as { start?: unknown; end?: unknown };
  if (typeof start !== 'number' || typeof end !== 'number') return null;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const s = alignStartToCodePoint(source, Math.floor(start));
  const e = alignEndToCodePoint(source, Math.floor(end));
  if (s < 0 || e > source.length || s >= e) return null;
  return { start: s, end: e };
}

export function rangeKeyOf(range: SourceRange): string {
  return `${range.start}:${range.end}`;
}

export function rangesOverlap(a: SourceRange, b: SourceRange): boolean {
  return a.start < b.end && b.start < a.end;
}

/** Mutable sorted interval set for incremental non-overlap checks. */
export class IntervalSet {
  private readonly ranges: SourceRange[] = [];

  overlaps(start: number, end: number): boolean {
    if (!(end > start)) return false;
    // Find the first interval whose end is > start, then check its start.
    let lo = 0;
    let hi = this.ranges.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.ranges[mid] as SourceRange).end <= start) lo = mid + 1;
      else hi = mid;
    }
    const candidate = this.ranges[lo];
    return candidate !== undefined && candidate.start < end;
  }

  /** Insert a non-overlapping interval; overlapping inserts are ignored. */
  add(start: number, end: number): void {
    if (!(end > start) || this.overlaps(start, end)) return;
    let lo = 0;
    let hi = this.ranges.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((this.ranges[mid] as SourceRange).start < start) lo = mid + 1;
      else hi = mid;
    }
    this.ranges.splice(lo, 0, { start, end });
  }
}

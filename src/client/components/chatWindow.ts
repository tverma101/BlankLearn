/**
 * Window math for the chat timeline: which rows to mount for a scroll
 * position, given measured heights (estimates for rows not yet mounted).
 * Rows outside the window are replaced by spacer heights, so the scrollbar
 * keeps the full transcript's shape while only nearby rows exist in the DOM.
 */

export type ChatWindow = { start: number; end: number; topSpacer: number; bottomSpacer: number };

/** Prefix sums: offsets[i] is where row i starts. offsets[count] is the total height. */
export function prefixSums(heights: readonly number[]): number[] {
  const offsets = new Array<number>(heights.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < heights.length; i += 1) offsets[i + 1] = offsets[i]! + heights[i]!;
  return offsets;
}

/** Rows intersecting [scrollTop − overscan, scrollTop + viewportHeight + overscan]. */
export function windowFor(
  offsets: readonly number[],
  count: number,
  scrollTop: number,
  viewportHeight: number,
  overscan: number
): ChatWindow {
  const total = offsets[count] ?? 0;
  const lo = Math.max(0, scrollTop - overscan);
  const hi = Math.min(total, scrollTop + viewportHeight + overscan);
  let start = 0;
  while (start < count && (offsets[start + 1] ?? 0) <= lo) start += 1;
  let end = start;
  while (end < count && (offsets[end] ?? 0) < hi) end += 1;
  if (end === start && count > 0) end = Math.min(count, start + 1);
  return {
    start,
    end,
    topSpacer: offsets[start] ?? 0,
    bottomSpacer: total - (offsets[end] ?? total)
  };
}

/** First row whose bottom edge is below `scrollTop` — the row anchoring uses when heights above it change. */
export function firstVisibleIndex(offsets: readonly number[], count: number, scrollTop: number): number {
  let i = 0;
  while (i < count && (offsets[i + 1] ?? 0) <= scrollTop) i += 1;
  return Math.min(i, Math.max(0, count - 1));
}

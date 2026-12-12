import { describe, expect, it } from 'vitest';
import { firstVisibleIndex, prefixSums, windowFor } from '../../src/client/components/chatWindow';

const heights = [100, 200, 50, 300, 100, 100, 100, 100];
const offsets = prefixSums(heights);

describe('chat timeline window math', () => {
  it('prefix sums give row starts and the total', () => {
    expect(offsets).toEqual([0, 100, 300, 350, 650, 750, 850, 950, 1050]);
  });

  it('windows around the viewport with overscan, spacers filling the rest', () => {
    const win = windowFor(offsets, heights.length, 300, 200, 100);
    // Visible band 200..600 plus rows touching it: rows 1..3.
    expect(win.start).toBe(1);
    expect(win.end).toBe(4);
    expect(win.topSpacer).toBe(100);
    expect(win.bottomSpacer).toBe(1050 - 650);
    expect(win.topSpacer + heights.slice(win.start, win.end).reduce((a, b) => a + b, 0) + win.bottomSpacer).toBe(1050);
  });

  it('clamps at both ends and still mounts a row for an empty band', () => {
    expect(windowFor(offsets, heights.length, 0, 200, 0)).toMatchObject({ start: 0, end: 2 });
    const tail = windowFor(offsets, heights.length, 1050, 200, 0);
    expect(tail.end).toBe(heights.length);
    expect(windowFor(offsets, 0, 0, 200, 0)).toEqual({ start: 0, end: 0, topSpacer: 0, bottomSpacer: 0 });
  });

  it('finds the first row below a scroll position', () => {
    expect(firstVisibleIndex(offsets, heights.length, 0)).toBe(0);
    expect(firstVisibleIndex(offsets, heights.length, 100)).toBe(1);
    expect(firstVisibleIndex(offsets, heights.length, 349)).toBe(2);
    expect(firstVisibleIndex(offsets, heights.length, 99999)).toBe(heights.length - 1);
  });
});

import { describe, expect, it } from 'vitest';
import { finalizeWarnings, pushSanitizedWarnings } from '../../src/core/warnings.js';
import type { ClozeWarning } from '../../src/core/types.js';

describe('warning boundary', () => {
  it('copies only shape-valid warnings and ignores malformed entries', () => {
    const target: ClozeWarning[] = [];

    pushSanitizedWarnings(target, [
      { code: 'UNCLOSED_MATH', message: 'valid', range: { start: 1, end: 2 } },
      { code: 'UNCLOSED_MATH', message: 'range ignored', range: { start: '1', end: 2 } },
      { code: 7, message: 'bad code' },
      { code: 'UNCLOSED_MATH' },
      null,
      'not a warning',
    ]);

    expect(target).toEqual([
      { code: 'UNCLOSED_MATH', message: 'valid', range: { start: 1, end: 2 } },
      { code: 'UNCLOSED_MATH', message: 'range ignored' },
    ]);
  });

  it('deduplicates identical warnings while preserving distinct ranges', () => {
    const warnings: ClozeWarning[] = [
      { code: 'TARGET_CLAMPED', message: 'same' },
      { code: 'TARGET_CLAMPED', message: 'same' },
      { code: 'TARGET_CLAMPED', message: 'same', range: { start: 1, end: 2 } },
      { code: 'TARGET_CLAMPED', message: 'same', range: { start: 1, end: 2 } },
      { code: 'TARGET_CLAMPED', message: 'same', range: { start: 3, end: 4 } },
    ];

    expect(finalizeWarnings(warnings)).toHaveLength(3);
  });

  it('caps unique warnings at 500', () => {
    const warnings: ClozeWarning[] = Array.from({ length: 600 }, (_value, index) => ({
      code: 'TARGET_CLAMPED',
      message: `warning ${index}`,
    }));

    const finalized = finalizeWarnings(warnings);

    expect(finalized).toHaveLength(500);
    expect(finalized[499]?.message).toBe('warning 499');
  });
});

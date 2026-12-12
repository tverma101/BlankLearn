import { describe, expect, it } from 'vitest';
import { capTextGrowth } from '../../src/client/capText';

describe('capTextGrowth', () => {
  it('cuts an incoming value that grows past the cap', () => {
    expect(capTextGrowth('x'.repeat(150), 'short', 100)).toBe('x'.repeat(100));
  });

  it('leaves ordinary edits and shrinking past the cap alone', () => {
    expect(capTextGrowth('hello', 'hi', 100)).toBe('hello');
    expect(capTextGrowth('x'.repeat(120), 'y'.repeat(150), 100)).toBe('x'.repeat(120));
  });

  it('never grows an already-over-limit value further by slicing it down on a small edit', () => {
    const current = 'y'.repeat(150);
    expect(capTextGrowth(`${current}z`, current, 100)).toBe(`${current}z`);
  });
});

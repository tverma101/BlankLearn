import { describe, expect, it } from 'vitest';
import { capTextByteGrowth, capTextGrowth } from '../../src/client/capText';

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

describe('capTextByteGrowth', () => {
  it('cuts an incoming paste at the byte cap, not the character count', () => {
    const capped = capTextByteGrowth('é'.repeat(60_000), '', 100 * 1024);
    expect(capped).toBe('é'.repeat(51_200));
    expect(new TextEncoder().encode(capped)).toHaveLength(100 * 1024);
  });

  it('never leaves a replacement character at a multi-byte boundary', () => {
    const capped = capTextByteGrowth(`${'x'.repeat(99)}${'é'.repeat(20)}`, '', 100);
    expect(capped).toBe('x'.repeat(99));
    expect(capped).not.toContain('\ufffd');
  });

  it('leaves ordinary edits and already-over-limit saved text editable', () => {
    expect(capTextByteGrowth('hello', 'hi', 100)).toBe('hello');
    expect(capTextByteGrowth('é'.repeat(60), 'é'.repeat(80), 100)).toBe('é'.repeat(60));
  });
});

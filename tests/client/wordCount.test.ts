import { describe, expect, it } from 'vitest';
import { wordCount } from '../../src/client/appShared';

describe('wordCount', () => {
  it('counts the same whitespace-delimited runs as trim and split, without changing whitespace semantics', () => {
    const mixed = '\uFEFFone\u00A0two\u2028three\tfour\r\nfive\u200Bsix\u3000';
    const nearCap = mixed.repeat(Math.floor(200_000 / mixed.length));
    for (const text of [
      '',
      '   ',
      '\u00A0\t\r\n\uFEFF',
      'one',
      'one two three',
      '  leading and trailing  ',
      'punctuation, stays; with: runs!',
      mixed,
      nearCap
    ]) {
      const trimmed = text.trim();
      expect(wordCount(text)).toBe(trimmed ? trimmed.split(/\s+/).filter(Boolean).length : 0);
    }
  });
});

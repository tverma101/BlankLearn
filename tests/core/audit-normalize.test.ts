import { describe, expect, it } from 'vitest';
import { answersMatch, normalizeAnswer } from '../../src/core/normalize.js';

describe('escaped punctuation in the source answer', () => {
  it('grades a typed pipe against an escaped table pipe', () => {
    expect(answersMatch('ATP \\| energy carrier', 'ATP | energy carrier')).toBe(true);
    expect(normalizeAnswer('ATP \\| energy carrier')).toBe(normalizeAnswer('ATP | energy carrier'));
  });

  it('grades a typed backtick against an escaped backtick', () => {
    expect(answersMatch('the \\`formula\\` result', 'the `formula` result')).toBe(true);
  });
});

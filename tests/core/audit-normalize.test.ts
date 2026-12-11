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

describe('typographic punctuation typed straight', () => {
  it('grades an ASCII apostrophe against a curly one from pasted notes', () => {
    expect(answersMatch('Newton’s laws', "Newton's laws")).toBe(true);
    expect(answersMatch('Don’t', "Don't")).toBe(true);
  });

  it('keeps different words distinct across the apostrophe fold', () => {
    expect(answersMatch('Newton’s laws', 'Newtons laws')).toBe(false);
  });

  it('grades straight quotes against curly quotes inside an answer', () => {
    expect(answersMatch('say “hi” now', 'say "hi" now')).toBe(true);
  });
});

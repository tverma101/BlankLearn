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

  it('grades a hyphen against an en dash in a range', () => {
    expect(answersMatch('20–30°C', '20-30°C')).toBe(true);
    expect(answersMatch('well—known', 'well-known')).toBe(true);
  });

  it('keeps different ranges distinct across the dash fold', () => {
    expect(answersMatch('32–34 ATP', '32–35 ATP')).toBe(false);
  });
});

describe('non-Latin digits', () => {
  it('grades Western digits against Arabic-Indic digits in the source', () => {
    expect(answersMatch('٥', '5')).toBe(true);
    expect(answersMatch('١٠٠', '100')).toBe(true);
    expect(answersMatch('The dose is ٥ mg', 'The dose is 5 mg')).toBe(true);
  });

  it('keeps different digit values distinct', () => {
    expect(answersMatch('٥', '6')).toBe(false);
  });
});

describe('percent spelled out', () => {
  it('grades the word percent against the symbol', () => {
    expect(answersMatch('50%', '50 percent')).toBe(true);
    expect(answersMatch('50 percent', '50%')).toBe(true);
  });

  it('keeps different percents and "percentage" distinct', () => {
    expect(answersMatch('50%', '51 percent')).toBe(false);
    expect(answersMatch('5 percent', '5 percentage')).toBe(false);
  });
});

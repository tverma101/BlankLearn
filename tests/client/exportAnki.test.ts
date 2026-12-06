import { describe, expect, it } from 'vitest';
import {
  buildAnkiClozeText,
  buildAnkiTsv,
  sanitizeClozeAnswer
} from '../../src/client/exportAnki';
import { makeBlank } from './fixtures';

const markdown = 'The ⟦BL000001⟧ makes ⟦BL000002⟧.';
const blanks = [makeBlank('BL000001'), makeBlank('BL000002')];

describe('Anki export', () => {
  it('exports numbered cloze placeholders before grading (no answers exist yet)', () => {
    expect(buildAnkiClozeText(markdown, blanks)).toBe('The {{c1::____}} makes {{c2::____}}.');
  });

  it('fills expected answers into each cloze after grading', () => {
    const text = buildAnkiClozeText(markdown, blanks, {
      BL000001: 'mitochondria',
      BL000002: 'glucose'
    });
    expect(text).toBe('The {{c1::mitochondria}} makes {{c2::glucose}}.');
  });

  it('resolves non-canonical server blankIds through the lookup', () => {
    const aliased = [makeBlank('blank-1'), makeBlank('b2')];
    const text = buildAnkiClozeText(markdown, aliased, { 'blank-1': 'mitochondria', b2: 'glucose' });
    expect(text).toBe('The {{c1::mitochondria}} makes {{c2::glucose}}.');
  });

  it('sanitizes braces and collapses whitespace in answers', () => {
    expect(sanitizeClozeAnswer('  a {b}   c\n')).toBe('a b c');
    expect(buildAnkiClozeText(markdown, blanks, { BL000001: '{bad}' })).toContain('{{c1::bad}}');
  });

  it('builds a tab-separated import line with the answer back and tag', () => {
    const tsv = buildAnkiTsv(markdown, blanks, { BL000001: 'mitochondria', BL000002: 'glucose' });
    const [front, back, tags] = tsv.split('\t');
    expect(front).toContain('{{c1::mitochondria}}');
    expect(back).toBe('mitochondria · glucose');
    expect(tags).toBe('BlankLearn');
  });

  it('leaves the answer back empty before grading', () => {
    const tsv = buildAnkiTsv(markdown, blanks);
    expect(tsv.split('\t')[1]).toBe('');
  });
});

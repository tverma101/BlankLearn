// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  buildAnkiClozeText,
  buildAnkiTsv,
  downloadBytesFile,
  downloadTextFile,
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

  it('collapses whitespace and escapes only Anki delimiter hazards in answers', () => {
    expect(sanitizeClozeAnswer('  a {b}   c\n')).toBe('a {b} c');
    expect(sanitizeClozeAnswer('std::vector')).toBe('std:&#58;vector');
    expect(sanitizeClozeAnswer('a}}b')).toBe('a&#125;}b');
    expect(sanitizeClozeAnswer('\\text{H}_2\\text{O}')).toBe('\\text{H}_2\\text{O&#125;');
    expect(buildAnkiClozeText(markdown, blanks, { BL000001: '{bad}' })).toContain('{{c1::{bad&#125;}}');
  });

  it('preserves ordinary math braces such as exponents', () => {
    expect(sanitizeClozeAnswer('$x^{10}$')).toBe('$x^{10}$');
    expect(buildAnkiClozeText(markdown, blanks, { BL000001: '$x^{10}$' })).toContain('{{c1::$x^{10}$}}');
  });

  it('leaves unmatched literal placeholder-shaped text unchanged and out of cloze numbering', () => {
    const text = buildAnkiClozeText('literal ⟦BL000001⟧ real ⟦BL000002⟧', [makeBlank('BL000002')], {
      BL000002: 'glucose'
    });
    expect(text).toBe('literal ⟦BL000001⟧ real {{c1::glucose}}');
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

  it('defers revoking the download URL so the click can start the download first', () => {
    vi.useFakeTimers();
    const revoked = vi.fn();
    vi.stubGlobal('URL', { ...URL, createObjectURL: vi.fn(() => 'blob:file'), revokeObjectURL: revoked });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    try {
      expect(downloadTextFile('a.txt', 'hello')).toBe(true);
      expect(downloadBytesFile('a.bin', new Uint8Array([1, 2]))).toBe(true);
      expect(click).toHaveBeenCalledTimes(2);
      expect(revoked).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1001);
      expect(revoked).toHaveBeenCalledTimes(2);
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

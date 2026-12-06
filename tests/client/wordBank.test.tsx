// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import WordBank from '../../src/client/components/WordBank';
import { makeBlank } from './fixtures';

const blanks = [
  makeBlank('BL000001', { displayLength: 12, hint: { length: 12, firstLetter: 'm' } }),
  makeBlank('BL000002', { displayLength: 7, hint: { length: 7, firstLetter: 'g' } })
];

function renderWordBank(hintLevel: 'none' | 'length' | 'first-and-length') {
  return render(
    <WordBank
      blanks={blanks}
      gradeByBlankId={new Map()}
      hintLevel={hintLevel}
      revealedHints={new Set()}
      onToggleHint={vi.fn()}
      onFocusBlank={vi.fn()}
    />
  );
}

describe('WordBank hint levels', () => {
  it('suppresses length text and first-letter controls when hints are none', () => {
    renderWordBank('none');
    expect(screen.queryByText(/12 characters/)).toBeNull();
    expect(screen.queryByText(/7 characters/)).toBeNull();
    expect(screen.queryByRole('button', { name: /first-letter hint/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Go to blank 1' }).textContent).not.toContain('12');
  });

  it('shows lengths and reveals first letters when the exercise allows them', () => {
    const onToggleHint = vi.fn();
    render(
      <WordBank
        blanks={blanks}
        gradeByBlankId={new Map()}
        hintLevel="first-and-length"
        revealedHints={new Set(['BL000001'])}
        onToggleHint={onToggleHint}
        onFocusBlank={vi.fn()}
      />
    );
    expect(screen.getByText(/12 characters/)).toBeTruthy();
    expect(screen.getByText(/starts with “m”/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide first-letter hint for blank 1' }));
    expect(onToggleHint).toHaveBeenCalledWith('BL000001');
  });
});

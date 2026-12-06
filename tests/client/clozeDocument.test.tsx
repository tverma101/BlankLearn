// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ClozeDocument from '../../src/client/components/ClozeDocument';
import { makeBlank } from './fixtures';

const blanks = [
  makeBlank('blank-1', { displayLength: 12, hint: { length: 12, firstLetter: 'm' } }),
  makeBlank('b2', { displayLength: 7, hint: { length: 7 } })
];

function setup(markdown: string) {
  return render(
    <ClozeDocument
      clozeMarkdown={markdown}
      blanks={blanks}
      answers={{ 'blank-1': 'mitochondria', b2: '' }}
      gradeByBlankId={new Map()}
      onAnswerChange={vi.fn()}
    />
  );
}

describe('ClozeDocument', () => {
  it('replaces placeholders in prose, emphasis and tables with inputs keyed by server blankIds', () => {
    const markdown = [
      '# Cells',
      '',
      'The **⟦BL000001⟧** makes energy, and `⟦BL000099⟧` stays literal.',
      '',
      '| Term | Role |',
      '| --- | --- |',
      '| ⟦BL000002⟧ | fuel |'
    ].join('\n');
    const { container } = setup(markdown);

    const first = screen.getByLabelText('Blank 1') as HTMLInputElement;
    const second = screen.getByLabelText('Blank 2') as HTMLInputElement;
    expect(first.value).toBe('mitochondria');
    expect(first.id).toBe('blank-blank-1');
    expect(second.id).toBe('blank-b2');
    expect(first.closest('strong')).not.toBeNull();
    expect(second.closest('td')).not.toBeNull();
    // Code spans are never token-replaced.
    expect(container.querySelector('code')?.textContent).toContain('⟦BL000099⟧');
    expect(container.querySelectorAll('input')).toHaveLength(2);
  });

  it('leaves sentinel-shaped literal user text untouched when it matches no blank', () => {
    const { container } = setup('A literal ⟦BL000099⟧ stays text before ⟦BL000001⟧.');
    expect(container.textContent).toContain('⟦BL000099⟧');
    expect(screen.queryByLabelText('Blank 99')).toBeNull();
    expect(screen.getByLabelText('Blank 1')).toBeTruthy();
    expect(container.querySelectorAll('input')).toHaveLength(1);
  });

  it('renders LaTeX math via KaTeX without turning tokens inside it into inputs', () => {
    const { container } = setup('Fuel $\\text{ATP}$ drives the ⟦BL000001⟧ pump.');
    expect(container.querySelector('.katex')).not.toBeNull();
    expect(screen.getByLabelText('Blank 1')).toBeTruthy();
    expect(container.querySelectorAll('input')).toHaveLength(1);
  });

  it('never renders raw HTML from the Markdown', () => {
    const { container } = setup('Hello <script>alert(1)</script> ⟦BL000001⟧ <img src=x onerror="alert(2)">');
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByLabelText('Blank 1')).toBeTruthy();
  });

  it('shows expected answers and locks correct blanks after grading', () => {
    render(
      <ClozeDocument
        clozeMarkdown={'The ⟦BL000001⟧ and ⟦BL000002⟧.'}
        blanks={blanks}
        answers={{ 'blank-1': 'right', b2: 'wrong' }}
        gradeByBlankId={
          new Map([
            [
              'blank-1',
              {
                blankId: 'blank-1',
                status: 'correct',
                submitted: 'right',
                normalizedSubmitted: 'right',
                expected: 'right',
                normalizedExpected: 'right',
                matchedAlias: null
              }
            ],
            [
              'b2',
              {
                blankId: 'b2',
                status: 'incorrect',
                submitted: 'wrong',
                normalizedSubmitted: 'wrong',
                expected: 'glucose',
                normalizedExpected: 'glucose',
                matchedAlias: null
              }
            ]
          ])
        }
        onAnswerChange={vi.fn()}
      />
    );
    const correct = screen.getByLabelText('Blank 1, correct') as HTMLInputElement;
    const incorrect = screen.getByLabelText('Blank 2, incorrect') as HTMLInputElement;
    expect(correct.disabled).toBe(true);
    expect(incorrect.disabled).toBe(false);
    expect(incorrect.getAttribute('aria-invalid')).toBe('true');
    expect(document.body.textContent).toContain('glucose');
  });
});

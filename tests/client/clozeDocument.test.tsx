// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ClozeDocument from '../../src/client/components/ClozeDocument';
import type { HintLevel } from '../../src/core/types';
import { makeBlank } from './fixtures';

const blanks = [
  makeBlank('blank-1', { displayLength: 12, hint: { length: 12, firstLetter: 'm' } }),
  makeBlank('b2', { displayLength: 7, hint: { length: 7 } })
];

function setup(markdown: string, hintLevel: HintLevel = 'first-and-length') {
  return render(
    <ClozeDocument
      clozeMarkdown={markdown}
      blanks={blanks}
      answers={{ 'blank-1': 'mitochondria', b2: '' }}
      gradeByBlankId={new Map()}
      hintLevel={hintLevel}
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
        hintLevel="first-and-length"
        onAnswerChange={vi.fn()}
      />
    );
    const correct = screen.getByLabelText('Blank 1, correct') as HTMLInputElement;
    const incorrect = screen.getByLabelText('Blank 2, incorrect') as HTMLInputElement;
    expect(correct.disabled).toBe(false);
    expect(correct.readOnly).toBe(true);
    expect(incorrect.disabled).toBe(false);
    expect(incorrect.readOnly).toBe(false);
    expect(incorrect.getAttribute('aria-invalid')).toBe('true');
    correct.focus();
    expect(document.activeElement).toBe(correct);
    expect(document.body.textContent).toContain('glucose');
  });

  it('shows the exact spelling beside a correct-but-close blank (accent omitted)', () => {
    render(
      <ClozeDocument
        clozeMarkdown={'At the ⟦BL000001⟧.'}
        blanks={blanks}
        answers={{ 'blank-1': 'cafe', b2: '' }}
        gradeByBlankId={
          new Map([
            [
              'blank-1',
              {
                blankId: 'blank-1',
                status: 'correct',
                close: true,
                submitted: 'cafe',
                normalizedSubmitted: 'cafe',
                expected: 'café',
                normalizedExpected: 'cafe',
                matchedAlias: null
              }
            ]
          ])
        }
        hintLevel="first-and-length"
        onAnswerChange={vi.fn()}
      />
    );
    const blank = screen.getByLabelText('Blank 1, correct') as HTMLInputElement;
    expect(blank.value).toBe('cafe');
    // The learner counted the blank right but still sees how it is really written.
    expect(document.querySelector('[data-blank-id="blank-1"] .blank-expected')?.textContent).toContain('café');
  });

  it('uses uniform input widths when hints are none', () => {
    setup('The ⟦BL000001⟧ and ⟦BL000002⟧.', 'none');
    const first = screen.getByLabelText('Blank 1') as HTMLInputElement;
    const second = screen.getByLabelText('Blank 2') as HTMLInputElement;
    expect(first.style.width).toBe('12ch');
    expect(second.style.width).toBe('12ch');
  });

  it('keeps proportional input widths when length hints are enabled', () => {
    setup('The ⟦BL000001⟧ and ⟦BL000002⟧.', 'length');
    const first = screen.getByLabelText('Blank 1') as HTMLInputElement;
    const second = screen.getByLabelText('Blank 2') as HTMLInputElement;
    expect(first.style.width).toBe('13ch');
    expect(second.style.width).toBe('8ch');
  });

  it('shows the first letter inside the blank only at the first-and-length hint level', () => {
    setup('The ⟦BL000001⟧ and ⟦BL000002⟧.', 'first-and-length');
    expect((screen.getByLabelText('Blank 1') as HTMLInputElement).placeholder).toBe('m…');
    expect((screen.getByLabelText('Blank 2') as HTMLInputElement).placeholder).toBe('');
  });

  it('shows no placeholder when first letters are not part of the hint level', () => {
    setup('The ⟦BL000001⟧ and ⟦BL000002⟧.', 'length');
    expect((screen.getByLabelText('Blank 1') as HTMLInputElement).placeholder).toBe('');
  });

  it('ignores Enter while IME composition is active', () => {
    const onEnterNext = vi.fn();
    render(
      <ClozeDocument
        clozeMarkdown={'The ⟦BL000001⟧ and ⟦BL000002⟧.'}
        blanks={blanks}
        answers={{}}
        gradeByBlankId={new Map()}
        hintLevel="first-and-length"
        onAnswerChange={vi.fn()}
        onEnterNext={onEnterNext}
      />
    );
    const input = screen.getByLabelText('Blank 1');
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });
    expect(onEnterNext).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onEnterNext).toHaveBeenCalledTimes(1);
  });

  it('disables blank removal chips while a regenerate is running, so rapid removals cannot overwrite each other', () => {
    const onRemoveBlank = vi.fn();
    const base = {
      clozeMarkdown: 'The ⟦BL000001⟧ and ⟦BL000002⟧.',
      blanks,
      answers: {},
      gradeByBlankId: new Map(),
      hintLevel: 'first-and-length' as const,
      onAnswerChange: vi.fn(),
      onRemoveBlank
    };
    const enabled = render(<ClozeDocument {...base} />);
    const remove = screen.getByRole('button', { name: 'Remove blank 1' }) as HTMLButtonElement;
    expect(remove.disabled).toBe(false);
    fireEvent.click(remove);
    expect(onRemoveBlank).toHaveBeenCalledWith(expect.objectContaining({ blankId: 'blank-1' }));
    enabled.unmount();
    render(<ClozeDocument {...base} removeBlankDisabled />);
    expect((screen.getByRole('button', { name: 'Remove blank 1' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Remove blank 2' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('never auto-fetches external Markdown images and hardens Markdown links', () => {
    const markdown = [
      'See ![tracker](https://evil.example/pixel.png) and [docs](https://example.com/guide).',
      'Also [jump](#arbitrary) and [open](#/review) around ⟦BL000001⟧.'
    ].join('\n\n');
    const { container } = setup(markdown);

    expect(container.querySelector('img')).toBeNull();
    const picLink = screen.getByRole('link', { name: 'tracker' });
    expect(picLink.getAttribute('href')).toBe('https://evil.example/pixel.png');
    expect(picLink.getAttribute('target')).toBe('_blank');
    expect(picLink.getAttribute('rel')).toBe('noreferrer noopener');

    const docsLink = screen.getByRole('link', { name: 'docs' });
    expect(docsLink.getAttribute('target')).toBe('_blank');
    expect(docsLink.getAttribute('rel')).toBe('noreferrer noopener');

    const appLink = screen.getByRole('link', { name: 'open' });
    expect(appLink.getAttribute('href')).toBe('#/review');
    expect(appLink.getAttribute('target')).toBeNull();

    // Non-route hash links stay inert text.
    expect(screen.queryByRole('link', { name: 'jump' })).toBeNull();
    expect(container.textContent).toContain('jump');
  });
  it('keeps linked remote images as a single explicit link without fetching them', () => {
    const { container } = setup('[![Cell diagram](https://images.example/cell.png)](https://docs.example/cell) ⟦BL000001⟧');
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('a a')).toBeNull();
    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute('href')).toBe('https://docs.example/cell');
    expect(links[0]?.textContent).toBe('Cell diagram');
    expect(links[0]?.getAttribute('rel')).toBe('noreferrer noopener');
    expect(screen.getByLabelText('Blank 1')).toBeTruthy();
  });

});

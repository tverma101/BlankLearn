// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { numberCites, prepareCiteSources, type CiteSource } from '../../src/client/ai/citations';
import CitedReply from '../../src/client/components/CitedReply';

const PLANTS: CiteSource = { id: 'n1', kind: 'note', title: 'Plants', text: 'Chlorophyll absorbs **red and blue** light. Glucose stores the energy.' };
const CELLS: CiteSource = { id: 's1', kind: 'set', title: 'Cells', text: 'Mitochondria: makes ATP through respiration' };
const prepared = prepareCiteSources([PLANTS, CELLS]);
const show = (text: string, live = false) => render(<CitedReply text={text} prepared={prepared} live={live} />).container;
const textOf = (node: Element | null) => (node?.textContent ?? '').replace(/\s+/g, ' ').trim();

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('numbered citations', () => {
  it('numbers sources in the order they come up, and gives an invented quote no number', () => {
    const { text, cites } = numberCites(
      'A. [[cite: makes ATP through respiration]] B. [[cite: absorbs red and blue light]] C. [[cite: Mitochondria: makes ATP]] D. [[cite: penguins do it by moonlight]]',
      prepared
    );
    expect(cites.map((c) => c.number)).toEqual([1, 2, 1, null]);
    expect(text).not.toContain('[[cite');
  });

  it('keeps a cited reply one paragraph and shows the quote and its sentence when a chip is pressed', () => {
    const box = show('Plants are green. They **soak up** light. [[cite: absorbs **red and blue** light]] Then they [make sugar](https://example.com). [[cite: Glucose stores the energy]] Done.');
    expect(box.querySelectorAll('p')).toHaveLength(1);
    const chips = screen.getAllByRole('button', { name: 'Source 1: Plants' });
    expect(chips).toHaveLength(2);
    expect(box.querySelector('.cite-quote')).toBeNull();

    fireEvent.click(chips[0]!);
    expect(chips[0]!.getAttribute('aria-expanded')).toBe('true');
    expect(textOf(box.querySelector('.cite-claim'))).toMatch(/^They soak up light\.$/);
    expect(textOf(screen.getByRole('group', { name: 'From Plants' }))).toContain('“absorbs red and blue light”');

    fireEvent.click(chips[1]!);
    expect(box.querySelectorAll('.cite-quote')).toHaveLength(1);
    expect(textOf(box.querySelector('.cite-claim'))).toMatch(/^Then they make sugar\.$/);

    fireEvent.click(screen.getByRole('button', { name: 'Open note' }));
    expect(window.location.hash).toBe('#/note/n1');
    fireEvent.click(chips[1]!);
    expect(box.querySelector('.cite-quote')).toBeNull();
  });

  it('never links an invented quote', () => {
    const box = show('Penguins too. [[cite: penguins do it by moonlight]]');
    fireEvent.click(screen.getByRole('button', { name: 'Not found in your notes' }));
    const quote = screen.getByRole('group', { name: 'Not found in your notes' });
    expect(textOf(quote)).toContain('This quote is not in your notes.');
    expect(within(quote).queryByRole('button')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Open/ })).toBeNull();
    expect(textOf(box.querySelector('.cite-sources'))).toContain('Not found in your notes');
  });

  it('works in lists, tables and bold text, and on a line of its own', () => {
    const cite = '[[cite: absorbs red and blue light]]';
    const box = show(`- First ${cite}\n- Second\n\n| A | B |\n|---|---|\n| cell ${cite} | b |\n\n**Bold claim.**${cite}\n\nA paragraph.\n\n${cite}`);
    expect(box.querySelectorAll('li')).toHaveLength(2);
    expect(box.querySelectorAll('td')).toHaveLength(2);
    expect(textOf(box.querySelector('strong'))).toContain('Bold claim.');
    expect(box.querySelectorAll('p')).toHaveLength(2);
    const chips = screen.getAllByRole('button', { name: 'Source 1: Plants' });
    expect(chips).toHaveLength(4);
    fireEvent.click(chips[0]!);
    expect(box.querySelector('li .cite-quote')).not.toBeNull();
    fireEvent.click(chips[1]!);
    expect(box.querySelector('table + .cite-quote')).not.toBeNull();
    expect(box.querySelector('table .cite-quote')).toBeNull();
    fireEvent.click(chips[2]!);
    expect(textOf(box.querySelector('.cite-claim'))).toContain('Bold claim.');
    fireEvent.click(chips[3]!);
    expect(textOf(box.querySelector('.cite-claim'))).toMatch(/^A paragraph\.$/);
    expect(textOf(chips[3]!.closest('p'))).toMatch(/^A paragraph\./);
  });

  it('leaves code and math as written, without the marker', () => {
    const cite = '[[cite: absorbs red and blue light]]';
    const box = show(`Use \`x = 1 ${cite}\` here.\n\n\`\`\`\nlet y = 2 ${cite}\n\`\`\`\n\nAnd $a+b ${cite}$ too.`);
    expect(box.textContent).not.toMatch(/⟦|⟧|\[\[cite/);
    expect(textOf(box.querySelector('p code'))).toMatch(/^x = 1$/);
    expect(textOf(box.querySelector('pre'))).toContain('let y = 2');
    expect(box.querySelector('.katex-error')).toBeNull();
  });

  it('lists the sources only once the reply is finished', () => {
    expect(show('Sugar. [[cite: Glucose stores the energy]]', true).querySelector('.cite-sources')).toBeNull();
    cleanup();
    show('Sugar. [[cite: Glucose stores the energy]] ATP. [[cite: makes ATP through respiration]]');
    expect(within(screen.getByRole('group', { name: 'Sources' })).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Open Plants', 'Open Cells']);
    fireEvent.click(screen.getByRole('button', { name: 'Open Cells' }));
    expect(window.location.hash).toBe('#/set/s1');
  });
});

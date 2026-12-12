// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Markdown from '../../src/client/components/Markdown';
import { resetKept } from '../../src/client/components/visuals/artifacts/kept';

// The drawing libraries need a real layout engine; jsdom has none (as in visualBlock.test).
vi.mock('../../src/client/components/visuals/PlotView', () => ({
  default: ({ label }: { label: string }) => <div data-testid="plot-view">{label}</div>
}));

const block = (kind: string, body: unknown) => `\`\`\`${kind}\n${JSON.stringify(body)}\n\`\`\``;

beforeEach(() => {
  resetKept();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

const deck = {
  title: 'Cells',
  slides: [
    { title: 'Cells', subtitle: 'The basics' },
    { title: 'Parts', points: ['Nucleus holds DNA', 'Membrane controls entry'], notes: 'Point at the diagram.' },
    { title: 'Rate', points: ['Rises'], visual: { kind: 'plot', fns: ['x^2'] } },
    { big: '37T', subtitle: 'cells in a body' }
  ]
};

const drawn = async (kind: string, body: unknown) => {
  render(<Markdown text={block(kind, body)} />);
  const figure = await screen.findByRole('figure');
  await vi.waitFor(() => expect(figure.querySelector('.vis-body')?.textContent ?? '').not.toMatch(/Drawing|Loading/));
  return figure;
};

describe('slides', () => {
  it('steps through slides with buttons and keys, and jumps from the outline', async () => {
    const figure = await drawn('slides', deck);
    const f = within(figure);
    expect(await f.findByRole('group', { name: 'Slide 1 of 4: Cells' })).toBeTruthy();
    fireEvent.click(f.getByRole('button', { name: 'Next slide' }));
    expect(f.getByRole('group', { name: 'Slide 2 of 4: Parts' })).toBeTruthy();
    expect(f.getByText('Nucleus holds DNA')).toBeTruthy();
    fireEvent.keyDown(f.getByRole('group', { name: /Slide 2/ }), { key: 'End' });
    expect(f.getByText('37T')).toBeTruthy();
    expect((f.getByRole('button', { name: 'Next slide' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(f.getByRole('group', { name: /Slide 4/ }), { key: 'ArrowLeft' });
    expect(f.getByRole('group', { name: 'Slide 3 of 4: Rate' })).toBeTruthy();
    expect(await f.findByTestId('plot-view')).toBeTruthy();
    fireEvent.click(f.getByRole('button', { name: 'All slides' }));
    fireEvent.click(within(f.getByRole('list', { name: 'All slides' })).getByRole('button', { name: /Parts/ }));
    expect(f.getByRole('group', { name: 'Slide 2 of 4: Parts' })).toBeTruthy();
    fireEvent.click(f.getByRole('button', { name: 'Speaker notes' }));
    expect(f.getByText('Point at the diagram.')).toBeTruthy();
  });

  it('presents in a dialog on top of the page; Escape ends the show without reaching the chat', async () => {
    const figure = await drawn('slides', deck);
    const outer = vi.fn();
    document.addEventListener('keydown', outer);
    fireEvent.click(within(figure).getByRole('button', { name: 'Next slide' }));
    fireEvent.click(within(figure).getByRole('button', { name: 'Present' }));
    const show = screen.getByRole('dialog', { name: 'Presenting Cells' });
    expect(show.parentElement).toBe(document.body);
    // One key, one slide: the card under the show must not step too.
    fireEvent.keyDown(show, { key: 'ArrowRight' });
    expect(within(show).getByRole('group', { name: 'Slide 3 of 4: Rate' })).toBeTruthy();
    fireEvent.keyDown(show, { key: 'ArrowLeft' });
    expect(within(show).getByRole('group', { name: 'Slide 2 of 4: Parts' })).toBeTruthy();
    fireEvent.click(within(show).getByRole('button', { name: 'Notes' }));
    expect(within(show).getByText('Point at the diagram.')).toBeTruthy();
    fireEvent.keyDown(show, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(outer).not.toHaveBeenCalledWith(expect.objectContaining({ key: 'Escape' }));
    // The card stays on the slide the show ended on.
    expect(within(figure).getByRole('group', { name: 'Slide 2 of 4: Parts' })).toBeTruthy();
    document.removeEventListener('keydown', outer);
  });

  it('prints every slide, then clears the printout', async () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    const figure = await drawn('slides', deck);
    fireEvent.click(within(figure).getByRole('button', { name: 'Print or PDF' }));
    await waitFor(() => expect(print).toHaveBeenCalledTimes(1));
    const area = document.querySelector('.print-area.dz-print-deck')!;
    expect(area.querySelectorAll('.dz-print-page')).toHaveLength(4);
    fireEvent(window, new Event('afterprint'));
    await waitFor(() => expect(document.querySelector('.dz-print-deck')).toBeNull());
  });
});

describe('poster', () => {
  const poster = { title: 'Organelles', stats: [{ value: '2', label: 'kinds of cell' }], sections: [{ heading: 'Nucleus', points: ['Holds DNA'] }, { heading: 'Mitochondria', points: ['Makes ATP'] }], callout: 'Plants add a wall.' };

  it('covers each section to test the learner, uncovering one tap at a time', async () => {
    const figure = await drawn('poster', poster);
    const f = within(figure);
    expect(f.getByText('Holds DNA')).toBeTruthy();
    expect(f.getByText('Plants add a wall.')).toBeTruthy();
    fireEvent.click(f.getByRole('button', { name: 'Cover the points and test me' }));
    expect(f.queryByText('Holds DNA')).toBeNull();
    expect(f.getByText('2 of 2 still covered.')).toBeTruthy();
    fireEvent.click(f.getByRole('button', { name: /What’s under “Nucleus”/ }));
    expect(f.getByText('Holds DNA')).toBeTruthy();
    expect(f.queryByText('Makes ATP')).toBeNull();
    fireEvent.click(f.getByRole('button', { name: 'Show everything' }));
    expect(f.getByText('Makes ATP')).toBeTruthy();
  });
});

describe('concept map', () => {
  const map = { center: 'Cell', branches: [{ label: 'Nucleus', link: 'contains', children: ['DNA'] }, { label: 'Ribosome', children: ['Proteins'] }], links: [{ from: 'DNA', to: 'Ribosome', label: 'codes for' }] };

  it('hides labels to test the learner and moves an idea with the arrow keys', async () => {
    const figure = await drawn('map', map);
    const f = within(figure);
    expect(f.getByText('codes for')).toBeTruthy();
    const dna = f.getByRole('button', { name: /^DNA, from Nucleus\. Drag/ });
    const before = dna.style.left;
    fireEvent.keyDown(dna, { key: 'ArrowRight', shiftKey: true });
    expect(dna.style.left).not.toBe(before);
    fireEvent.click(f.getByRole('button', { name: 'Tidy layout' }));
    expect(dna.style.left).toBe(before);
    fireEvent.click(f.getByRole('button', { name: 'Hide the labels and test me' }));
    const hidden = f.getAllByRole('button', { name: /^Hidden idea/ });
    expect(hidden).toHaveLength(4);
    fireEvent.click(f.getByRole('button', { name: /^Hidden idea under Nucleus/ }));
    expect(f.getByText('3 still hidden. Say each one, then tap it to check.')).toBeTruthy();
    expect(f.getByRole('button', { name: /^DNA/ })).toBeTruthy();
  });
});

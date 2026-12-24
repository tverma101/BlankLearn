// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SetCards from '../../src/client/components/SetCards';
import { extractCards } from '../../src/core/facts';

const cards = extractCards('# Bio\n\n- **Glycolysis**: Splits glucose.\n- **Osmosis**: Water moving.\n');

afterEach(cleanup);

it('keeps the less common card tools in the ⋯ menu', () => {
  render(<SetCards title="Bio" cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={() => {}} onUndoDelete={null} onExport={() => {}} />);
  expect(screen.queryByText('Image occlusion')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More for Bio' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(expect.arrayContaining(['Import cards', 'Image occlusion', 'Export', 'Print cards', 'A–Z']));
});

/** Pick an item of the ⋯ menu. */
function more(item: string) {
  fireEvent.click(screen.getByRole('button', { name: /^More for / }));
  fireEvent.click(screen.getByRole('menuitem', { name: item }));
}

function setup() {
  const onEdit = vi.fn();
  render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={onEdit} onAdd={() => {}} onUndoDelete={null} onExport={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Edit Glycolysis' }));
  return onEdit;
}

const field = (name: 'Term' | 'Definition') => screen.getByLabelText(name) as HTMLInputElement;

describe('editing a card', () => {
  it('lands focus on the Undo button after a card is deleted', () => {
    render(
      <SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={() => {}} onUndoDelete={() => {}} onExport={() => {}} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Edit Glycolysis' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete card' }));
    expect(screen.getByRole('button', { name: 'Undo' })).toBe(document.activeElement);
  });
  it('keeps the draft open and says why when the definition gives away the term', () => {
    const onEdit = setup();
    fireEvent.change(field('Definition'), { target: { value: 'Glycolysis splits glucose.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('The definition gives away the term.');
    expect(field('Definition').value).toBe('Glycolysis splits glucose.');
    expect(field('Definition').getAttribute('aria-invalid')).toBe('true');
    // Fixing the draft clears the message, and the edit saves.
    fireEvent.change(field('Definition'), { target: { value: 'Splits glucose in two.' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onEdit).toHaveBeenCalledWith(cards[0], { term: 'Glycolysis', definition: 'Splits glucose in two.' });
    expect(screen.queryByLabelText('Term')).toBeNull();
  });

  it('refuses to add a card whose term the set already has, keeping the draft open', () => {
    const onAdd = vi.fn();
    render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={onAdd} onUndoDelete={null} onExport={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }));
    fireEvent.change(field('Term'), { target: { value: 'Osmosis' } });
    fireEvent.change(field('Definition'), { target: { value: 'Water crossing a membrane.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Another card already uses this term.');
    expect(field('Term').value).toBe('Osmosis');
  });

  it('refuses to add a card that gives away its own term', () => {
    const onAdd = vi.fn();
    render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={onAdd} onUndoDelete={null} onExport={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }));
    fireEvent.change(field('Term'), { target: { value: 'Diffusion' } });
    fireEvent.change(field('Definition'), { target: { value: 'Diffusion moves particles.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('The definition gives away the term.');
  });

  it('keeps the line breaks of a multi-line term pasted into a new card', () => {
    const onAdd = vi.fn();
    render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={onAdd} onUndoDelete={null} onExport={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }));
    fireEvent.paste(field('Term'), { clipboardData: { getData: () => 'for i in range(2):\r\n    print(i)' } });
    expect(field('Term').tagName).toBe('TEXTAREA');
    fireEvent.change(field('Definition'), { target: { value: 'Runs the loop body twice.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onAdd).toHaveBeenCalledWith([{ term: 'for i in range(2):\n    print(i)', definition: 'Runs the loop body twice.' }]);
  });

  it('keeps a one-line Term field for a new card, so Enter still saves', () => {
    const onAdd = vi.fn();
    render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={onAdd} onUndoDelete={null} onExport={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }));
    expect(field('Term').tagName).toBe('INPUT');
  });

  it('refuses a term another card already uses', () => {
    const onEdit = setup();
    fireEvent.change(field('Term'), { target: { value: 'Osmosis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Another card already uses this term.');
    expect(field('Term').value).toBe('Osmosis');
  });
});


const pngFile = () => new File([new Uint8Array([137, 80, 78, 71])], 'diagram.png', { type: 'image/png' });

describe('images and occlusion (#286)', () => {
  it('inserts a pasted or chosen image into the card draft as local media Markdown', async () => {
    render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={() => {}} onUndoDelete={null} onExport={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Add image' })[0]);
    fireEvent.change(screen.getByLabelText('Card image file'), { target: { files: [pngFile()] } });
    fireEvent.paste(field('Definition'), { clipboardData: { files: [pngFile()] } });
    await waitFor(() => expect(field('Term').value).toMatch(/^!\[diagram\]\(media:[a-z0-9]{6,24}\)$/));
    expect((field('Definition') as unknown as HTMLTextAreaElement).value).toMatch(/^!\[diagram\]\(media:[a-z0-9]{6,24}\)$/);
  });

  it('inserts an image pasted into the one-line Term field', async () => {
    render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={() => {}} onUndoDelete={null} onExport={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add card' }));
    expect(field('Term').tagName).toBe('INPUT');
    fireEvent.paste(field('Term'), { clipboardData: { files: [pngFile()], getData: () => '' } });
    await waitFor(() => expect(field('Term').value).toMatch(/^!\[diagram\]\(media:[a-z0-9]{6,24}\)$/));
  });

  it('turns drawn, labelled occlusion boxes into cards', async () => {
    const onAdd = vi.fn();
    const { container } = render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={onAdd} onUndoDelete={null} onExport={() => {}} />);
    more('Image occlusion');
    fireEvent.change(await screen.findByLabelText('Occlusion image file'), { target: { files: [pngFile()] } });
    expect(await screen.findByAltText('Diagram being occluded')).toBeTruthy();
    const surface = container.querySelector('.occlusion-surface') as HTMLElement;
    Object.defineProperty(surface, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) })
    });
    fireEvent.pointerDown(surface, { pointerId: 1, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(surface, { pointerId: 1, clientX: 40, clientY: 60 });
    fireEvent.pointerUp(surface, { pointerId: 1, clientX: 40, clientY: 60 });
    fireEvent.change(screen.getByLabelText('Label 1'), { target: { value: 'Mitochondria' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 card' }));

    expect(onAdd).toHaveBeenCalledWith([
      {
        term: expect.stringMatching(/^!\[Hidden label\]\(media:[a-z0-9]{6,24}#0\.1,0\.2,0\.3,0\.4\)$/),
        definition: 'Mitochondria'
      }
    ]);
  });

  it('keeps the maker open when a label repeats an existing card answer', async () => {
    const onAdd = vi.fn();
    const { container } = render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={onAdd} onUndoDelete={null} onExport={() => {}} />);
    more('Image occlusion');
    fireEvent.change(await screen.findByLabelText('Occlusion image file'), { target: { files: [pngFile()] } });
    expect(await screen.findByAltText('Diagram being occluded')).toBeTruthy();
    const surface = container.querySelector('.occlusion-surface') as HTMLElement;
    Object.defineProperty(surface, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) })
    });
    fireEvent.pointerDown(surface, { pointerId: 1, clientX: 10, clientY: 20 });
    fireEvent.pointerMove(surface, { pointerId: 1, clientX: 40, clientY: 60 });
    fireEvent.pointerUp(surface, { pointerId: 1, clientX: 40, clientY: 60 });
    fireEvent.change(screen.getByLabelText('Label 1'), { target: { value: 'Splits glucose.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add 1 card' }));

    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Another card already uses “Splits glucose.”.');
    expect(screen.getByLabelText('Label 1')).toBeTruthy();
  });

  it('refuses two boxes over the same spot instead of silently losing one card', async () => {
    const onAdd = vi.fn();
    const { container } = render(<SetCards cards={cards} starred={[]} onToggleStar={() => {}} onEdit={() => {}} onAdd={onAdd} onUndoDelete={null} onExport={() => {}} />);
    more('Image occlusion');
    fireEvent.change(screen.getByLabelText('Occlusion image file'), { target: { files: [pngFile()] } });
    expect(await screen.findByAltText('Diagram being occluded')).toBeTruthy();
    const surface = container.querySelector('.occlusion-surface') as HTMLElement;
    Object.defineProperty(surface, 'getBoundingClientRect', {
      value: () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON: () => ({}) })
    });
    const drawSameBox = () => {
      fireEvent.pointerDown(surface, { pointerId: 1, clientX: 10, clientY: 20 });
      fireEvent.pointerMove(surface, { pointerId: 1, clientX: 40, clientY: 60 });
      fireEvent.pointerUp(surface, { pointerId: 1, clientX: 40, clientY: 60 });
    };
    drawSameBox();
    drawSameBox();
    fireEvent.change(screen.getByLabelText('Label 1'), { target: { value: 'Mitochondria' } });
    fireEvent.change(screen.getByLabelText('Label 2'), { target: { value: 'Nucleus' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add 2 cards' }));

    expect(onAdd).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Two boxes cover the same spot. Move or remove the duplicate box.');
  });
});

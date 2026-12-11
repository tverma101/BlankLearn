// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import SetCards from '../../src/client/components/SetCards';
import { extractCards } from '../../src/core/facts';

const cards = extractCards('# Bio\n\n- **Glycolysis**: Splits glucose.\n- **Osmosis**: Water moving.\n');

afterEach(cleanup);

it('counts only starred cards that are still in the set', () => {
  render(
    <SetCards
      cards={cards}
      starred={[cards[0]!.id, 'card_deadbeefdeadbeef']}
      onToggleStar={() => {}}
      onEdit={() => {}}
      onAdd={() => {}}
      onUndoDelete={null}
      onExport={() => {}}
    />
  );
  expect(screen.getByRole('heading', { name: /Cards/ }).textContent).toContain('2 · 1 starred');
});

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

  it('refuses a term another card already uses', () => {
    const onEdit = setup();
    fireEvent.change(field('Term'), { target: { value: 'Osmosis' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toBe('Another card already uses this term.');
    expect(field('Term').value).toBe('Osmosis');
  });
});

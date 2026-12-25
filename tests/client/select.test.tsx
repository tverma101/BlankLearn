// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import Select from '../../src/client/components/Select';

afterEach(cleanup);

const OPTIONS = [
  { value: '', label: 'No folder' },
  { value: 'b', label: 'Biology', color: 'c-sky' },
  { value: 'c', label: 'Chemistry', disabled: true },
  { value: 'h', label: 'History' }
];

function setup() {
  const seen = vi.fn();
  function Wrap() {
    const [value, setValue] = useState('');
    return (
      <label>
        Folder
        <Select value={value} options={OPTIONS} onChange={(next) => (seen(next), setValue(next))} />
      </label>
    );
  }
  render(<Wrap />);
  return { seen, field: screen.getByLabelText<HTMLSelectElement>('Folder') };
}
const focused = () => document.activeElement?.textContent;

describe('a dropdown', () => {
  it('opens our menu with a mouse, and a choice changes the field and gets the focus back', () => {
    const { seen, field } = setup();
    fireEvent.mouseDown(field);
    const list = screen.getByRole('listbox');
    expect(within(list).getByRole('option', { name: 'No folder' }).getAttribute('aria-selected')).toBe('true');
    expect(list.querySelector('.c-sky')).toBeTruthy();
    fireEvent.click(within(list).getByRole('option', { name: 'Chemistry' }));
    expect(seen).not.toHaveBeenCalled();
    fireEvent.click(within(list).getByRole('option', { name: 'History' }));
    expect(seen.mock.calls).toEqual([['h']]);
    expect(field.value).toBe('h');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(field);
  });

  it('works from the keyboard: arrows skip what is off, letters jump, Escape leaves it alone', () => {
    const { seen, field } = setup();
    field.focus();
    fireEvent.keyDown(field, { key: 'ArrowDown' });
    expect(focused()).toBe('No folder');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(focused()).toBe('Biology');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(focused()).toBe('History');
    fireEvent.keyDown(document.activeElement!, { key: 'b' });
    expect(focused()).toBe('Biology');
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(seen).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(seen.mock.calls).toEqual([['h']]);
  });

  it('leaves a finger to the phone’s own picker', () => {
    const { seen, field } = setup();
    fireEvent(field, Object.assign(new MouseEvent('pointerdown', { bubbles: true }), { pointerType: 'touch' }));
    expect(fireEvent.mouseDown(field)).toBe(true);
    expect(screen.queryByRole('listbox')).toBeNull();
    fireEvent.change(field, { target: { value: 'b' } });
    expect(seen.mock.calls).toEqual([['b']]);
  });
});

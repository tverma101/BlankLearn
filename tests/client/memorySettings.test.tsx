// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMPTY_AI, type AiSettings } from '../../src/client/ai/connections';
import { loadMemoryState, saveMemoryState } from '../../src/client/ai/memory';
import MemorySettings from '../../src/client/components/MemorySettings';

beforeEach(() => {
  localStorage.clear();
  saveMemoryState({
    memory: ['Likes worked examples first'],
    user: ['Call me Sam', 'Exam on 12 June'],
    memoryLimit: 2_200,
    userLimit: 1_375,
    updatedAt: 1
  });
});
afterEach(cleanup);

function renderSettings(ai: AiSettings = EMPTY_AI) {
  const onAiChange = vi.fn();
  render(<MemorySettings ai={ai} onAiChange={onAiChange} />);
  return onAiChange;
}

describe('Memory settings', () => {
  it('shows both stores with character meters and no forbidden words', () => {
    renderSettings();
    expect(document.body.textContent).toContain('of 2,200 characters');
    expect(document.body.textContent).toContain('of 1,375 characters');
    expect(screen.getByText('Likes worked examples first')).toBeTruthy();
    expect(document.body.textContent?.toLowerCase()).not.toContain('adhd');
    expect(screen.getByText(/sent to your AI at the start of each chat/)).toBeTruthy();
  });

  it('edits an entry by hand', () => {
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Edit About you entry: Call me Sam' }));
    const area = screen.getByLabelText('Edit entry') as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: 'Call me Sam, please' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save entry' }));
    expect(loadMemoryState().user).toEqual(['Call me Sam, please', 'Exam on 12 June']);
    expect(screen.getByText('Entry updated.')).toBeTruthy();
  });

  it('does not overwrite another memory entry when a live update shifts the edited row', () => {
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Edit About you entry: Call me Sam' }));
    fireEvent.change(screen.getByLabelText('Edit entry'), { target: { value: 'Call me Alex' } });
    // Another tab or an AI memory write can change the live shared store.
    act(() => saveMemoryState({ ...loadMemoryState(), user: ['Exam on 12 June'] }));
    const save = screen.queryByRole('button', { name: 'Save entry' });
    if (save) fireEvent.click(save);
    expect(loadMemoryState().user).toEqual(['Exam on 12 June']);
    expect(screen.getByText(/entry changed or was removed/i)).toBeTruthy();
  });

  it('keeps an edit attached to its original entry when a preceding entry is deleted', () => {
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Edit About you entry: Exam on 12 June' }));
    fireEvent.change(screen.getByLabelText('Edit entry'), { target: { value: 'Exam on 13 June' } });
    act(() => saveMemoryState({ ...loadMemoryState(), user: ['Exam on 12 June'] }));
    fireEvent.click(screen.getByRole('button', { name: 'Save entry' }));
    expect(loadMemoryState().user).toEqual(['Exam on 13 June']);
  });

  it('adds an entry to the chosen store', () => {
    renderSettings();
    fireEvent.change(screen.getByLabelText('New entry'), { target: { value: 'Goal: 20 cards a day' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
    expect(loadMemoryState().user).toContain('Goal: 20 cards a day');
  });

  it('clears memory with a confirm, then Undo brings it back', async () => {
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Clear memory…' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear memory' }));
    expect(loadMemoryState()).toMatchObject({ memory: [], user: [] });
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Undo' })));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(loadMemoryState().user).toEqual(['Call me Sam', 'Exam on 12 June']);
    expect(screen.getByText('Undone.')).toBeTruthy();
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Clear memory…' })));
  });

  it('keeps a size limit changed before Undo when memory is cleared', async () => {
    renderSettings();
    const input = screen.getByLabelText('Memory size in characters');
    fireEvent.change(input, { target: { value: '4000' } });
    fireEvent.submit(input.closest('form')!);
    expect(loadMemoryState().memoryLimit).toBe(4_000);
    fireEvent.click(screen.getByRole('button', { name: 'Clear memory…' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear memory' }));
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Undo' })));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(loadMemoryState()).toMatchObject({
      memory: ['Likes worked examples first'],
      user: ['Call me Sam', 'Exam on 12 June'],
      memoryLimit: 4_000
    });
  });

  it('does not overwrite memory changed after an action when Undo runs', async () => {
    renderSettings();
    fireEvent.click(screen.getByRole('button', { name: 'Clear memory…' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear memory' }));
    // Another tab or an AI memory write adds an entry before the learner undoes.
    act(() => saveMemoryState({ ...loadMemoryState(), user: ['Added in another tab'] }));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(loadMemoryState()).toMatchObject({ memory: [], user: ['Added in another tab'] });
    expect(screen.getByText(/Memory changed since that action, so it was not undone/)).toBeTruthy();
  });

  it('cancels the clear with Escape, keeps focus in it, and returns focus to its button (#377)', async () => {
    renderSettings();
    const clear = screen.getByRole('button', { name: 'Clear memory…' });
    fireEvent.click(clear);
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByRole('button', { name: 'Clear memory' })).toBe(document.activeElement);
    // Tab wraps inside the dialog instead of leaving it.
    const buttons = within(dialog).getAllByRole('button');
    buttons[buttons.length - 1]!.focus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(buttons[0]);
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(loadMemoryState().user).toEqual(['Call me Sam', 'Exam on 12 June']);
    await vi.waitFor(() => expect(document.activeElement).toBe(clear));
  });

  it('turns the switches off through the AI settings', () => {
    const onAiChange = renderSettings();
    fireEvent.click(screen.getByRole('switch', { name: 'Use memory' }));
    expect(onAiChange).toHaveBeenCalledWith(expect.objectContaining({ memoryEnabled: false }));
    fireEvent.click(screen.getByRole('switch', { name: 'Let the AI update memory' }));
    expect(onAiChange).toHaveBeenCalledWith(expect.objectContaining({ memoryWriteEnabled: false }));
  });

  it('toggles a switch when its row words are tapped', () => {
    const onAiChange = renderSettings();
    fireEvent.click(screen.getByText('Use memory'));
    expect(onAiChange).toHaveBeenCalledWith(expect.objectContaining({ memoryEnabled: false }));
    fireEvent.click(screen.getByText('Let the AI update memory'));
    expect(onAiChange).toHaveBeenCalledWith(expect.objectContaining({ memoryWriteEnabled: false }));
  });

  it('gives the small targets a 24px floor and 44px on coarse pointers', async () => {
    const { readFile } = await import('node:fs/promises');
    const css = await readFile('src/client/styles.css', 'utf8');
    const coarse = css.slice(css.indexOf('@media (pointer: coarse)', css.indexOf('Touch screens')));
    const has24 = (selector: string, prop: string) => {
      for (let at = css.indexOf(`${selector} {`); at > -1; at = css.indexOf(`${selector} {`, at + 1)) {
        if (css.slice(at, css.indexOf('}', at)).includes(`${prop}: 24px`)) return true;
      }
      return false;
    };
    expect(has24('.crumb-link', 'min-height')).toBe(true);
    const at = coarse.indexOf('.crumb-link');
    expect(at).toBeGreaterThan(-1);
    expect(coarse.slice(at, at + 220)).toContain('44px');
    // A tick box is 26px, and 9px more on every side for a finger; a note card's is 22px and 11px.
    const tiles = await readFile('src/client/styles/library.css', 'utf8');
    expect(tiles).toMatch(/\.item-row\) > \.row-check \{[^}]*width: 26px; height: 26px/);
    expect(tiles).toMatch(/pointer: coarse\) \{ :is\(\.set-tile > \.row-more, \.row-check\)::after \{[^}]*inset: -9px/);
    expect(tiles).toMatch(/\.note-card > \.row-check \{[^}]*width: 22px;\s*height: 22px/);
    expect(tiles).toMatch(/\.note-card > \.row-check::after \{ inset: -11px/);
  });
});

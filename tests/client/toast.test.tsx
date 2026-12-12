// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import Toast from '../../src/client/components/Toast';

/** A control outside the toast, then the toast appearing while it holds focus. */
function renderToast(undo?: () => void) {
  const onDismiss = vi.fn();
  const toast = { text: 'Deleted a set.', ...(undo ? { undo } : {}) };
  render(
    <>
      <button type="button">Delete button</button>
      <Toast toast={null} onDismiss={onDismiss} />
    </>
  );
  const outside = screen.getByRole('button', { name: 'Delete button' });
  outside.focus();
  return { onDismiss, outside, toast };
}

describe('toast focus', () => {
  it('returns focus to where it was when Undo is pressed by keyboard', () => {
    const undo = vi.fn();
    const { onDismiss, outside, toast } = renderToast(undo);
    const { rerender } = render(<Toast toast={toast} onDismiss={onDismiss} />);
    rerender(<Toast toast={toast} onDismiss={onDismiss} />);
    const undoButton = screen.getByRole('button', { name: 'Undo' });
    undoButton.focus();
    fireEvent.click(undoButton);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(outside);
  });

  it('returns focus when the toast is dismissed from its close button', () => {
    const { onDismiss, outside, toast } = renderToast();
    const { rerender } = render(<Toast toast={toast} onDismiss={onDismiss} />);
    rerender(<Toast toast={toast} onDismiss={onDismiss} />);
    const close = screen.getByRole('button', { name: 'Dismiss' });
    close.focus();
    fireEvent.click(close);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(outside);
  });
});

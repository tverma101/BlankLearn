// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useFileDrop } from '../../src/client/useFileDrop';

const dataTransfer = { types: ['Files'], files: [], items: [], dropEffect: 'copy' };

afterEach(cleanup);

it('asks for a drop only when files come from outside the page', () => {
  const onDrop = vi.fn();
  const Page = () => <img alt="" data-over={useFileDrop(onDrop)} />;
  render(<Page />);
  const picture = screen.getByRole('presentation');

  fireEvent.dragStart(picture, { dataTransfer });
  // Still handled, so the browser does not leave the app to show the picture.
  expect(fireEvent.dragOver(picture, { dataTransfer })).toBe(false);
  expect(picture.dataset.over).toBe('false');
  expect(fireEvent.drop(picture, { dataTransfer })).toBe(false);
  expect(onDrop).not.toHaveBeenCalled();
  fireEvent.dragEnd(picture, { dataTransfer });

  fireEvent.dragOver(picture, { dataTransfer });
  expect(picture.dataset.over).toBe('true');
  fireEvent.drop(picture, { dataTransfer });
  expect(onDrop).toHaveBeenCalledTimes(1);
});

// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChunkBoundary from '../../src/client/components/ChunkBoundary';

function Bomb({ message }: { message: string }): never {
  throw new Error(message);
}

beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('chunk boundary', () => {
  it('reloads once when a lazy chunk fails to load', () => {
    const reload = vi.fn();
    render(
      <ChunkBoundary reload={reload}>
        <Bomb message="Failed to fetch dynamically imported module: https://example/assets/Dashboard-abc.js" />
      </ChunkBoundary>
    );
    expect(reload).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'This page could not be loaded' })).toBeTruthy();
  });

  it('does not loop: a second failure inside the guard window shows the fallback only', () => {
    sessionStorage.setItem('blanklearn:chunk-reload-at', String(Date.now()));
    const reload = vi.fn();
    render(
      <ChunkBoundary reload={reload}>
        <Bomb message="Importing a module script failed." />
      </ChunkBoundary>
    );
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload page' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('keeps other errors in the fallback without reloading', () => {
    const reload = vi.fn();
    render(
      <ChunkBoundary reload={reload}>
        <Bomb message="Cannot read properties of undefined" />
      </ChunkBoundary>
    );
    expect(reload).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'This page could not be loaded' })).toBeTruthy();
  });

  it('clears the fallback when the page changes, so one broken page does not break the rest', () => {
    const reload = vi.fn();
    const { rerender } = render(
      <ChunkBoundary reload={reload} resetKey="study/">
        <Bomb message="(c[e] ?? []) is not iterable" />
      </ChunkBoundary>
    );
    expect(screen.getByRole('heading', { name: 'This page could not be loaded' })).toBeTruthy();
    // Same page: the fallback stays.
    rerender(
      <ChunkBoundary reload={reload} resetKey="study/">
        <p>Notes page</p>
      </ChunkBoundary>
    );
    expect(screen.queryByText('Notes page')).toBeNull();
    // Another page: it renders.
    rerender(
      <ChunkBoundary reload={reload} resetKey="notes/">
        <p>Notes page</p>
      </ChunkBoundary>
    );
    expect(screen.getByText('Notes page')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'This page could not be loaded' })).toBeNull();
  });
});

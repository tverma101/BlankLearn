// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useTickWhenVisible } from '../../src/client/components/useVisibleInterval';

function Probe({ active = true }: { active?: boolean }) {
  const [n, setN] = useState(0);
  useTickWhenVisible(active, 1000, () => setN((x) => x + 1));
  return <span>{n}</span>;
}

function setVisibility(state: string) {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
}

afterEach(() => {
  vi.useRealTimers();
  setVisibility('visible');
});

describe('useTickWhenVisible', () => {
  it('ticks while visible and stays paused while hidden', () => {
    vi.useFakeTimers();
    render(<Probe />);
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText('3')).toBeTruthy();

    setVisibility('hidden');
    act(() => vi.advanceTimersByTime(10_000));
    expect(screen.getByText('3')).toBeTruthy();

    // Back visible: one immediate tick to catch the display up, then the
    // interval resumes.
    setVisibility('visible');
    expect(screen.getByText('4')).toBeTruthy();
    act(() => vi.advanceTimersByTime(2000));
    expect(screen.getByText('6')).toBeTruthy();
  });

  it('does not tick while inactive or after unmount', () => {
    vi.useFakeTimers();
    const { rerender, unmount } = render(<Probe active={false} />);
    act(() => vi.advanceTimersByTime(3000));
    expect(screen.getByText('0')).toBeTruthy();

    rerender(<Probe />);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.getByText('1')).toBeTruthy();

    unmount();
    act(() => vi.advanceTimersByTime(3000));
    expect(document.querySelector('span')).toBeNull();
  });
});

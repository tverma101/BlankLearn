// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import FocusTimer from '../../src/client/components/FocusTimer';

const KEY = 'blanklearn:focus-timer:v1';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it('restores the remaining time on remount and clears it when stopped', () => {
  let time = 100_000;
  const now = () => time;
  const { unmount } = render(<FocusTimer now={now} />);
  fireEvent.click(screen.getByRole('button', { name: /^Focus 25m/ }));
  expect(screen.getByText('25:00')).toBeTruthy();
  unmount();

  time += 65_000;
  render(<FocusTimer now={now} />);
  expect(screen.getByText('23:55')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(sessionStorage.getItem(KEY)).toBeNull();
});

it('restores an elapsed focus block as done and does not revive it after Skip', () => {
  const now = () => 100_000;
  sessionStorage.setItem(KEY, JSON.stringify({ kind: 'focus', endsAt: now() - 1 }));
  const { unmount } = render(<FocusTimer now={now} />);
  expect(screen.getByRole('status').textContent).toBe('Focus done');
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
  unmount();
  render(<FocusTimer now={now} />);
  expect(screen.getByRole('button', { name: /^Focus 25m/ })).toBeTruthy();
});

it.each(['not JSON', '{"kind":"other","endsAt":1000000}', '{"kind":"focus","endsAt":"1000000"}'])(
  'ignores a malformed saved timer: %s',
  (value) => {
    sessionStorage.setItem(KEY, value);
    render(<FocusTimer now={() => 100_000} />);
    expect(screen.getByRole('button', { name: /^Focus 25m/ })).toBeTruthy();
  }
);

it('still starts and stops if the browser blocks session storage', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage disabled'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage disabled'); });
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('Storage disabled'); });
  render(<FocusTimer now={() => 100_000} />);
  fireEvent.click(screen.getByRole('button', { name: /^Focus 25m/ }));
  expect(screen.getByText('25:00')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(screen.getByRole('button', { name: /^Focus 25m/ })).toBeTruthy();
});

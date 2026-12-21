// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import AudioOverviewPlayer from '../../src/client/components/AudioOverviewPlayer';
import type { UtteranceLike } from '../../src/client/speech';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('syncs the controls when a second audio overview takes over playback', () => {
  const spoken: UtteranceLike[] = [];
  const cancel = vi.fn();
  vi.stubGlobal('speechSynthesis', {
    getVoices: () => [{ name: 'Voice', lang: 'en-US', localService: true }],
    speak: (u: UtteranceLike) => spoken.push(u),
    cancel,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  });
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    constructor(public text: string) {}
  });
  const first = { title: 'First', lines: [{ speaker: 'A' as const, text: 'First paragraph.' }] };
  const second = { title: 'Second', lines: [{ speaker: 'B' as const, text: 'Second paragraph.' }] };
  const { rerender } = render(<><AudioOverviewPlayer key="first" script={first} /><AudioOverviewPlayer key="second" script={second} /></>);
  const firstBox = within(screen.getByRole('region', { name: 'Audio overview: First' }));
  const secondBox = within(screen.getByRole('region', { name: 'Audio overview: Second' }));
  fireEvent.click(firstBox.getByRole('button', { name: 'Play audio overview' }));
  expect(firstBox.getByRole('button', { name: 'Stop' })).toBeTruthy();
  fireEvent.click(secondBox.getByRole('button', { name: 'Play audio overview' }));
  expect(firstBox.getByRole('button', { name: 'Play audio overview' })).toBeTruthy();
  expect(secondBox.getByRole('button', { name: 'Stop' })).toBeTruthy();
  expect(spoken.map((u) => u.text)).toEqual(['First paragraph.', 'Second paragraph.']);
  const before = cancel.mock.calls.length;
  rerender(<AudioOverviewPlayer key="second" script={second} />);
  expect(cancel).toHaveBeenCalledTimes(before);
  const remaining = within(screen.getByRole('region', { name: 'Audio overview: Second' }));
  expect(remaining.getByRole('button', { name: 'Stop' })).toBeTruthy();
  fireEvent.click(remaining.getByRole('button', { name: 'Stop' }));
  expect(cancel).toHaveBeenCalledTimes(before + 1);
  expect(remaining.getByRole('button', { name: 'Play audio overview' })).toBeTruthy();
});

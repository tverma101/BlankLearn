// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import SharedPage from '../../src/client/components/SharedPage';
import { deckSource, deckStore } from '../../src/client/decks';
import { encodeShareItem, type SharedDeck } from '../../src/client/share';
import { MAX_SOURCE_CHARS } from '../../src/client/visuals/specs';
import { resetKept } from '../../src/client/components/visuals/artifacts/kept';

beforeEach(() => {
  localStorage.clear();
  resetKept();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('previews all slides in a valid shared presentation larger than the inline visual limit', async () => {
  const item: SharedDeck = {
    kind: 'deck',
    title: 'Big lesson',
    theme: 'paper',
    slides: Array.from({ length: 30 }, (_, i) => ({
      layout: 'points', title: 'Topic ' + (i + 1), subtitle: '',
      points: Array(8).fill('x'.repeat(240)), body: '', quote: '', by: '', big: '', visual: '', notes: 'n'.repeat(1500)
    }))
  };
  expect(deckSource(item).length).toBeGreaterThan(MAX_SOURCE_CHARS);
  const encoded = encodeShareItem(item, 'http://localhost:5173');
  if (!encoded.ok) throw new Error(encoded.message);
  render(<SharedPage payload={encoded.payload} onSaveSet={vi.fn()} onOpenItem={vi.fn()} onStudySet={vi.fn()} onHome={vi.fn()} />);
  expect(await screen.findByRole('group', { name: 'Slide 1 of 30: Topic 1' })).toBeTruthy();
  for (let i = 2; i <= 30; i++) {
    fireEvent.click(screen.getByRole('button', { name: 'Next slide' }));
    expect(await screen.findByRole('group', { name: `Slide ${i} of 30: Topic ${i}` })).toBeTruthy();
  }
  expect(screen.getByRole('group', { name: 'Slide 30 of 30: Topic 30' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Save a copy' }));
  expect(deckStore.all()[0]?.slides).toEqual(item.slides);
});

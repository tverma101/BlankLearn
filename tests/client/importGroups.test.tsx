// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/client/App';
import { loadRecent } from '../../src/client/recent';
import { resetSaveHealth } from '../../src/client/saveHealth';
import type { ImportedCardGroup } from '../../src/client/importFiles';
import { makeGenerateResponse } from './fixtures';

// The panel reads a zip through parseImportZip; these tests feed it deck
// groups directly so a multi-deck Anki file needs no database fixture.
const forcedZip = vi.hoisted(() => ({ groups: null as ImportedCardGroup[] | null }));
vi.mock('../../src/client/importFiles', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/client/importFiles')>();
  return {
    ...original,
    parseImportZip: async (...args: Parameters<typeof original.parseImportZip>) =>
      forcedZip.groups ? { kind: 'anki' as const, groups: forcedZip.groups, skipped: [] } : original.parseImportZip(...args)
  };
});

function fakeResponse(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) } as Response;
}

function installFetch() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url === '/api/health') return fakeResponse({ status: 'ok', algorithmVersion: 'test' });
      if (url === '/api/generate') return fakeResponse(makeGenerateResponse());
      if (url === '/api/cards') return fakeResponse({ cards: [{ id: 'cx', term: 'Extracted term', definition: 'Extracted definition' }] });
      if (url.startsWith('/api/cards/edits')) return fakeResponse({});
      return fakeResponse({ title: 'Not found', status: 404, code: 'NOT_FOUND' }, 404);
    })
  );
}

const bigCards = Array.from({ length: 200 }, (_, i) => ({
  term: `Term number ${i}`,
  definition: `Definition number ${i} ${'x'.repeat(600)}`
}));
const smallCards = [
  { term: 'Alpha', definition: 'One' },
  { term: 'Beta', definition: 'Two' }
];

/** Import the forced deck groups through the Library panel; the toast text, or null. */
async function importForcedGroups(groups: ImportedCardGroup[]): Promise<string | null> {
  forcedZip.groups = groups;
  render(<App />);
  fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('button', { name: /^Library/ }));
  fireEvent.click(within(await screen.findByRole('region', { name: 'Library' })).getByRole('button', { name: 'Add' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Import cards' }));
  const zip = new File([zipSync({ 'collection.anki2': new TextEncoder().encode('placeholder') })], 'decks.zip', { type: 'application/zip' });
  fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [zip] } });
  await waitFor(() => expect(document.querySelector('.import-preview')?.textContent).toContain('decks'), { timeout: 4000 });
  fireEvent.click(screen.getByRole('button', { name: /Create set with/ }));
  await waitFor(() => expect(document.querySelector('.toast')).toBeTruthy(), { timeout: 4000 });
  return document.querySelector('.toast')?.textContent ?? null;
}

beforeEach(() => {
  localStorage.clear();
  resetSaveHealth();
  history.replaceState(null, '', '/');
  forcedZip.groups = null;
  installFetch();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('importing several decks at once', () => {
  it('says how many decks actually became sets when one is too large to save', async () => {
    // 200 long cards make more than the 100 KB of notes one set may hold, so
    // that deck cannot be saved; the small deck still imports.
    const toast = await importForcedGroups([
      { title: 'Big deck', folderPath: [], cards: bigCards },
      { title: 'Small deck', folderPath: [], cards: smallCards }
    ]);
    expect(loadRecent().map((s) => s.title)).toEqual(['Small deck']);
    expect(toast).toContain('Imported 1 of 2 decks');
  });

  it('claims every deck when all of them save', async () => {
    const toast = await importForcedGroups([
      { title: 'One deck', folderPath: [], cards: smallCards },
      { title: 'Two deck', folderPath: [], cards: [{ term: 'Gamma', definition: 'Three' }] }
    ]);
    expect(loadRecent()).toHaveLength(2);
    expect(toast).toContain('Imported 2 decks as sets.');
  });
});

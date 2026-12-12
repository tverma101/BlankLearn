// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { clientStorage, initClientStorage } from '../../src/client/clientStorage';
import { APPEARANCE_KEY, loadAppearance, saveAppearance } from '../../src/client/settings';

// The pre-paint script in index.html can only read localStorage, while the
// library itself lives in IndexedDB (the migration removes the localStorage
// copy). The saved appearance therefore has to be mirrored to localStorage:
// a dark choice must still paint dark on the next load, not flash light.
describe('appearance storage', () => {
  beforeAll(async () => {
    localStorage.setItem(APPEARANCE_KEY, 'dark');
    await initClientStorage();
  });

  it('reads the migrated choice back and re-mirrors it to localStorage', () => {
    // Migration moved the value to IndexedDB and removed the local copy.
    expect(loadAppearance()).toBe('dark');
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('dark');
  });

  it('saves everywhere the choice is read from', () => {
    saveAppearance('light');
    expect(clientStorage.getItem(APPEARANCE_KEY)).toBe('light');
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('light');
  });

  it('paints the saved theme before the app loads, chrome colour included', () => {
    // The pre-paint script is the only thing that runs before first paint: it
    // must resolve "system" exactly as the app does and set theme-color, or a
    // dark learner gets a white flash (page and chrome) before React mounts.
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain("matchMedia('(prefers-color-scheme: light)')");
    expect(html).toContain('theme-color');
    expect(html).toContain("a === 'dark' ? '#0a0e0c' : '#ffffff'");
  });

  it('backfills the mirror when another tab saved the choice', () => {
    clientStorage.setItem(APPEARANCE_KEY, 'system');
    localStorage.removeItem(APPEARANCE_KEY);
    expect(loadAppearance()).toBe('system');
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('system');
  });
});

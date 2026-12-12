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

  it('keeps the scored lead badge (is-ok) at AA contrast in both themes', () => {
    // White text on the dark theme's bright --ok green is ~1.9:1; the badge
    // ink must follow the theme the way .btn-danger-fill already does.
    const css = readFileSync('src/client/styles.css', 'utf8');
    const rootText = css.slice(css.indexOf(':root {'), css.indexOf(":root[data-theme='light']"));
    const lightText = css.slice(css.indexOf(":root[data-theme='light'] {")).split('}')[0]!;
    const token = (text: string, name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(text)?.[1]?.trim();
    const resolve = (value: string, text: string) => (value.startsWith('var(') ? token(text, value.slice(4, -1)) ?? value : value);
    const luminance = (hex: string) => {
      const full = hex.length === 4 ? `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}` : hex;
      const n = parseInt(full.slice(1), 16);
      const channel = (v: number) => {
        const c = v / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
    };
    const ratio = (fg: string, bg: string) => {
      const a = luminance(fg);
      const b = luminance(bg);
      return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    };
    const darkInk = resolve(/\.lead-badge\.is-ok \{[^}]*color:\s*([^;]+);/.exec(css)![1]!, rootText);
    const lightOverride = /\[data-theme='light'\] \.lead-badge\.is-ok \{[^}]*color:\s*([^;]+);/.exec(css)?.[1];
    const lightInk = lightOverride ? resolve(lightOverride, lightText) : darkInk;
    expect(ratio(darkInk, token(rootText, '--ok')!)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(lightInk, token(lightText, '--ok') ?? token(rootText, '--ok')!)).toBeGreaterThanOrEqual(4.5);
  });

  it('backfills the mirror when another tab saved the choice', () => {
    clientStorage.setItem(APPEARANCE_KEY, 'system');
    localStorage.removeItem(APPEARANCE_KEY);
    expect(loadAppearance()).toBe('system');
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('system');
  });
});

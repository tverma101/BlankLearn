// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { clientStorage, initClientStorage } from '../../src/client/clientStorage';
import { APPEARANCE_KEY, loadAppearance, saveAppearance } from '../../src/client/settings';

/** WCAG contrast helpers over the styles.css theme tokens (root = dark, [data-theme='light'] = light). */
function themeTokens() {
  const css = readFileSync('src/client/styles.css', 'utf8');
  const rootText = css.slice(css.indexOf(':root {'), css.indexOf(":root[data-theme='light']"));
  const lightText = css.slice(css.indexOf(":root[data-theme='light'] {")).split('}')[0]!;
  const token = (text: string, name: string) => new RegExp(`${name}:\\s*([^;]+);`).exec(text)?.[1]?.trim();
  const at = (theme: 'dark' | 'light', name: string) =>
    (theme === 'light' ? token(lightText, name) : undefined) ?? token(rootText, name);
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
  return { css, rootText, lightText, token, at, ratio };
}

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
    const { css, rootText, lightText, token, at, ratio } = themeTokens();
    const resolve = (value: string, text: string) => (value.startsWith('var(') ? token(text, value.slice(4, -1)) ?? value : value);
    const darkInk = resolve(/\.lead-badge\.is-ok \{[^}]*color:\s*([^;]+);/.exec(css)![1]!, rootText);
    const lightOverride = /\[data-theme='light'\] \.lead-badge\.is-ok \{[^}]*color:\s*([^;]+);/.exec(css)?.[1];
    const lightInk = lightOverride ? resolve(lightOverride, lightText) : darkInk;
    expect(ratio(darkInk, at('dark', '--ok')!)).toBeGreaterThanOrEqual(4.5);
    expect(ratio(lightInk, at('light', '--ok')!)).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the blue text tokens (--blue links, --accent meters) at AA in both themes', () => {
    // #2f6fff as text is 4.3:1 on light surfaces and 3.8-4.3:1 on dark ones;
    // links and meter labels are small text, so both tokens need the AA-safe blue per theme.
    const { at, ratio } = themeTokens();
    for (const theme of ['dark', 'light'] as const) {
      expect(ratio(at(theme, '--blue')!, at(theme, '--stage')!), `${theme} --blue on --stage`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(at(theme, '--blue')!, at(theme, '--card')!), `${theme} --blue on --card`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(at(theme, '--accent')!, at(theme, '--stage')!), `${theme} --accent on --stage`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(at(theme, '--accent')!, at(theme, '--card')!), `${theme} --accent on --card`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('gives the rail shell buttons 44px targets on coarse pointers', () => {
    // The phone rail shrinks New to 36px and the icon rail keeps search/nav/timer
    // at 36-40px tall; on touch screens they need the same 44px the coarse block
    // already gives other controls. Verified visually at 390x844 (before11/after11 shots).
    const css = readFileSync('src/client/styles.css', 'utf8') + readFileSync('src/client/styles/app.css', 'utf8');
    const blocks = [...css.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]!);
    const coarse = blocks.find((b) => b.includes('.palette-option')) ?? '';
    const rule = (selector: RegExp) => new RegExp(`(?:^|\\n)[^\\n]*${selector.source}[^\\n]*\\{([^}]*)\\}`).exec(coarse)?.[1] ?? '';
    expect(rule(/\.btn-link/)).toContain('min-width: 44px');
    expect(rule(/\.new-button/)).toContain('min-width: 44px');
    expect(rule(/\.new-button/)).toContain('min-height: 44px');
    expect(rule(/\.rail-search/)).toContain('min-height: 44px');
    expect(rule(/\.nav-item/)).toContain('min-height: 44px');
    expect(rule(/\.nav-item/)).toContain('min-width: 44px');
    expect(rule(/\.timer-start/)).toContain('min-height: 44px');
  });

  it('backfills the mirror when another tab saved the choice', () => {
    clientStorage.setItem(APPEARANCE_KEY, 'system');
    localStorage.removeItem(APPEARANCE_KEY);
    expect(loadAppearance()).toBe('system');
    expect(localStorage.getItem(APPEARANCE_KEY)).toBe('system');
  });
});

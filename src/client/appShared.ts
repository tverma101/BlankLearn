import { useCallback, useEffect, useState } from 'react';
import type { BlankMetadata, DifficultyLevel } from '../core/types';
import { fetchHealth } from './api';
import { clientStorage } from './clientStorage';
import { msUntilNextDay, today } from './progress';
import { canonicalSetId, setIdForSource, type RecentQuiz } from './recent';
import type { Route } from './route';
import { SAMPLE_ID, SAMPLE_MARKDOWN, SAMPLE_TITLE } from './sample';
import { APPEARANCE_KEY, loadAppearance, saveAppearance, type Appearance, type Look } from './settings';
import type { loadSession } from './storage';

/** Paste guard for the notes boxes: past this many characters the incoming text is cut (the 100 KB byte limit still decides at save). */
export const MAX_SOURCE_CHARS = 150_000;
export const PASTE_CUT_NOTICE = 'That paste was cut at 150,000 characters. Notes can be up to 100 KB; split longer text into more than one set.';
export const PASTE_BYTE_CUT_NOTICE = 'That paste was cut at 100 KB. Split longer text into more than one set.';

/** Phones and tablets: no keyboard shortcuts or drag-and-drop to mention, and no autofocused keyboard. */
export const COARSE_POINTER =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
export const MOD_KEY =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘' : 'Ctrl';

/** How hard a new set's blanks are, on the engine's 0–100 scale. */
export const DEFAULT_DIFFICULTY = 45;

export { SAMPLE_ID };
/** The built-in sample as a set, for screens that can show it while the learner has no copy of it. */
export const SAMPLE_SET: RecentQuiz = {
  id: SAMPLE_ID,
  title: SAMPLE_TITLE,
  sourceMarkdown: SAMPLE_MARKDOWN,
  difficulty: DEFAULT_DIFFICULTY,
  blankCount: 0,
  updatedAt: 0,
  score: null
};

export const NEXT_BLANK_LEVEL: Record<DifficultyLevel, string | null> = {
  gentle: 'Focused',
  focused: 'Demanding',
  demanding: 'Expert',
  expert: null
};

/** Answers to carry over when only the blanks change (UX-1). */
export type KeepAnswers = { blanks: readonly BlankMetadata[]; answers: Readonly<Record<string, string>> };
const UNICODE_WHITESPACE = /\s/u;

/** Count whitespace-separated word runs without trimming or allocating a word array. */
export function wordCount(text: string): number {
  let count = 0;
  let inWord = false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    let whitespace = code === 32 || (code >= 9 && code <= 13);
    if (!whitespace && code > 127) whitespace = UNICODE_WHITESPACE.test(text[i] as string);
    if (whitespace) {
      inWord = false;
    } else if (!inWord) {
      inWord = true;
      count += 1;
    }
  }
  return count;
}

export function focusBlankById(blankId: string) {
  if (typeof document === 'undefined') return false;
  const input = document.getElementById(`blank-${blankId}`) as HTMLInputElement | null;
  if (!input) return false;
  input.focus();
  input.select?.();
  return true;
}

export function focusFirstRetry(retryIds: readonly string[]) {
  for (const id of retryIds) {
    if (focusBlankById(id)) return;
  }
}

export type View = Route['view'];
/** The folder, note, quiz or deck a route names; a shared route carries its payload here. */
export const routeItem = (route: Route): string | null =>
  route.view === 'folder' || route.view === 'sets'
    ? (route.folderId ?? null)
    : route.view === 'note'
      ? route.noteId
      : route.view === 'quiz'
        ? route.quizId
        : route.view === 'deck'
          ? route.deckId
          : route.view === 'shared'
            ? route.payload
            : null;
export const hasHash = () => typeof location !== 'undefined' && location.hash.length > 1;

export type Theme = Exclude<Appearance, 'system'>;
const THEME_COLOR: Record<Theme, string> = { dark: '#161616', light: '#184638' };

/** A look ready to put on: a style sheet, and the browser bar's colour in each theme. */
export type WornLook = { css: string; light?: string; dark?: string };
/** Kept in localStorage for the script in index.html, which puts it on before the first paint. */
export const WORN_LOOK_KEY = 'blanklearn-look';
let worn: WornLook | null = null;

const paintBrowserBar = (theme: Theme) =>
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', worn?.[theme] ?? THEME_COLOR[theme]);

/** Puts a look on the page, or takes it off (null). `keep` also saves it for the next visit's first paint. */
export function wearLook(next: WornLook | null, keep = true): void {
  worn = next;
  let sheet = document.getElementById('look');
  if (next && !sheet) {
    sheet = document.head.appendChild(document.createElement('style'));
    sheet.id = 'look';
  }
  if (!next) sheet?.remove();
  else if (sheet && sheet.textContent !== next.css) sheet.textContent = next.css;
  paintBrowserBar(document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
  if (!keep) return;
  try {
    if (next) localStorage.setItem(WORN_LOOK_KEY, JSON.stringify(next));
    else localStorage.removeItem(WORN_LOOK_KEY);
  } catch {
    // Storage can be unavailable (private mode); the look still applies for this visit.
  }
}

/** Wears the saved look. Working out its colours is only loaded for those who chose one. */
export function useLook(look: Look | undefined): void {
  useEffect(() => {
    if (!look) return wearLook(null);
    let live = true;
    import('./look').then(
      ({ dress }) => live && wearLook(dress(look)),
      () => undefined // Offline before it was ever fetched: last visit's copy stays on.
    );
    return () => {
      live = false;
    };
  }, [look]);
}

/** The chosen appearance (system, dark or light), the theme it resolves to now, and setters. */
export function useTheme(): { appearance: Appearance; theme: Theme; setAppearance: (next: Appearance) => void; toggle: () => void } {
  const [appearance, setAppearanceState] = useState<Appearance>(loadAppearance);
  const systemLight = useMediaQuery('(prefers-color-scheme: light)');
  const theme: Theme = appearance === 'system' ? (systemLight ? 'light' : 'dark') : appearance;
  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = theme;
    paintBrowserBar(theme);
  }, [theme]);
  // Another tab's theme choice arrives as a storage event (native in localStorage mode, replayed by clientStorage in IndexedDB mode).
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === APPEARANCE_KEY || event.key === null) setAppearanceState(loadAppearance());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const setAppearance = useCallback((next: Appearance) => {
    setAppearanceState(next);
    saveAppearance(next);
  }, []);
  const toggle = useCallback(() => setAppearance(theme === 'dark' ? 'light' : 'dark'), [setAppearance, theme]);
  return { appearance, theme, setAppearance, toggle };
}

/** Whether a CSS media query matches, following changes (false where there's no matchMedia). */
export function useMediaQuery(query: string): boolean {
  const read = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
  const [matches, setMatches] = useState(read);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener?.('change', onChange);
    return () => list.removeEventListener?.('change', onChange);
  }, [query]);
  return matches;
}

/** The id for notes being opened, keeping the built-in sample on its reserved alias. */
export function idForSource(list: readonly RecentQuiz[], sourceMarkdown: string, preferredId?: string): string {
  if (preferredId) return setIdForSource(list, sourceMarkdown, preferredId);
  if (sourceMarkdown === SAMPLE_MARKDOWN) {
    const exact = list.find((row) => row.sourceMarkdown === SAMPLE_MARKDOWN)?.id;
    if (exact) return exact;
    // Once the sample itself was edited, its stable id belongs to those edited
    // notes; starting the sample again makes a fresh set rather than reverting them.
    return list.some((row) => row.id === SAMPLE_ID) ? setIdForSource(list, sourceMarkdown) : SAMPLE_ID;
  }
  return setIdForSource(list, sourceMarkdown);
}

/** The restored session's stable id, resolving a legacy link through the migrated library. */
export function restoredSetId(saved: NonNullable<ReturnType<typeof loadSession>>, recent: readonly RecentQuiz[]): string | null {
  if (!saved.generationInput) return null;
  if (saved.setId) return canonicalSetId(recent, saved.setId);
  return idForSource(recent, saved.generationInput.sourceMarkdown);
}

/**
 * The local day number, refreshed when midnight passes while the tab stays
 * open: a timer to the next midnight, plus a check on refocus (timers are
 * throttled in hidden tabs). Without it, Today, the streak and due counts
 * keep showing yesterday until the learner next interacts.
 */
export function useTodayNumber(): number {
  const [day, setDay] = useState(today);
  useEffect(() => {
    let timer: number | undefined;
    const check = () => {
      window.clearTimeout(timer);
      setDay(today());
      timer = window.setTimeout(check, msUntilNextDay() + 1000);
    };
    const onWake = () => check();
    timer = window.setTimeout(check, msUntilNextDay() + 1000);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, []);
  return day;
}

/**
 * API health (non-blocking indicator): probed once on load, again whenever
 * connectivity returns, and slowly while the server looks down.
 */
export function useApiOnline(): boolean | null {
  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
useEffect(() => {
  let cancelled = false;
  const probe = () => {
    fetchHealth()
      .then(() => {
        if (!cancelled) setApiOnline(true);
      })
      .catch(() => {
        if (!cancelled) setApiOnline(false);
      });
  };
  probe();
  const onOnline = () => probe();
  const onOffline = () => setApiOnline(false);
  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  return () => {
    cancelled = true;
    window.removeEventListener('online', onOnline);
    window.removeEventListener('offline', onOffline);
  };
}, []);

// While the server looks down, re-probe slowly — but only when there is
// a retry to run: no interval at all while it is up, and none firing in
// a hidden tab (becoming visible again re-probes at once). The probe on
// load and on 'online' above covers the healthy path.
useEffect(() => {
  if (apiOnline !== false) return;
  const probe = () => {
    if (document.visibilityState === 'hidden') return;
    fetchHealth()
      .then(() => setApiOnline(true))
      .catch(() => undefined);
  };
  const retry = window.setInterval(probe, 20000);
  const onVisible = () => probe();
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    window.clearInterval(retry);
    document.removeEventListener('visibilitychange', onVisible);
  };
}, [apiOnline]);
  return apiOnline;
}

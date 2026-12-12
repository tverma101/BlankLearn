import { createContext, useContext, useEffect, useState, type RefObject } from 'react';
import type { RecentQuiz } from '../../recent';
import type { SetProgress } from '../../studyStore';
import type { SlidesSpec } from '../../visuals/artifacts/design';

/** What a chat visual may read and do, given by the screen that shows the reply. */
export type VisualHost = {
  /** The learner's saved progress, for ```stats blocks. Left out where progress isn't shown. */
  data?: {
    sets: () => readonly RecentQuiz[];
    progress: (setId: string) => SetProgress;
    today: () => number;
  };
  /** Ask the AI a follow-up, e.g. to fix a chart that didn't draw. */
  onAsk?: (text: string) => void;
  /** Save a chat deck to the library as a presentation; returns its id, or null when nothing could be saved. Left out where the deck is already saved. */
  onSaveDeck?: (spec: SlidesSpec) => string | null;
};

export const VisualHostContext = createContext<VisualHost>({});

export const useVisualHost = () => useContext(VisualHostContext);

/** The Markdown being rendered, so a block can tell whether its fence is still being written. */
export type MarkdownSource = { text: string; live: boolean };
export const MarkdownSourceContext = createContext<MarkdownSource>({ text: '', live: false });

/** Changes whenever the app switches between light and dark, so drawings pick up the new colours. */
export function useThemeKey(): string {
  const read = () => (typeof document === 'undefined' ? '' : (document.documentElement.dataset.theme ?? ''));
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/** A CSS custom property from the app theme, with a fallback for tests. */
export function themeVar(name: string, fallback: string): string {
  if (typeof document === 'undefined' || typeof getComputedStyle === 'undefined') return fallback;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/** Series colours, in the order a chart uses them: the app's mode colours. */
export function seriesColors(): string[] {
  return [
    themeVar('--cobalt', '#2f6fff'),
    themeVar('--coral', '#ff6b4a'),
    themeVar('--mint', '#17d69e'),
    themeVar('--violet', '#a45bff'),
    themeVar('--amber', '#ffc81f'),
    themeVar('--lime', '#c6f135')
  ];
}

/** The width an element has to draw in, kept up to date as the panel resizes. */
export function useWidth(ref: RefObject<HTMLElement | null>, fallback = 360): number {
  const [width, setWidth] = useState(fallback);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 0) setWidth((prev) => (Math.abs(prev - w) >= 4 ? w : prev));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [ref]);
  return width;
}

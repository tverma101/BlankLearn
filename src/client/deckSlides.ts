/**
 * Pure slide-list operations for the deck editor: add, duplicate, delete,
 * move and patch, plus the caps a saved slide must fit. Nothing here knows
 * about React or storage; the editor keeps the working list and saves it.
 */

import { DECK_LAYOUTS, DECK_MAX_POINTS, DECK_SLIDE_CAPS, MAX_DECK_SLIDES, parseDeckSlide } from './decks';
import type { Layout, Slide } from './visuals/artifacts/design';

/** Every editable slide field; 'notes' is edited on all layouts and so is in no layout's list. */
export type SlideField = 'title' | 'subtitle' | 'points' | 'body' | 'visual' | 'quote' | 'by' | 'big' | 'notes';

/**
 * The fields each layout actually draws (see SlideFace in
 * components/visuals/artifacts/design.tsx). The editor shows only these,
 * plus speaker notes on every layout. Text in fields a layout hides stays
 * on the slide, so switching layouts back and forth loses nothing.
 */
export const SLIDE_LAYOUT_FIELDS: Record<Layout, readonly SlideField[]> = {
  title: ['title', 'subtitle'],
  section: ['title', 'subtitle'],
  points: ['title', 'subtitle', 'points', 'body'],
  split: ['title', 'subtitle', 'points', 'body', 'visual'],
  visual: ['title', 'subtitle', 'visual'],
  quote: ['title', 'quote', 'by', 'subtitle', 'points'],
  big: ['title', 'big', 'subtitle', 'points']
};

/** A fresh slide worth keeping: its title is shown text, so it survives a reload. */
export function blankSlide(): Slide {
  return { layout: 'points', title: 'New slide', subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '' };
}

export const cloneSlide = (slide: Slide): Slide => ({ ...slide, points: [...slide.points] });

const clampIndex = (index: number, length: number) => Math.max(0, Math.min(length, Math.round(index)));

/** Insert `slide` at `at` (clamped). Unchanged at the slide limit or when `at` is past the end + 1. */
export function insertSlide(slides: readonly Slide[], at: number, slide: Slide = blankSlide()): Slide[] {
  if (slides.length >= MAX_DECK_SLIDES) return [...slides];
  const next = [...slides];
  next.splice(clampIndex(at, next.length), 0, cloneSlide(slide));
  return next;
}

/** A copy of slide `index`, right after it. Unchanged when out of range or at the limit. */
export function duplicateSlide(slides: readonly Slide[], index: number): Slide[] {
  const slide = slides[index];
  if (!slide) return [...slides];
  return insertSlide(slides, index + 1, slide);
}

/** Remove slide `index`. The last remaining slide is never removed. */
export function deleteSlide(slides: readonly Slide[], index: number): Slide[] {
  if (slides.length <= 1 || index < 0 || index >= slides.length) return [...slides];
  return slides.filter((_, i) => i !== index);
}

/** Swap slide `index` with its neighbour in direction `dir` (-1 up, 1 down). Unchanged at either end. */
export function moveSlide(slides: readonly Slide[], index: number, dir: -1 | 1): Slide[] {
  const to = index + dir;
  if (index < 0 || index >= slides.length || to < 0 || to >= slides.length) return [...slides];
  const next = [...slides];
  const [moved] = next.splice(index, 1);
  next.splice(to, 0, moved!);
  return next;
}

/** Patch one slide, keeping every field the patch does not name (hidden layouts' text included). */
export function updateSlide(slides: readonly Slide[], index: number, patch: Partial<Slide>): Slide[] {
  return slides.map((s, i) => (i === index ? { ...s, ...patch, points: patch.points ? [...patch.points] : s.points } : s));
}

/**
 * One slide as it may be stored: the deck store's caps, points kept to the
 * first DECK_MAX_POINTS non-empty trimmed lines. An emptied slide gets a
 * stand-in title, because the store drops a slide that shows nothing on the
 * next load: its speaker notes would go with it, and a presentation with no
 * other slide would go entirely.
 */
export function normalizeSlide(slide: Slide): Slide {
  const caps = DECK_SLIDE_CAPS;
  const out: Slide = {
    layout: DECK_LAYOUTS.includes(slide.layout) ? slide.layout : 'points',
    title: slide.title.slice(0, caps.title).trim(),
    subtitle: slide.subtitle.slice(0, caps.subtitle).trim(),
    points: slide.points
      .map((p) => p.trim().slice(0, caps.point))
      .filter(Boolean)
      .slice(0, DECK_MAX_POINTS),
    body: slide.body.slice(0, caps.body),
    quote: slide.quote.slice(0, caps.quote).trim(),
    by: slide.by.slice(0, caps.by).trim(),
    big: slide.big.slice(0, caps.big).trim(),
    visual: slide.visual.slice(0, caps.visual),
    notes: slide.notes.slice(0, caps.notes)
  };
  return parseDeckSlide(out) ? out : { ...out, title: 'Untitled slide' };
}

export const normalizeSlides = (slides: readonly Slide[]): Slide[] => slides.map(normalizeSlide);

/** The name a slide goes by in lists: what it shows first, else its number (as the deck outline does). */
export function slideLabel(slide: Slide, index: number): string {
  return slide.title.trim() || slide.big.trim() || slide.quote.trim() || `Slide ${index + 1}`;
}

export const sameSlides = (a: readonly Slide[], b: readonly Slide[]): boolean => JSON.stringify(a) === JSON.stringify(b);

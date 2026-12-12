/**
 * Pure slide-list operations for the deck editor: add, duplicate, delete,
 * move and patch, plus the caps a saved slide must fit. Nothing here knows
 * about React or storage; the editor keeps the working list and saves it.
 */

import { DECK_LAYOUTS, DECK_MAX_POINTS, DECK_SLIDE_CAPS, MAX_DECK_SLIDES, parseDeckSlide } from './decks';
import { readSlide, type Layout, type Slide } from './visuals/artifacts/design';

/** A fresh slide: empty, so the editor shows its "type here" prompts. */
export function blankSlide(layout: Layout = 'points'): Slide {
  return { layout, title: '', subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '' };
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

/** Take slide `from` out and put it back as slide `to`. Unchanged when either is out of range. */
export function moveSlide(slides: readonly Slide[], from: number, to: number): Slide[] {
  if (!slides[from] || !slides[to]) return [...slides];
  const next = [...slides];
  const [moved] = next.splice(from, 1);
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

/**
 * One slide as the finished deck shows it, through the reader's own parser:
 * a layout its content can't fill, or a visual that can't be drawn, falls back
 * here exactly as it will there.
 */
export function shownSlide(slide: Slide, index: number): Slide {
  const stored = normalizeSlide(slide);
  return readSlide(stored, index === 0) ?? { ...stored, visual: '' };
}

/** The name a slide goes by in lists: what it shows first, or that it is still empty. */
export function slideLabel(slide: Slide): string {
  return slide.title.trim() || slide.big.trim() || slide.quote.trim() || slide.points.find((p) => p.trim())?.trim() || 'Empty slide';
}

export const sameSlides = (a: readonly Slide[], b: readonly Slide[]): boolean => JSON.stringify(a) === JSON.stringify(b);

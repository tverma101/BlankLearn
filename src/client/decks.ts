/**
 * Decks: slide presentations saved to the library, made by the learner's AI
 * (a chat deck's "Save to Library", or the create_presentation tool) and
 * edited by the learner. A deck is stored as the same slide data a
 * ```slides block draws, so it opens, presents and prints with that view.
 *
 * Kept free of the slide parser (visuals/artifacts/design.ts) so the main
 * bundle stays small: stored rows are checked field by field here, and
 * every deck is checked again by that parser when it is drawn.
 */

import { createCollection, newId } from './collection';
import { folderIdOf } from './folders';
import type { Layout, Slide, SlidesSpec, Theme } from './visuals/artifacts/design';

export const DECKS_KEY = 'blanklearn:decks:v1';
export const MAX_DECK_SLIDES = 30;

/** Same lists as visuals/artifacts/design.ts (a test keeps them equal). */
export const DECK_LAYOUTS: readonly Layout[] = ['title', 'section', 'points', 'split', 'visual', 'quote', 'big'];
export const DECK_THEMES: readonly Theme[] = ['auto', 'paper', 'night', 'ocean', 'sunset', 'forest', 'mono'];

export type Deck = {
  id: string;
  title: string;
  folderId: string | null;
  theme: Theme;
  slides: Slide[];
  createdAt: number;
  updatedAt: number;
};

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

/** Field caps, the same as the slide parser's. Editors reuse these rather than copying them. */
export const DECK_SLIDE_CAPS = { title: 140, subtitle: 240, point: 240, body: 600, quote: 400, by: 120, big: 24, visual: 6_200, notes: 1_500 } as const;
const CAPS = DECK_SLIDE_CAPS;
/** The most points one slide may draw, as the parser keeps them. */
export const DECK_MAX_POINTS = 8;

/** One stored slide, or null when it shows nothing. */
export function parseDeckSlide(value: unknown): Slide | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const slide: Slide = {
    layout: DECK_LAYOUTS.includes(v.layout as Layout) ? (v.layout as Layout) : 'points',
    title: text(v.title, CAPS.title).trim(),
    subtitle: text(v.subtitle, CAPS.subtitle).trim(),
    points: (Array.isArray(v.points) ? v.points : [])
      .filter((p): p is string => typeof p === 'string' && p.trim() !== '')
      .slice(0, DECK_MAX_POINTS)
      .map((p) => p.trim().slice(0, CAPS.point)),
    body: text(v.body, CAPS.body),
    quote: text(v.quote, CAPS.quote).trim(),
    by: text(v.by, CAPS.by).trim(),
    big: text(v.big, CAPS.big).trim(),
    visual: text(v.visual, CAPS.visual),
    notes: text(v.notes, CAPS.notes)
  };
  const { layout: _layout, notes: _notes, ...shown } = slide;
  return Object.values(shown).some((x) => (Array.isArray(x) ? x.length : x.trim())) ? slide : null;
}

export function parseDeck(value: unknown): Deck | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const id = folderIdOf(v.id);
  const slides = (Array.isArray(v.slides) ? v.slides : [])
    .slice(0, MAX_DECK_SLIDES)
    .map(parseDeckSlide)
    .filter((s): s is Slide => s !== null);
  if (!id || !slides.length) return null;
  return {
    id,
    title: text(v.title, CAPS.title).trim() || slides[0]!.title || 'Presentation',
    folderId: folderIdOf(v.folderId),
    theme: DECK_THEMES.includes(v.theme as Theme) ? (v.theme as Theme) : 'auto',
    slides,
    createdAt: num(v.createdAt),
    updatedAt: num(v.updatedAt)
  };
}

export const deckStore = createCollection<Deck>(DECKS_KEY, parseDeck);

/** Save a deck (already read by the slide parser); null when no slide is usable. */
export function createDeck(input: { spec: SlidesSpec; folderId?: string | null }): Deck | null {
  const now = Date.now();
  const deck = parseDeck({ ...input.spec, id: newId(now), folderId: input.folderId ?? null, createdAt: now, updatedAt: now });
  if (!deck) return null;
  deckStore.put(deck);
  return deck;
}

/** A new deck's name until its first slide has a title. */
export const UNTITLED_DECK = 'Untitled presentation';

/** A new blank presentation: one title slide, ready to edit. */
export function createBlankDeck(input: { folderId?: string | null } = {}): Deck | null {
  const now = Date.now();
  const deck = parseDeck({
    id: newId(now),
    title: UNTITLED_DECK,
    folderId: input.folderId ?? null,
    theme: 'auto',
    createdAt: now,
    updatedAt: now,
    slides: [{ layout: 'title', title: UNTITLED_DECK, subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '' }]
  });
  if (!deck) return null;
  deckStore.put(deck);
  return deck;
}

/** The deck as the JSON body of a ```slides block, for drawing it. */
export const deckSource = (deck: Pick<Deck, 'title' | 'theme' | 'slides'>): string =>
  JSON.stringify({ title: deck.title, theme: deck.theme, slides: deck.slides });

/** Every word a deck shows or says, for search and for the AI to read. */
export function deckText(deck: Pick<Deck, 'slides'>): string {
  return deck.slides
    .map((s) => [s.title, s.subtitle, s.big, s.quote, s.by, ...s.points, s.body, s.notes].filter(Boolean).join(' '))
    .join('\n');
}

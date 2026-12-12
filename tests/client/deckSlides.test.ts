// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  blankSlide,
  cloneSlide,
  deleteSlide,
  duplicateSlide,
  insertSlide,
  moveSlide,
  normalizeSlide,
  normalizeSlides,
  shownSlide,
  slideLabel,
  updateSlide
} from '../../src/client/deckSlides';
import { createBlankDeck, DECK_SLIDE_CAPS, deckStore, MAX_DECK_SLIDES, parseDeckSlide } from '../../src/client/decks';
import type { Slide } from '../../src/client/visuals/artifacts/design';

const slide = (overrides: Partial<Slide> = {}): Slide => ({
  layout: 'points',
  title: 'Title',
  subtitle: '',
  points: [],
  body: '',
  quote: '',
  by: '',
  big: '',
  visual: '',
  notes: '',
  ...overrides
});

const three = () => [slide({ title: 'One' }), slide({ title: 'Two' }), slide({ title: 'Three' })];

beforeEach(() => {
  localStorage.clear();
});

describe('slide list operations', () => {
  it('adds after the given slide and duplicates with its own points array', () => {
    const list = three();
    const added = insertSlide(list, 1, slide({ title: 'Inserted' }));
    expect(added.map((s) => s.title)).toEqual(['One', 'Inserted', 'Two', 'Three']);
    expect(list).toHaveLength(3);

    const source = [slide({ title: 'Copy me', points: ['a', 'b'] })];
    const dup = duplicateSlide(source, 0);
    expect(dup.map((s) => s.title)).toEqual(['Copy me', 'Copy me']);
    dup[1]!.points.push('c');
    expect(source[0]!.points).toEqual(['a', 'b']);
    expect(duplicateSlide(source, 9)).toEqual(source);
  });

  it('refuses to add or duplicate past the slide limit', () => {
    const full = Array.from({ length: MAX_DECK_SLIDES }, (_, i) => slide({ title: `S${i + 1}` }));
    expect(insertSlide(full, 3)).toHaveLength(MAX_DECK_SLIDES);
    expect(duplicateSlide(full, 0)).toHaveLength(MAX_DECK_SLIDES);
    expect(insertSlide(full.slice(0, MAX_DECK_SLIDES - 1), 0)).toHaveLength(MAX_DECK_SLIDES);
  });

  it('deletes a slide but never the last one', () => {
    expect(deleteSlide(three(), 1).map((s) => s.title)).toEqual(['One', 'Three']);
    const one = [slide()];
    expect(deleteSlide(one, 0)).toEqual(one);
    expect(deleteSlide(three(), 7)).toHaveLength(3);
  });

  it('moves a slide to any place, and stays put when there is nowhere to go', () => {
    const titles = (from: number, to: number) => moveSlide(three(), from, to).map((s) => s.title);
    expect(titles(1, 0)).toEqual(['Two', 'One', 'Three']);
    expect(titles(0, 2)).toEqual(['Two', 'Three', 'One']);
    expect(titles(0, -1)).toEqual(['One', 'Two', 'Three']);
    expect(titles(2, 3)).toEqual(['One', 'Two', 'Three']);
  });

  it('patches one slide and keeps fields its layout hides', () => {
    const list = [slide({ layout: 'points', title: 'T', points: ['keep me'], quote: 'hidden here' })];
    const switched = updateSlide(list, 0, { layout: 'big' });
    expect(switched[0]).toMatchObject({ layout: 'big', points: ['keep me'], quote: 'hidden here' });
    expect(list[0]!.layout).toBe('points');
  });

  it('names a slide by what it shows first', () => {
    expect(slideLabel(slide({ title: 'Named' }))).toBe('Named');
    expect(slideLabel(slide({ title: '', big: '42' }))).toBe('42');
    expect(slideLabel(slide({ title: '', quote: 'Words' }))).toBe('Words');
    expect(slideLabel(slide({ title: '', points: ['', 'A point'] }))).toBe('A point');
    expect(slideLabel(blankSlide())).toBe('Empty slide');
  });

  it('shows a slide as the reader will: no visual or layout it would drop', () => {
    const words = slide({ layout: 'visual', points: ['Still here'], visual: 'just words' });
    expect(shownSlide(words, 1)).toMatchObject({ layout: 'points', visual: '' });
    expect(shownSlide(slide({ layout: 'visual', title: '', visual: 'just words' }), 1).visual).toBe('');
  });
});

describe('slide caps', () => {
  it('normalizes a slide to the deck store caps', () => {
    const out = normalizeSlide(
      slide({
        title: `${'t'.repeat(200)} `,
        big: 'b'.repeat(60),
        points: ['  one  ', '', 'two', ...Array.from({ length: 10 }, (_, i) => `p${i}`)]
      })
    );
    expect(out.title).toHaveLength(DECK_SLIDE_CAPS.title);
    expect(out.big).toHaveLength(DECK_SLIDE_CAPS.big);
    expect(out.points[0]).toBe('one');
    expect(out.points).toHaveLength(8);
    expect(normalizeSlides([slide({ layout: 'weird' as Slide['layout'] })])[0]!.layout).toBe('points');
  });

  it('keeps an emptied slide, and its notes, through a reload', () => {
    const emptied = normalizeSlide(slide({ title: ' ', notes: 'Say this.' }));
    expect(parseDeckSlide(emptied)).toMatchObject({ title: 'Untitled slide', notes: 'Say this.' });
  });

  it('keeps a blank-deck slide and a fresh slide readable after a reload', () => {
    expect(parseDeckSlide(normalizeSlide(blankSlide()))).not.toBeNull();
    const deck = createBlankDeck();
    expect(deck?.slides).toHaveLength(1);
    expect(deck?.slides[0]).toMatchObject({ layout: 'title', title: 'Untitled presentation' });
    expect(deckStore.get(deck!.id)?.slides).toHaveLength(1);
    expect(cloneSlide(blankSlide()).points).toEqual([]);
  });
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { fsrsStateOf, type ReviewItem } from '../../src/core/review';
import { recordOutcomes } from '../../src/client/progress';
import { clearProgress, loadProgress, saveProgress, type SetProgress } from '../../src/client/studyStore';

const DAY = 20_000;
const SET_ID = 'fsrs-roundtrip';
const CARD_ID = 'card_aaaaaaaaaaaaaaaa';

const empty = (): SetProgress => ({
  starred: [],
  known: [],
  learning: [],
  mastery: {},
  testBest: null,
  matchBest: null,
  cardCount: null,
  edits: {},
  review: {},
  attempts: [],
});

describe('FSRS migration through the stored review surface', () => {
  afterEach(() => clearProgress(SET_ID));

  it('converts a saved Leitner box on load and keeps the FSRS state across a save/load round trip', () => {
    // A realistic pre-FSRS user: box 4, reviewed six times, one miss, due today.
    const legacy: ReviewItem = { box: 4, due: DAY, seen: 6, misses: 1 };
    const progress = { ...empty(), review: { [CARD_ID]: legacy } };
    expect(saveProgress(SET_ID, progress)).toBe(true);
    expect(localStorage.getItem(`blanklearn:set:v1:${SET_ID}`)).not.toContain('"fsrs"');

    const loaded = loadProgress(SET_ID);
    const before = loaded.review[CARD_ID]!;
    const migrated = fsrsStateOf(before);
    expect(before).toEqual(legacy);
    expect(migrated).toMatchObject({
      stability: 8.2956,
      difficulty: 5,
      due: DAY,
      lastReview: DAY - 8,
      reviews: 6,
      lapses: 1,
    });

    const after = recordOutcomes(loaded, [[CARD_ID, 'correct']], DAY);
    const scheduled = after.review[CARD_ID]!;
    const state = fsrsStateOf(scheduled)!;
    expect(scheduled).toMatchObject({ box: 5, due: state.due, seen: 7, misses: 1 });
    // FSRS extends the old eight-day box gap instead of resetting to it.
    expect(state.stability).toBeGreaterThan(8.2956);
    expect(scheduled.due).toBeGreaterThan(DAY + 8);
    expect(state.due).toBe(scheduled.due);

    expect(saveProgress(SET_ID, after)).toBe(true);
    expect(localStorage.getItem(`blanklearn:set:v1:${SET_ID}`)).toContain('"fsrs"');

    const reloaded = loadProgress(SET_ID);
    const restored = reloaded.review[CARD_ID]!;
    expect(restored).toEqual(scheduled);
    expect(fsrsStateOf(restored)).toEqual(state);
  });
});

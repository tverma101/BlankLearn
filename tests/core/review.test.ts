import { describe, expect, it } from 'vitest';
import { BOX_DAYS, dayNumber, isDue, scheduleReview, TOP_BOX } from '../../src/core/review';

const DAY = 20_000;

describe('scheduleReview (Leitner boxes)', () => {
  it('moves a card up one box per correct recall, with growing gaps, capped at the top box', () => {
    let item = scheduleReview(undefined, 'correct', DAY);
    expect(item).toEqual({ box: 1, due: DAY + 1, seen: 1, misses: 0 });
    for (let box = 2; box <= TOP_BOX + 1; box += 1) item = scheduleReview(item, 'correct', DAY);
    expect(item.box).toBe(TOP_BOX);
    expect(item.due).toBe(DAY + BOX_DAYS[TOP_BOX - 1]);
    expect(item.seen).toBe(TOP_BOX + 1);
  });

  it('sends a missed card back to box 1, due tomorrow, and counts the miss', () => {
    const high = { box: 4 as const, due: DAY, seen: 6, misses: 0 };
    expect(scheduleReview(high, 'missed', DAY)).toEqual({ box: 1, due: DAY + 1, seen: 7, misses: 1 });
    expect(scheduleReview(high, 'self-learning', DAY)).toEqual({ box: 1, due: DAY + 1, seen: 7, misses: 1 });
  });

  it('lets a flashcard "know" lift a card only to box 2, and never pull it down', () => {
    const fresh = scheduleReview(undefined, 'self-known', DAY);
    expect(fresh.box).toBe(1);
    expect(scheduleReview(fresh, 'self-known', DAY).box).toBe(2);
    expect(scheduleReview({ box: 2, due: DAY, seen: 2, misses: 0 }, 'self-known', DAY).box).toBe(2);
    const typed = { box: 4 as const, due: DAY, seen: 5, misses: 0 };
    expect(scheduleReview(typed, 'self-known', DAY)).toMatchObject({ box: 4, due: DAY + BOX_DAYS[3] });
  });

  it('is pure: the same item, outcome and day give the same result', () => {
    const item = { box: 3 as const, due: DAY - 2, seen: 3, misses: 1 };
    expect(scheduleReview(item, 'correct', DAY)).toEqual(scheduleReview(item, 'correct', DAY));
    expect(item).toEqual({ box: 3, due: DAY - 2, seen: 3, misses: 1 });
  });
});

describe('isDue and dayNumber', () => {
  it('treats due on or before today as due', () => {
    expect(isDue({ box: 1, due: DAY, seen: 1, misses: 0 }, DAY)).toBe(true);
    expect(isDue({ box: 1, due: DAY + 1, seen: 1, misses: 0 }, DAY)).toBe(false);
  });

  it('counts local days from the timezone offset', () => {
    const utcMidnight = Date.UTC(2026, 11, 7);
    expect(dayNumber(utcMidnight, 0)).toBe(utcMidnight / 86_400_000);
    // 00:30 UTC is still the previous day five hours west (offset +300).
    expect(dayNumber(utcMidnight + 30 * 60_000, 300)).toBe(utcMidnight / 86_400_000 - 1);
  });
});

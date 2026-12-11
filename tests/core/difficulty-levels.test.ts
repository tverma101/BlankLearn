import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateCloze } from '../../src/core/generate.js';
import { generateClozeInternal } from '../../src/core/generate.js';
import { createAnswerVisibility } from '../../src/core/leaks.js';
import { difficultyLevelFor, resolveDifficulty } from '../../src/core/difficulty.js';
import { difficultyKeepCount } from '../../src/core/selection-policy.js';
import type { DifficultyLevel } from '../../src/core/types.js';

/** Representative slider inside each named level (ENG-7). */
const LEVEL_REPS: ReadonlyArray<{ level: DifficultyLevel; slider: number }> = [
  { level: 'gentle', slider: 12 },
  { level: 'focused', slider: 35 },
  { level: 'demanding', slider: 60 },
  { level: 'expert', slider: 90 },
];

const FIXTURES_DIR = new URL('../quality/fixtures', import.meta.url).pathname;
const FIXTURE_IDS = readdirSync(FIXTURES_DIR)
  .filter((name) => name.endsWith('.md'))
  .sort()
  .map((name) => name.slice(0, -3));

function fixture(id: string): string {
  return readFileSync(join(FIXTURES_DIR, `${id}.md`), 'utf8');
}

function blankKeys(source: string, difficulty: number): string[] {
  return generateCloze({ sourceMarkdown: source, difficulty }).blanks.map(
    (blank) => `${blank.range.start}:${blank.range.end}:${source.slice(blank.range.start, blank.range.end)}`,
  );
}

describe('named difficulty levels (ENG-7)', () => {
  it('resolves the four level bands and their kind gates', () => {
    expect(difficultyLevelFor(0)).toBe('gentle');
    expect(difficultyLevelFor(24)).toBe('gentle');
    expect(difficultyLevelFor(25)).toBe('focused');
    expect(difficultyLevelFor(44)).toBe('focused');
    expect(difficultyLevelFor(45)).toBe('demanding');
    expect(difficultyLevelFor(74)).toBe('demanding');
    expect(difficultyLevelFor(75)).toBe('expert');
    expect(difficultyLevelFor(100)).toBe('expert');

    // Gentle: single words, first-letter hints, never above 5 blanks/100w.
    for (let slider = 0; slider < 25; slider += 1) {
      const resolved = resolveDifficulty(slider);
      expect(resolved.level).toBe('gentle');
      expect(resolved.phraseMaxWords).toBe(1);
      expect(resolved.hintLevel).toBe('first-and-length');
      expect(resolved.includeNumbers).toBe(false);
      expect(resolved.includeMathExpressions).toBe(false);
      expect(resolved.blanksPer100Words).toBeLessThanOrEqual(5);
    }
    // Focused: phrases and definitions, length hints, still no numbers/math.
    for (const slider of [25, 35, 44]) {
      const resolved = resolveDifficulty(slider);
      expect(resolved.level).toBe('focused');
      expect(resolved.hintLevel).toBe('length');
      expect(resolved.includeNumbers).toBe(false);
      expect(resolved.includeMathExpressions).toBe(false);
    }
    // Demanding: numbers join, hints stay.
    for (const slider of [45, 60, 74]) {
      const resolved = resolveDifficulty(slider);
      expect(resolved.level).toBe('demanding');
      expect(resolved.includeNumbers).toBe(true);
      expect(resolved.includeMathExpressions).toBe(false);
      expect(resolved.hintLevel).toBe('length');
    }
    // Expert: math joins, supporting terms score floor drops, no hints.
    for (const slider of [75, 90, 100]) {
      const resolved = resolveDifficulty(slider);
      expect(resolved.level).toBe('expert');
      expect(resolved.includeNumbers).toBe(true);
      expect(resolved.includeMathExpressions).toBe(true);
      expect(resolved.hintLevel).toBe('none');
    }
    // An explicit math option still wins over the level gate.
    expect(resolveDifficulty(25, { includeMathExpressions: true }).includeMathExpressions).toBe(true);
  });

  it('keeps the pool share monotonic in the slider (ENG-1)', () => {
    for (const pool of [1, 2, 6, 7, 8, 9, 10, 40]) {
      let previous = 0;
      for (let slider = 0; slider <= 100; slider += 1) {
        const keep = difficultyKeepCount(pool, slider);
        expect(keep, `pool ${pool} slider ${slider}`).toBeGreaterThanOrEqual(previous);
        previous = keep;
      }
      expect(difficultyKeepCount(pool, 100)).toBe(pool);
    }
  });

  it('gives every fixture a different blank set at every named level', () => {
    for (const id of FIXTURE_IDS) {
      const source = fixture(id);
      const byLevel = LEVEL_REPS.map(({ level, slider }) => {
        const response = generateCloze({ sourceMarkdown: source, difficulty: slider });
        expect(response.difficulty.level, `${id} @${slider}`).toBe(level);
        return response.blanks.map((blank) => `${blank.range.start}:${blank.range.end}`);
      });
      let previousCount = -1;
      for (let i = 0; i < byLevel.length; i += 1) {
        const current = byLevel[i] as string[];
        expect(current.length, `${id} count`).toBeGreaterThanOrEqual(previousCount);
        previousCount = current.length;
        if (i === 0) continue;
        const previous = new Set(byLevel[i - 1]);
        const sameSet =
          previous.size === current.length && current.every((key) => previous.has(key));
        expect(sameSet, `${id}: ${LEVEL_REPS[i - 1]?.level} then ${LEVEL_REPS[i]?.level}`).toBe(false);
      }
    }
  });

  it('keeps Gentle within 5 blanks per 100 words with no visible answers and first-letter hints', () => {
    for (const id of FIXTURE_IDS) {
      const source = fixture(id);
      const words = source.match(/\S+/g)?.length ?? 0;
      for (const slider of [12, 15, 24]) {
        const response = generateCloze({ sourceMarkdown: source, difficulty: slider });
        expect(response.difficulty.level).toBe('gentle');
        expect(response.blanks.length, `${id} gentle blanks @${slider}`).toBeGreaterThan(0);
        expect(response.blanks.length * 100).toBeLessThanOrEqual(5 * words);
        for (const blank of response.blanks) {
          expect(blank.hint.firstLetter, `${id} gentle hint`).toBeTruthy();
        }
        const visibility = createAnswerVisibility(source);
        const leaked = visibility.leakedKeys(
          response.blanks.map((blank) => {
            const surface = source.slice(blank.range.start, blank.range.end);
            return { key: surface.toLowerCase(), surface, range: blank.range };
          }),
        );
        expect(leaked.size, `${id} gentle visible answers`).toBe(0);
      }
    }
  });

  it('removes hints at Expert', () => {
    for (const id of FIXTURE_IDS) {
      const response = generateCloze({ sourceMarkdown: fixture(id), difficulty: 90 });
      expect(response.difficulty.level).toBe('expert');
      for (const blank of response.blanks) {
        expect(blank.hint).not.toHaveProperty('firstLetter');
      }
    }
  });

  it('surfaces TARGET_CLAMPED when the Expert pool is exhausted instead of repeating silently', () => {
    for (const id of FIXTURE_IDS) {
      const source = fixture(id);
      const response = generateCloze({ sourceMarkdown: source, difficulty: 90 });
      const clamped = response.warnings.find((warning) => warning.code === 'TARGET_CLAMPED');
      expect(clamped, `${id} expert warning`).toBeTruthy();
      // The warning carries counts only, never an answer surface.
      for (const blank of response.blanks) {
        const surface = source.slice(blank.range.start, blank.range.end);
        if (surface.length >= 4) expect(clamped?.message).not.toContain(surface);
      }
    }
  });

  it('gates numbers to Demanding and math to Expert on crafted sources', () => {
    const fraction = 'The reaction uses 1/2 mole of carbon at 300 degrees in the sealed chamber.';
    const kindsAt = (source: string, difficulty: number) =>
      generateClozeInternal({ sourceMarkdown: source, difficulty }).blanks.map((b) => b.kind);
    expect(kindsAt(fraction, 35)).not.toContain('number');
    expect(kindsAt(fraction, 35)).not.toContain('unit');
    expect(kindsAt(fraction, 60)).toContain('number');
    expect(kindsAt(fraction, 60)).toContain('unit');

    const math = 'The derivative of $f(x)=x^2$ is $2x$.';
    expect(kindsAt(math, 60)).not.toContain('math');
    expect(kindsAt(math, 90)).toContain('math');
  });

  it('resolves the Spanish fixture plateau flagged in the issue', () => {
    const source = fixture('spanish-preterite');
    // The issue measured zero blanks at difficulty 25 and a plateau of 4 at
    // 75/100. The pool-share ramp and definition seeds now yield blanks at
    // 25, Gentle keeps the highest-priority card subjects instead of producing
    // an empty exercise, and each named level adds coverage up to the six-term
    // safe pool.
    expect(blankKeys(source, 25).length).toBeGreaterThan(0);
    const counts = LEVEL_REPS.map(({ slider }) => blankKeys(source, slider).length);
    expect(counts).toEqual([2, 4, 5, 6]);
  });
});

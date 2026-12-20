// @vitest-environment jsdom
import { cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import { clientStorage } from '../../src/client/clientStorage';
import { gameModesReady, memoryEligible, modeShortfall } from '../../src/client/games';
import { mergeProgress, progressFrom, type SetProgress } from '../../src/client/studyStore';
import { assembleEligible } from '../../src/client/assemble';
import { crosswordEligible } from '../../src/client/crossword';

const WORDS = ['Mercury', 'Venus', 'Earth', 'Mars', 'Jupiter', 'Saturn'];

function makeCards(count: number): StudyCard[] {
  return WORDS.slice(0, count).map((term, i) => ({
    id: `card_${String(i + 1).padStart(16, '0')}`,
    kind: 'definition',
    term,
    definition: `Definition of ${term}`,
    context: '',
    line: i + 1
  }));
}

const CARDS = makeCards(5);

afterEach(() => {
  cleanup();
  clientStorage.removeItem('blanklearn:game-settings:v1');
});

describe('stored game progress', () => {
  it('keeps retired arcade/blocks bests and attempts, drops malformed ones, and merges by max', () => {
    const id = CARDS[0]!.id;
    const restored = progressFrom({
      arcadeBest: 120,
      blocksBest: 'lots',
      attempts: [
        { at: 1, mode: 'arcade', correct: 3, total: 4, missed: [id] },
        { at: 2, mode: 'blocks', correct: 4, total: 4, missed: [] },
        { at: 3, mode: 'nope', correct: 1, total: 1, missed: [] }
      ]
    });
    expect(restored.arcadeBest).toBe(120);
    expect(restored.blocksBest).toBeUndefined();
    expect(restored.attempts.map((a) => a.mode)).toEqual(['arcade', 'blocks']);

    const current: SetProgress = { ...progressFrom({}), arcadeBest: 200, blocksBest: 30 };
    const merged = mergeProgress(current, restored);
    expect(merged.arcadeBest).toBe(200);
    expect(merged.blocksBest).toBe(30);
  });
});

describe('per-mode minimums (modeShortfall)', () => {
  const pair = (term: string, definition: string) => ({ term, definition });
  const two = [pair('Cat', 'a pet'), pair('Dog', 'loyal animal')];
  const three = [...two, pair('Fish', 'swims')];
  const four = [...three, pair('Bird', 'flies')];

  it('agrees with the screens on case twins and on terms that cannot cross', () => {
    // True or false also needs four cards once case twins fold together.
    const twins = [pair('Atom', 'unit one'), pair('atom', 'unit two'), pair('Cell', 'unit three'), pair('cell', 'unit four')];
    expect(modeShortfall('truefalse', twins)).toBe('True or false needs 4 cards with different terms and definitions; this set has 2');
    // Match deals raw-distinct pairs, so case twins still make a board.
    expect(modeShortfall('match', [pair('Atom', 'unit one'), pair('atom', 'unit two')])).toBeNull();
    // Crossword: three usable terms that share no letters never form a grid.
    expect(modeShortfall('crossword', [pair('abc', 'first'), pair('def', 'second'), pair('ghi', 'third')])).toMatch(/share letters/);
    expect(modeShortfall('crossword', [pair('stone', 'rock'), pair('notes', 'jottings'), pair('tones', 'sounds')])).toBeNull();
  });

  it('match needs 2 distinct pairs, and 3 to play with the tiles face down', () => {
    expect(modeShortfall('match', [pair('Cat', 'a pet')])).toBe('Match needs 2 pairs with different terms and definitions; this set has 1');
    expect(modeShortfall('match', two)).toBeNull();
    const asCards = (pairs: ReturnType<typeof pair>[]): StudyCard[] =>
      pairs.map((p, i) => ({ id: `s${i}`, kind: 'definition', term: p.term, definition: p.definition, context: '', line: i + 1 }));
    expect(memoryEligible(asCards(two))).toBe(false);
    expect(memoryEligible(asCards(three))).toBe(true);
    // Duplicate-heavy sets count less: cards sharing a term or a definition
    // collapse to the usable pairs the deal would keep.
    expect(memoryEligible(asCards([pair('A', 'x'), pair('B', 'x'), pair('C', 'y')]))).toBe(false);
  });

  it('truefalse needs a full gameEligible round of 4', () => {
    expect(modeShortfall('truefalse', three)).toBe('True or false needs 4 cards with different terms and definitions; this set has 3');
    expect(modeShortfall('truefalse', four)).toBeNull();
    const sharedDefs = [pair('A', 'x'), pair('B', 'x'), pair('C', 'x'), pair('D', 'x')];
    expect(modeShortfall('truefalse', sharedDefs)).toBe('True or false needs 4 cards with different terms and definitions; this set has 1');
  });

  it('assemble needs 3 different cards', () => {
    expect(modeShortfall('assemble', two)).toBe('Assemble needs 3 different cards; this set has 2');
    expect(modeShortfall('assemble', [...two, pair('Cat', 'a pet')])).toBe('Assemble needs 3 different cards; this set has 2');
    expect(modeShortfall('assemble', three)).toBeNull();
  });

  it('crossword needs 3 terms of 2-15 letters after removing spaces, hyphens and apostrophes', () => {
    const ok = [pair('ice cap', 'frozen'), pair('well-known', 'famous'), pair("o'clock", 'time')];
    expect(modeShortfall('crossword', ok)).toBeNull();
    expect(modeShortfall('crossword', two)).toBe(
      'Crossword needs 3 terms of 2-15 letters (letters only; spaces, hyphens and apostrophes are removed); this set has 2'
    );
    // Too long, too short and non-letter terms do not count.
    const bad = [pair('a', 'one'), pair('abcdefghijklmnop', 'long'), pair('H2O', 'water'), pair('Cat', 'pet')];
    expect(modeShortfall('crossword', bad)).toContain('this set has 1');
    // The same word twice is one crossword term.
    expect(modeShortfall('crossword', [pair('Cat', 'pet'), pair('cat', 'animal'), pair('Dog', 'loyal')])).toContain('this set has 2');
  });

  it('assemble shortfall agrees with assembleEligible for blank definitions (F8 regression)', () => {
    const pairs = [pair('Alpha', ''), pair('Beta', ''), pair('Gamma', '')];
    const study: StudyCard[] = pairs.map((p, i) => ({ id: `s${i}`, kind: 'definition', term: p.term, definition: p.definition, context: '', line: i + 1 }));
    expect(assembleEligible(study)).toBe(false);
    expect(modeShortfall('assemble', pairs)).not.toBeNull();
    expect(modeShortfall('assemble', pairs)).toContain('Assemble');
  });

  it('crossword shortfall agrees with crosswordEligible for accent-only duplicates (F8 regression)', () => {
    const pairs = [pair('caf\u00e9', 'One'), pair('cafe', 'Two'), pair('dog', 'Three')];
    const study: StudyCard[] = pairs.map((p, i) => ({ id: `s${i}`, kind: 'definition', term: p.term, definition: p.definition, context: '', line: i + 1 }));
    expect(crosswordEligible(study)).toBe(false);
    expect(modeShortfall('crossword', pairs)).not.toBeNull();
    expect(modeShortfall('crossword', pairs)).toContain('Crossword');
  });

  it('ungated modes always open, and gameModesReady lists only ready games', () => {
    for (const mode of ['blanks', 'flashcards', 'learn', 'test', 'recall'] as const) expect(modeShortfall(mode, [])).toBeNull();
    expect(gameModesReady(two)).toEqual(['match']);
    expect(gameModesReady(four)).toEqual(expect.arrayContaining(['match', 'truefalse', 'assemble']));
    expect(gameModesReady(four)).toContain('crossword');
    expect(gameModesReady([])).toEqual([]);
  });
});

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import {
  MEMORY_DEFAULT_PAIRS,
  MEMORY_MAX_PAIRS,
  MEMORY_MIN_PAIRS,
  dealMemory,
  distinctMemoryCards,
  isMemoryMatch,
  memoryEligible,
  type MemoryTile
} from '../../src/client/games';
import { mergeProgress, progressFrom, type SetProgress } from '../../src/client/studyStore';
import { useGameSettings } from '../../src/client/gameShared';
import { clientStorage } from '../../src/client/clientStorage';
import Memory from '../../src/client/components/Memory';

/** A seeded random, so deals are exact in tests (the helper games.test.tsx uses). */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const card = (id: string, term: string, definition: string): StudyCard => ({
  id,
  kind: 'definition',
  term,
  definition,
  context: '',
  line: 1
});

const threeCards = [card('a', 'Alpha', 'first letter'), card('b', 'Beta', 'second letter'), card('c', 'Gamma', 'third letter')];
const eightCards = Array.from({ length: 8 }, (_, i) => card(`c${i}`, `Term ${i + 1}`, `Definition ${i + 1}`));
const tenCards = [...eightCards, card('c8', 'Term 9', 'Definition 9'), card('c9', 'Term 10', 'Definition 10')];

describe('distinctMemoryCards and memoryEligible', () => {
  it('keeps one card per term and per definition', () => {
    const cards = [card('a', 't1', 'd1'), card('b', 't1', 'd2'), card('c', 't2', 'd1'), card('d', 't3', 'd3')];
    expect(distinctMemoryCards(cards).map((c) => c.id)).toEqual(['a', 'd']);
  });

  it('needs at least three usable pairs', () => {
    expect(memoryEligible(threeCards)).toBe(true);
    expect(memoryEligible(threeCards.slice(0, 2))).toBe(false);
    expect(memoryEligible([card('a', 't', 'd'), card('b', 't', 'e'), card('c', 'u', 'd')])).toBe(false);
    expect(MEMORY_MIN_PAIRS).toBe(3);
  });
});

describe('dealMemory', () => {
  it('deals the default six pairs, each card once per side', () => {
    const tiles = dealMemory(tenCards, mulberry32(42));
    expect(tiles).toHaveLength(MEMORY_DEFAULT_PAIRS * 2);
    for (const c of tenCards) {
      const mine = tiles.filter((t) => t.cardId === c.id);
      if (mine.length === 0) continue;
      expect(mine).toHaveLength(2);
      expect(mine.find((t) => t.side === 'term')?.text).toBe(c.term);
      expect(mine.find((t) => t.side === 'definition')?.text).toBe(c.definition);
    }
    expect(new Set(tiles.filter((t) => t.side === 'term').map((t) => t.text)).size).toBe(MEMORY_DEFAULT_PAIRS);
    expect(new Set(tiles.filter((t) => t.side === 'definition').map((t) => t.text)).size).toBe(MEMORY_DEFAULT_PAIRS);
  });

  it('is deterministic for a seeded random', () => {
    const first = dealMemory(tenCards, mulberry32(7), MEMORY_MAX_PAIRS);
    const second = dealMemory(tenCards, mulberry32(7), MEMORY_MAX_PAIRS);
    expect(first.map((t) => t.key)).toEqual(second.map((t) => t.key));
    expect(first).toHaveLength(MEMORY_MAX_PAIRS * 2);
  });

  it('clamps the deal to the usable cards and to the request', () => {
    expect(dealMemory(threeCards, mulberry32(1), MEMORY_MAX_PAIRS)).toHaveLength(6);
    expect(dealMemory(tenCards, mulberry32(1), 0)).toEqual([]);
    const dupHeavy = [card('a', 'same', 'd1'), card('b', 'same', 'd2'), card('c', 't3', 'd3'), card('d', 't4', 'd4'), card('e', 't5', 'd5')];
    const tiles = dealMemory(dupHeavy, mulberry32(3), MEMORY_MAX_PAIRS);
    expect(new Set(tiles.filter((t) => t.side === 'term').map((t) => t.text)).size).toBe(tiles.length / 2);
  });
});

describe('isMemoryMatch', () => {
  const termTile: MemoryTile = { key: 'a:t', cardId: 'a', side: 'term', text: 'Alpha' };
  const defTile: MemoryTile = { key: 'a:d', cardId: 'a', side: 'definition', text: 'first letter' };
  const otherTile: MemoryTile = { key: 'b:t', cardId: 'b', side: 'term', text: 'Beta' };

  it('matches the two sides of one card, and nothing else', () => {
    expect(isMemoryMatch(termTile, defTile)).toBe(true);
    expect(isMemoryMatch(defTile, termTile)).toBe(true);
    expect(isMemoryMatch(termTile, otherTile)).toBe(false);
    expect(isMemoryMatch(termTile, termTile)).toBe(false);
  });
});

describe('memoryBest storage', () => {
  it('parses a stored best time and drops malformed ones', () => {
    expect(progressFrom({ memoryBest: 42 }).memoryBest).toBe(42);
    expect(progressFrom({ memoryBest: 'fast' }).memoryBest).toBeUndefined();
    expect(progressFrom({}).memoryBest).toBeUndefined();
  });

  it('merges backups by the faster time, staying absent when neither has one', () => {
    const base = (over: Partial<SetProgress>): SetProgress => ({ ...progressFrom({}), ...over });
    expect(mergeProgress(base({ memoryBest: 80 }), base({ memoryBest: 40 })).memoryBest).toBe(40);
    expect(mergeProgress(base({}), base({ memoryBest: 33 })).memoryBest).toBe(33);
    expect('memoryBest' in mergeProgress(base({}), base({}))).toBe(false);
  });
});

const tileEls = () => [...document.querySelectorAll<HTMLButtonElement>('.memory-tile')];
const mateOf = (el: HTMLButtonElement) => tileEls().find((t) => t !== el && t.dataset.cardId === el.dataset.cardId) as HTMLButtonElement;
const strangerOf = (el: HTMLButtonElement) => tileEls().find((t) => t.dataset.cardId !== el.dataset.cardId) as HTMLButtonElement;
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const startGame = () => fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
/** Flip every remaining pair from the live board until the finish panel replaces it. */
const playAllPairs = () => {
  for (let guard = 0; guard < 24; guard++) {
    const open = tileEls().find((t) => !t.getAttribute('aria-label')?.includes('matched'));
    if (!open) return;
    fireEvent.click(open);
    fireEvent.click(mateOf(open));
  }
};

const gameSettingsKey = 'blanklearn:game-settings:v1';
const legacyCalmKey = 'blanklearn:calm-mode:v1';

describe('Memory timer settings', () => {
  afterEach(() => {
    cleanup();
    clientStorage.removeItem(gameSettingsKey);
    clientStorage.removeItem(legacyCalmKey);
  });
  it.each([['off', true], ['on', false], [null, false]] as const)('upgrades %s without changing fresh defaults', (legacy, timer) => {
    if (legacy !== null) clientStorage.setItem(legacyCalmKey, legacy);
    expect(renderHook(() => useGameSettings()).result.current[0].timer).toBe(timer);
  });
  it.each([['off', false], ['on', true]] as const)('keeps the new explicit timer choice over legacy %s', (legacy, timer) => {
    clientStorage.setItem(legacyCalmKey, legacy);
    clientStorage.setItem(gameSettingsKey, JSON.stringify({ timer }));
    expect(renderHook(() => useGameSettings()).result.current[0].timer).toBe(timer);
  });
});

describe('Memory component', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    cleanup();
    clientStorage.removeItem(gameSettingsKey);
    vi.useRealTimers();
  });

  it('flips a matching pair face up as matched and counts one move', () => {
    render(<Memory cards={threeCards} best={null} onFinish={vi.fn()} random={mulberry32(11)} />);
    startGame();
    const tiles = tileEls();
    expect(tiles).toHaveLength(6);
    // Face-down tiles never announce their text.
    for (const tile of tiles) expect(tile.getAttribute('aria-label')).toMatch(/face down/);
    expect(tiles[0].getAttribute('aria-label')).not.toMatch(/Alpha|Beta|Gamma|letter/);

    fireEvent.click(tiles[0]);
    expect(tiles[0].classList.contains('is-flipped')).toBe(true);
    expect(tiles[0].getAttribute('aria-label')).toMatch(/Card 1, (Term|Definition): /);
    expect(tiles[1].getAttribute('aria-label')).toMatch(/face down/);

    fireEvent.click(mateOf(tiles[0]));
    expect(tiles[0].getAttribute('aria-label')).toMatch(/, matched$/);
    expect(mateOf(tiles[0]).getAttribute('aria-label')).toMatch(/, matched$/);
    expect(screen.getByText('Match!')).toBeTruthy();
    expect(screen.getByText(/1 \/ 3 pairs · 1 move$/)).toBeTruthy();
  });

  it('flips a wrong pair back after the pause, and a click ends the pause early', () => {
    render(<Memory cards={threeCards} best={null} onFinish={vi.fn()} random={mulberry32(5)} />);
    startGame();
    const first = tileEls()[0];
    const stranger = strangerOf(first);
    const third = tileEls().find((t) => t !== first && t !== stranger) as HTMLButtonElement;

    fireEvent.click(first);
    fireEvent.click(stranger);
    expect(screen.getByText('Not a match')).toBeTruthy();
    expect(first.classList.contains('is-wrong')).toBe(true);
    expect(screen.getByText(/0 \/ 3 pairs · 1 move$/)).toBeTruthy();

    // A click during the pause flips the wrong pair back and flips nothing else.
    fireEvent.click(third);
    expect(first.getAttribute('aria-label')).toMatch(/face down/);
    expect(stranger.getAttribute('aria-label')).toMatch(/face down/);
    expect(third.getAttribute('aria-label')).toMatch(/face down/);

    // The timer flips a wrong pair back when nobody clicks.
    fireEvent.click(first);
    fireEvent.click(strangerOf(first));
    expect(first.classList.contains('is-flipped')).toBe(true);
    advance(900);
    expect(first.getAttribute('aria-label')).toMatch(/face down/);
    expect(screen.getByText(/0 \/ 3 pairs · 2 moves$/)).toBeTruthy();
  });

  it('ends the flip-back pause on any tile click, even a matched one', () => {
    render(<Memory cards={threeCards} best={null} onFinish={vi.fn()} random={mulberry32(37)} />);
    startGame();
    const first = tileEls()[0];
    fireEvent.click(first);
    fireEvent.click(mateOf(first));
    const loose = tileEls().find((t) => !t.getAttribute('aria-label')?.includes('matched')) as HTMLButtonElement;
    const stranger = tileEls().find(
      (t) => t.dataset.cardId !== loose.dataset.cardId && !t.getAttribute('aria-label')?.includes('matched')
    ) as HTMLButtonElement;
    fireEvent.click(loose);
    fireEvent.click(stranger);
    expect(loose.classList.contains('is-wrong')).toBe(true);
    const matchedTile = tileEls().find((t) => t.getAttribute('aria-label')?.includes('matched')) as HTMLButtonElement;
    fireEvent.click(matchedTile);
    expect(loose.getAttribute('aria-label')).toMatch(/face down/);
    expect(stranger.getAttribute('aria-label')).toMatch(/face down/);
    expect(matchedTile.getAttribute('aria-label')).toMatch(/matched$/);
  });

  it('leaves the one face-up tile up when clicked again', () => {
    render(<Memory cards={threeCards} best={null} onFinish={vi.fn()} random={mulberry32(9)} />);
    startGame();
    const first = tileEls()[0];
    fireEvent.click(first);
    fireEvent.click(first);
    expect(first.classList.contains('is-flipped')).toBe(true);
    expect(first.getAttribute('aria-label')).not.toMatch(/matched/);
    expect(screen.getByText(/0 \/ 3 pairs · 0 moves$/)).toBeTruthy();
  });

  it('naturally reveals one board definition without flipping or matching it', () => {
    render(<Memory cards={threeCards} best={null} onFinish={vi.fn()} random={mulberry32(11)} />);
    startGame();
    const previews = () => tileEls().filter((tile) => tile.classList.contains('has-preview'));
    advance(14_900);
    expect(previews()).toHaveLength(0);
    advance(100);
    expect(previews()).toHaveLength(1);
    const tile = previews()[0]!;
    expect(tile.dataset.side).toBe('definition');
    const dealt = threeCards.find((card) => card.id === tile.dataset.cardId)!;
    expect(tile.querySelector('.memory-back')?.textContent).toContain(dealt.definition);
    expect(tile.getAttribute('aria-label')).toContain(`face down, definition preview: ${dealt.definition}`);
    expect(tile.classList.contains('is-flipped')).toBe(false);
    expect(mateOf(tile).getAttribute('aria-label')).not.toContain(dealt.term);
    expect(screen.getByText(/0 \/ 3 pairs · 0 moves$/)).toBeTruthy();
    advance(20_000);
    expect(previews()).toEqual([tile]);
    fireEvent.click(tile);
    fireEvent.click(mateOf(tile));
    expect(previews()).toHaveLength(0);
    expect(screen.getByText(/1 \/ 3 pairs · 1 move$/)).toBeTruthy();
    playAllPairs();
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    expect(previews()).toHaveLength(0);
  });

  it('waits until a turn ends, then spaces and caps larger board previews', () => {
    render(<Memory cards={eightCards} best={null} onFinish={vi.fn()} random={mulberry32(7)} />);
    startGame();
    const previews = () => tileEls().filter((tile) => tile.classList.contains('has-preview'));
    const first = tileEls()[0]!;
    fireEvent.click(first);
    advance(40_000);
    expect(previews()).toHaveLength(0);
    fireEvent.click(strangerOf(first));
    expect(previews()).toHaveLength(0);
    advance(900);
    expect(previews()).toHaveLength(1);
    advance(19_900);
    expect(previews()).toHaveLength(1);
    advance(100);
    expect(previews()).toHaveLength(2);
    advance(30_000);
    expect(previews()).toHaveLength(2);
  });

  it('moves focus with the arrow keys under a roving tabindex', () => {
    render(<Memory cards={threeCards} best={null} onFinish={vi.fn()} random={mulberry32(13)} />);
    startGame();
    const tiles = tileEls();
    expect(tiles.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1, -1, -1]);
    expect(document.activeElement).toBe(tiles[0]);

    fireEvent.keyDown(tiles[0], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tiles[1]);
    expect(tiles[1].tabIndex).toBe(0);
    expect(tiles[0].tabIndex).toBe(-1);

    fireEvent.keyDown(tiles[1], { key: 'ArrowDown' });
    expect(document.activeElement).toBe(tiles[5]);
    fireEvent.keyDown(tiles[5], { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(tiles[4]);
    fireEvent.keyDown(tiles[4], { key: 'ArrowUp' });
    expect(document.activeElement).toBe(tiles[0]);

    // Enter or Space activates the focused button in a browser; jsdom
    // listeners see the click that activation produces.
    fireEvent.click(document.activeElement as HTMLButtonElement);
    expect(tiles[0].classList.contains('is-flipped')).toBe(true);
  });

  it('matched tiles leave the tab order and arrow keys skip them', () => {
    render(<Memory cards={threeCards} best={null} onFinish={vi.fn()} random={mulberry32(13)} />);
    startGame();
    const tiles = tileEls();
    fireEvent.click(tiles[0]);
    fireEvent.click(mateOf(tiles[0]));
    const matchedTiles = tiles.filter((t) => t.getAttribute('aria-label')?.includes('matched'));
    expect(matchedTiles).toHaveLength(2);
    for (const tile of matchedTiles) {
      expect(tile.tabIndex).toBe(-1);
      expect(tile.getAttribute('aria-disabled')).toBe('true');
    }
    // Exactly one tile remains the tab stop, and it is not a matched one.
    const stops = tiles.filter((t) => t.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]).not.toBe(matchedTiles[0]);
    expect(stops[0]).not.toBe(matchedTiles[1]);
    // Arrow keys step over matched tiles instead of landing on them.
    const stop = stops[0]!;
    fireEvent.keyDown(stop, { key: 'ArrowRight' });
    expect(matchedTiles).not.toContain(document.activeElement as HTMLButtonElement);
    fireEvent.keyDown(document.activeElement as HTMLButtonElement, { key: 'ArrowRight' });
    expect(matchedTiles).not.toContain(document.activeElement as HTMLButtonElement);
    fireEvent.keyDown(document.activeElement as HTMLButtonElement, { key: 'ArrowRight' });
    expect(matchedTiles).not.toContain(document.activeElement as HTMLButtonElement);
  });

  it('shows a flipped tile’s long text in full below the grid and in its title', () => {
    const longDefinition = 'a small ribonucleoprotein particle that translates messenger RNA into protein chains';
    const cards = [
      card('a', 'Ribosome', longDefinition),
      card('b', 'Beta', 'second letter'),
      card('c', 'Gamma', 'third letter')
    ];
    render(<Memory cards={cards} best={null} onFinish={vi.fn()} random={mulberry32(11)} />);
    startGame();
    const definitionTile = tileEls().find((t) => t.dataset.side === 'definition' && t.dataset.cardId === 'a') as HTMLButtonElement;
    // Face down, the full text appears nowhere a sighted learner can read it.
    expect(definitionTile.title).toBe('');
    expect(document.querySelector('.memory-detail')).toBeNull();
    fireEvent.click(definitionTile);
    // The tile face still clamps, but the full text is readable: in the
    // detail line under the grid and as the tile's hover title.
    expect(definitionTile.title).toContain(longDefinition);
    const detail = document.querySelector('.memory-detail');
    expect(detail?.textContent).toContain(longDefinition);
    expect(detail?.textContent).toContain('Definition');
  });

  it('hides prior best while off and only records rounds finished with Timer on', () => {
    const onFinish = vi.fn();
    render(<Memory cards={threeCards} best={50} onFinish={onFinish} random={mulberry32(17)} />);
    expect(screen.queryByText(/Best: 5\.0s/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Timer: off' }));
    expect(screen.getByText(/Best: 5\.0s/)).toBeTruthy();
    startGame();
    fireEvent.click(screen.getByRole('button', { name: 'Timer: on' }));
    advance(3000);
    playAllPairs();
    expect(screen.getByRole('status').textContent).toBe('All pairs matched.');
    expect(screen.getByText(/3 moves · 3 pairs/)).toBeTruthy();
    expect(screen.queryByText(/Best:|New best time/)).toBeNull();
    expect(onFinish).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    advance(2000);
    fireEvent.click(screen.getByRole('button', { name: 'Timer: off' }));
    advance(1000);
    playAllPairs();
    expect(screen.getByText('3.0s')).toBeTruthy();
    expect(onFinish).toHaveBeenCalledExactlyOnceWith(30);
  });

  it('finishes with moves, time and a new best, then plays again', () => {
    clientStorage.setItem(gameSettingsKey, JSON.stringify({ timer: true }));
    const onFinish = vi.fn();
    render(<Memory cards={threeCards} best={null} onFinish={onFinish} random={mulberry32(17)} />);
    startGame();
    advance(3000);
    playAllPairs();
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith(30);
    expect(screen.getByText('3.0s')).toBeTruthy();
    expect(screen.getByText('New best time.')).toBeTruthy();
    expect(screen.getByText(/3 moves · 3 pairs/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    expect(tileEls()).toHaveLength(6);
    for (const tile of tileEls()) expect(tile.getAttribute('aria-label')).toMatch(/face down/);
  });

  it('does not count time away from the game towards the displayed or saved time', () => {
    clientStorage.setItem(gameSettingsKey, JSON.stringify({ timer: true }));
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const onFinish = vi.fn();
    try {
      render(<Memory cards={threeCards} best={50} onFinish={onFinish} random={mulberry32(17)} />);
      startGame();
      advance(2000);
      visibility.mockReturnValue('hidden');
      fireEvent(document, new Event('visibilitychange'));
      advance(60_000);
      visibility.mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      advance(1000);
      playAllPairs();
      expect(onFinish).toHaveBeenCalledWith(30);
      expect(screen.getByText('3.0s')).toBeTruthy();
      expect(screen.getByText('New best time.')).toBeTruthy();
    } finally {
      visibility.mockRestore();
    }
  });

  it('names the stored best instead when the finish is slower', () => {
    clientStorage.setItem(gameSettingsKey, JSON.stringify({ timer: true }));
    const onFinish = vi.fn();
    render(<Memory cards={threeCards} best={50} onFinish={onFinish} random={mulberry32(19)} />);
    expect(screen.getByText(/Best: 5\.0s\./)).toBeTruthy();
    startGame();
    advance(8000);
    playAllPairs();
    expect(onFinish).toHaveBeenCalledWith(80);
    expect(screen.getByRole('heading', { name: 'Best: 5.0s' })).toBeTruthy();
    expect(screen.queryByText('New best time.')).toBeNull();
  });

  it('offers eight pairs only when the set has enough usable cards', () => {
    render(<Memory cards={eightCards} best={null} onFinish={vi.fn()} random={mulberry32(23)} />);
    expect((screen.getByRole('radio', { name: '6 pairs' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: '8 pairs' }));
    startGame();
    expect(tileEls()).toHaveLength(16);
  });

  it('deals six pairs by default on a large set', () => {
    render(<Memory cards={eightCards} best={null} onFinish={vi.fn()} random={mulberry32(29)} />);
    startGame();
    expect(tileEls()).toHaveLength(12);
  });

  it('shows a friendly empty state below three usable pairs', () => {
    render(<Memory cards={threeCards.slice(0, 2)} best={null} onFinish={vi.fn()} random={mulberry32(31)} />);
    expect(screen.getByText(/at least three cards/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start game' })).toBeNull();
    expect(screen.queryByRole('radio', { name: '8 pairs' })).toBeNull();
  });
});


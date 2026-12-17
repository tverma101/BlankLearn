// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import { clientStorage } from '../../src/client/clientStorage';
import Arcade from '../../src/client/components/Arcade';
import Blocks from '../../src/client/components/Blocks';
import { StudyMode, type StudySetState } from '../../src/client/components/StudySet';
import {
  BOARD_COLS,
  BOARD_ROWS,
  PIECES,
  arcadePoints,
  buildQuestions,
  clearLines,
  dropPiece,
  emptyBoard,
  filledCells,
  gameEligible,
  gameModesReady,
  landingRow,
  modeShortfall
} from '../../src/client/games';
import { mergeProgress, progressFrom, type SetProgress } from '../../src/client/studyStore';
import { helixEligible } from '../../src/client/helix';
import { assembleEligible } from '../../src/client/assemble';
import { crosswordEligible } from '../../src/client/crossword';
import { useState } from 'react';

/** Deterministic random for seeded deals. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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

/** The card a game is currently asking about, from its printed prompt. */
function askedCard(cards: readonly StudyCard[] = CARDS): StudyCard {
  const prompt = document.querySelector('.game-prompt-text')?.textContent ?? '';
  return cards.find((c) => prompt.includes(c.term))!;
}

function optionButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.game-option'));
}

function clickOption(card: StudyCard) {
  const button = optionButtons().find((b) => b.textContent?.includes(card.definition));
  expect(button, `option ${card.definition}`).toBeTruthy();
  fireEvent.click(button!);
}

/** Frames pumped by hand, with a clock the test advances. */
function fakeFrames() {
  let nowMs = 0;
  let frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  return {
    now: () => nowMs,
    set: (ms: number) => {
      nowMs = ms;
    },
    pump: () => {
      const due = frames;
      frames = [];
      act(() => due.forEach((cb) => cb(nowMs)));
    }
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  clientStorage.removeItem('blanklearn:calm-mode:v1');
});

describe('game questions (pure logic)', () => {
  it('deals each card once with four distinct options including the answer, deterministically', () => {
    const cards = makeCards(6);
    const a = buildQuestions(cards, mulberry32(7), 10);
    const b = buildQuestions(cards, mulberry32(7), 10);
    expect(a).toEqual(b);
    expect(a).toHaveLength(6);
    expect(new Set(a.map((q) => q.cardId)).size).toBe(6);
    for (const q of a) {
      expect(q.options).toHaveLength(4);
      expect(q.options.filter((o) => o.cardId === q.cardId)).toHaveLength(1);
      expect(new Set(q.options.map((o) => o.text)).size).toBe(4);
      expect(q.prompt).toBe(cards.find((c) => c.id === q.cardId)?.term);
    }
  });

  it('cannot field a round from fewer than four distinct definitions', () => {
    expect(buildQuestions(makeCards(3), mulberry32(1), 10)).toEqual([]);
    expect(gameEligible(makeCards(3))).toBe(false);
    expect(gameEligible(makeCards(4))).toBe(true);
    const dupes = makeCards(4);
    dupes[3] = { ...dupes[3]!, definition: dupes[0]!.definition };
    expect(gameEligible(dupes)).toBe(false);
  });

  it('never asks the same term twice with different answers', () => {
    const cards = makeCards(5);
    cards[1] = { ...cards[1]!, term: cards[0]!.term };
    const questions = buildQuestions(cards, mulberry32(7), 10);
    expect(new Set(questions.map((q) => q.prompt)).size).toBe(questions.length);
    // Four definitions but only three different prompts cannot field a round either.
    const thin = makeCards(4);
    thin[1] = { ...thin[1]!, term: thin[0]!.term };
    expect(gameEligible(thin)).toBe(false);
  });

  it('scores arcade answers by correctness and speed left', () => {
    expect(arcadePoints(true, 10_000, 10_000)).toBe(200);
    expect(arcadePoints(true, 5_000, 10_000)).toBe(150);
    expect(arcadePoints(true, 0, 10_000)).toBe(100);
    expect(arcadePoints(false, 10_000, 10_000)).toBe(0);
  });
});

describe('blocks board (pure logic)', () => {
  it('drops a piece to the lowest free row and clears full lines', () => {
    const square = PIECES[1]!;
    const dropped = dropPiece(emptyBoard(), square, 0);
    expect(dropped.placed).toBe(true);
    expect(dropped.row).toBe(BOARD_ROWS - square.height);
    expect(filledCells(dropped.board)).toBe(4);

    const board = emptyBoard();
    for (let x = 0; x < BOARD_COLS - 1; x++) board[BOARD_ROWS - 1]![x] = 0;
    const tower = { cells: [[0, 0], [0, 1], [0, 2], [0, 3]] as ReadonlyArray<readonly [number, number]>, width: 1, height: 4, tone: 0 };
    const cleared = dropPiece(board, tower, BOARD_COLS - 1);
    expect(cleared.placed).toBe(true);
    expect(cleared.cleared).toBe(1);
    expect(filledCells(cleared.board)).toBe(3);
    // The cleared bottom row is gone; the tower's surviving cells fall onto it.
    expect(cleared.placedCells).toEqual([
      [BOARD_COLS - 1, BOARD_ROWS - 3],
      [BOARD_COLS - 1, BOARD_ROWS - 2],
      [BOARD_COLS - 1, BOARD_ROWS - 1]
    ]);
  });

  it('reports a top-out when a piece no longer fits, and clearLines pads the top', () => {
    const full = Array.from({ length: BOARD_ROWS }, () => Array<number | null>(BOARD_COLS).fill(0));
    expect(landingRow(full, PIECES[1]!, 0)).toBe(-1);
    expect(dropPiece(full, PIECES[1]!, 0).placed).toBe(false);
    const board = emptyBoard();
    board[BOARD_ROWS - 1] = Array<number | null>(BOARD_COLS).fill(1);
    const { board: after, cleared, clearedRows } = clearLines(board);
    expect(cleared).toBe(1);
    expect(clearedRows).toEqual([BOARD_ROWS - 1]);
    expect(after).toHaveLength(BOARD_ROWS);
    expect(after[0]).toEqual(Array(BOARD_COLS).fill(null));
  });
});

describe('stored game progress', () => {
  it('keeps arcade/blocks bests and attempts, drops malformed ones, and merges by max', () => {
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

describe('arcade game', () => {
  it('needs at least four cards', () => {
    render(<Arcade cards={makeCards(3)} best={null} feedbackMs={10} />);
    expect(screen.getByText(/needs at least four cards/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start round' })).toBeNull();
  });

  it('a right pick scores, records no miss, and moves on', async () => {
    const onAnswered = vi.fn();
    render(<Arcade cards={CARDS} best={null} random={mulberry32(3)} now={fakeFrames().now} timeMs={60_000} feedbackMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    clickOption(askedCard());
    expect(await screen.findByText(/Right\. \+\d+ points\./)).toBeTruthy();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(Number(document.querySelector('.game-score')?.textContent)).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByText(/Question 2 \/ 5/)).toBeTruthy());
  });

  it('a wrong pick records the asked card as missed, once', async () => {
    const onAnswered = vi.fn();
    render(<Arcade cards={CARDS} best={null} random={mulberry32(3)} timeMs={60_000} feedbackMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const asked = askedCard();
    clickOption(CARDS.find((c) => c.id !== asked.id)!);
    expect(await screen.findByText(/Not that one\. The answer was:/)).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(asked.id, 'missed');
    // A second click on the locked options records nothing more.
    fireEvent.click(optionButtons()[0]!);
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('running out of time is a miss for the asked card', async () => {
    const frames = fakeFrames();
    const onAnswered = vi.fn();
    render(<Arcade cards={CARDS} best={null} random={mulberry32(5)} now={frames.now} timeMs={1000} feedbackMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const asked = askedCard();
    frames.set(999);
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    frames.set(1001);
    frames.pump();
    expect(await screen.findByText(/Time's up\. The answer was:/)).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(asked.id, 'missed');
  });

  it('pause freezes the timer and the falling prompt; resume continues', async () => {
    const frames = fakeFrames();
    const onAnswered = vi.fn();
    render(<Arcade cards={CARDS} best={null} random={mulberry32(5)} now={frames.now} timeMs={1000} feedbackMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    frames.set(400);
    frames.pump();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByText('Paused')).toBeTruthy();
    frames.set(99_999);
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    clickOption(askedCard());
    expect(await screen.findByText(/Right\./)).toBeTruthy();
  });

  it('a hidden-tab gap does not time the question out; showing the tab resumes it', async () => {
    const frames = fakeFrames();
    const onAnswered = vi.fn();
    const setVisibility = (state: string) =>
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    const originalVisibility = document.visibilityState;
    render(<Arcade cards={CARDS} best={null} random={mulberry32(5)} now={frames.now} timeMs={1000} feedbackMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    frames.set(400);
    frames.pump();
    // Tab hidden for far longer than the limit: no frames run while away.
    setVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    frames.set(99_999);
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    // Back on the tab: the clock resumes from the gap, and the question is live.
    setVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    clickOption(askedCard());
    expect(await screen.findByText(/Right\./)).toBeTruthy();
    setVisibility(originalVisibility);
  });

  it('keys 1-4 answer and P pauses', async () => {
    const onAnswered = vi.fn();
    render(<Arcade cards={CARDS} best={null} random={mulberry32(9)} timeMs={60_000} feedbackMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const asked = askedCard();
    const second = optionButtons()[1]!;
    const secondCard = CARDS.find((c) => second.textContent?.includes(c.definition))!;
    fireEvent.keyDown(second, { key: '2' });
    expect(await screen.findByText(secondCard.id === asked.id ? /Right\./ : /Not that one\./)).toBeTruthy();
    if (secondCard.id !== asked.id) expect(onAnswered).toHaveBeenCalledWith(asked.id, 'missed');
    await waitFor(() => expect(screen.getByText(/Question 2 \/ 5/)).toBeTruthy());
    fireEvent.keyDown(optionButtons()[0]!, { key: 'p' });
    expect(await screen.findByText('Paused')).toBeTruthy();
  });

  it('keys 1-4 and P work while focus is on a game bar button', async () => {
    render(<Arcade cards={CARDS} best={null} random={mulberry32(9)} timeMs={60_000} feedbackMs={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const calm = screen.getByRole('button', { name: /Calm mode/ });
    calm.focus();
    const asked = askedCard();
    const second = optionButtons()[1]!;
    const secondCard = CARDS.find((c) => second.textContent?.includes(c.definition))!;
    fireEvent.keyDown(calm, { key: '2' });
    expect(await screen.findByText(secondCard.id === asked.id ? /Right\./ : /Not that one\./)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Question 2 \/ 5/)).toBeTruthy());
    fireEvent.keyDown(screen.getByRole('button', { name: 'Pause' }), { key: 'p' });
    expect(await screen.findByText('Paused')).toBeTruthy();
  });

  it('Arcade calm mode has no countdown, timeout miss or automatic advance', () => {
    vi.useFakeTimers();
    try {
      const frames = fakeFrames();
      const onAnswered = vi.fn();
      render(<Arcade cards={CARDS} best={null} random={mulberry32(5)} now={frames.now} timeMs={1000} feedbackMs={20} reducedMotion onAnswered={onAnswered} />);
      fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
      frames.set(2000);
      frames.pump();
      expect(document.querySelector<HTMLElement>('.arcade-fall')?.style.top).toBe('0%');
      expect(screen.queryByRole('progressbar')).toBeNull();
      expect(screen.getByText(/Question 1 \/ 5/)).toBeTruthy();
      expect(onAnswered).not.toHaveBeenCalled();

      clickOption(askedCard());
      expect(screen.getByText('Right. +100 points.')).toBeTruthy();
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByText(/Question 1 \/ 5/)).toBeTruthy();
      const next = screen.getByRole('button', { name: 'Next' });
      expect(document.activeElement).toBe(next);
      fireEvent.click(next);
      expect(screen.getByText(/Question 2 \/ 5/)).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Arcade resumes the timed question without charging time spent in calm mode', () => {
    const frames = fakeFrames();
    const onAnswered = vi.fn();
    render(<Arcade cards={CARDS} best={null} random={mulberry32(5)} now={frames.now} timeMs={1000} feedbackMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    frames.set(400);
    frames.pump();
    fireEvent.click(screen.getByRole('button', { name: 'Calm mode: off' }));
    frames.set(15_000);
    frames.pump();
    fireEvent.click(screen.getByRole('button', { name: 'Calm mode: on' }));
    frames.set(15_500);
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    frames.set(15_601);
    frames.pump();
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('exit returns to the intro without finishing the round', async () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    render(<Arcade cards={CARDS} best={null} random={mulberry32(4)} timeMs={60_000} feedbackMs={20} onFinish={onFinish} onRoundDone={onRoundDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    expect(await screen.findByRole('button', { name: 'Start round' })).toBeTruthy();
    expect(onFinish).not.toHaveBeenCalled();
    expect(onRoundDone).not.toHaveBeenCalled();
  });
});

describe('blocks game', () => {
  it('needs at least four cards', () => {
    render(<Blocks cards={makeCards(3)} best={null} />);
    expect(screen.getByText(/needs at least four cards/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start game' })).toBeNull();
  });

  it('a right answer earns a piece; dropping it fills the board and moves on', async () => {
    const onAnswered = vi.fn();
    render(<Blocks cards={CARDS} best={null} random={mulberry32(11)} feedbackMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    clickOption(askedCard());
    expect(await screen.findByText(/a piece is yours/)).toBeTruthy();
    expect(screen.getByText('Piece earned')).toBeTruthy();
    expect(onAnswered).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Drop piece in column 3' }));
    await waitFor(() => expect(screen.getByText(/Card 2 \/ 5/)).toBeTruthy());
    expect(document.querySelectorAll('.blocks-cell[class*="tone-"]').length).toBeGreaterThan(0);
    expect(Number(document.querySelector('.game-score')?.textContent)).toBeGreaterThan(0);
  });

  it('a wrong answer records a miss and earns no piece', async () => {
    const onAnswered = vi.fn();
    render(<Blocks cards={CARDS} best={null} random={mulberry32(11)} feedbackMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    const asked = askedCard();
    clickOption(CARDS.find((c) => c.id !== asked.id)!);
    expect(await screen.findByText(/Not that one\. The answer was:/)).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(asked.id, 'missed');
    expect(screen.queryByRole('button', { name: /Drop piece in column/ })).toBeNull();
    await waitFor(() => expect(screen.getByText(/Card 2 \/ 5/)).toBeTruthy());
    expect(screen.queryByText(/Not that one\. The answer was:/)).toBeNull();
  });

  it('Blocks calm mode waits for Next and clears wrong feedback on advancing', () => {
    vi.useFakeTimers();
    try {
      const onAnswered = vi.fn();
      render(<Blocks cards={CARDS} best={null} random={mulberry32(11)} feedbackMs={20} reducedMotion onAnswered={onAnswered} />);
      fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
      const asked = askedCard();
      clickOption(CARDS.find((c) => c.id !== asked.id)!);
      act(() => vi.advanceTimersByTime(1000));
      expect(screen.getByText(/Card 1 \/ 5/)).toBeTruthy();
      expect(screen.getByText(/Not that one\. The answer was:/)).toBeTruthy();
      expect(onAnswered).toHaveBeenCalledExactlyOnceWith(asked.id, 'missed');
      const next = screen.getByRole('button', { name: 'Next' });
      expect(document.activeElement).toBe(next);
      fireEvent.click(next);
      expect(screen.getByText(/Card 2 \/ 5/)).toBeTruthy();
      expect(screen.queryByText(/Not that one\. The answer was:/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('arrows aim the ghost piece and Enter drops it; digits answer', async () => {
    render(<Blocks cards={CARDS} best={null} random={mulberry32(21)} feedbackMs={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    // Digit keys answer from an option button: press the right answer's number.
    const asked = askedCard();
    const correctIndex = optionButtons().findIndex((b) => b.textContent?.includes(asked.definition));
    fireEvent.keyDown(optionButtons()[correctIndex]!, { key: String(correctIndex + 1) });
    expect(await screen.findByText(/a piece is yours/)).toBeTruthy();
    const aimed = () => document.querySelector<HTMLButtonElement>('.blocks-column-btn.is-aimed');
    const before = Number(aimed()?.dataset.col);
    fireEvent.keyDown(aimed()!, { key: 'ArrowRight' });
    const maxAim = 7;
    expect(Number(aimed()?.dataset.col)).toBe(Math.min(before + 1, maxAim));
    // Focus follows the aim, and Enter on that focused column drops the aimed piece.
    expect(document.activeElement).toBe(aimed());
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    await waitFor(() => expect(screen.getByText(/Card 2 \/ 5/)).toBeTruthy());
    expect(document.querySelectorAll('.blocks-cell.is-just-placed').length).toBeGreaterThan(0);
  });

  it('digits answer while focus is on the Pause button', async () => {
    render(<Blocks cards={CARDS} best={null} random={mulberry32(21)} feedbackMs={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    const pause = screen.getByRole('button', { name: 'Pause' });
    pause.focus();
    const asked = askedCard();
    const correctIndex = optionButtons().findIndex((b) => b.textContent?.includes(asked.definition));
    fireEvent.keyDown(pause, { key: String(correctIndex + 1) });
    expect(await screen.findByText(/a piece is yours/)).toBeTruthy();
  });

  it('ArrowLeft from the game bar lands on the last answer, not the second-to-last', () => {
    render(<Blocks cards={CARDS} best={null} random={mulberry32(21)} feedbackMs={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    const pause = screen.getByRole('button', { name: 'Pause' });
    pause.focus();
    fireEvent.keyDown(pause, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(optionButtons().at(-1));
  });

  it('pause stops play until resumed', () => {
    render(<Blocks cards={CARDS} best={null} random={mulberry32(21)} feedbackMs={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(screen.getByText('Paused')).toBeTruthy();
    expect(optionButtons()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    expect(screen.queryByText('Paused')).toBeNull();
    expect(optionButtons().length).toBeGreaterThan(0);
  });

  it('pause freezes the wrong-answer feedback countdown', async () => {
    render(<Blocks cards={CARDS} best={null} random={mulberry32(21)} feedbackMs={40} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    const asked = askedCard();
    clickOption(CARDS.find((c) => c.id !== asked.id)!);
    expect(await screen.findByText(/Not that one\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 70));
    });
    expect(screen.getByText('Paused')).toBeTruthy();
    expect(screen.getByText(/Card 1 \/ 5/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(screen.getByText(/Card 2 \/ 5/)).toBeTruthy());
  });

  it('finishing the deck reports the round and the score', async () => {
    const cards = makeCards(4);
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    render(<Blocks cards={cards} best={null} random={mulberry32(31)} feedbackMs={20} onFinish={onFinish} onRoundDone={onRoundDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
    for (let i = 0; i < 4; i++) {
      clickOption(askedCard(cards));
      expect(await screen.findByText(/a piece is yours/)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Drop piece in column 2' }));
    }
    expect(await screen.findByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(screen.getByText(/4 of 4 right/)).toBeTruthy();
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 4, total: 4, missed: [] });
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish.mock.calls[0]![0]).toBeGreaterThanOrEqual(40);
  }, 15_000);
});

describe('study mode wiring', () => {
  it('an arcade miss reaches the same review outcome path as other modes, and the round is recorded', async () => {
    // Skip the 800ms feedback pause between questions (4 pauses here); the
    // pause length is not what this test checks. Other timers stay real.
    const realSetTimeout = globalThis.setTimeout;
    vi.stubGlobal(
      'setTimeout',
      ((fn: TimerHandler, ms?: number, ...args: unknown[]) =>
        realSetTimeout(fn, ms === 800 ? 0 : ms, ...args)) as typeof setTimeout
    );
    const cards = makeCards(4);
    const store = { current: progressFrom({}) };
    function Harness() {
      const [, setTick] = useState(0);
      const study: StudySetState = {
        setId: 'games-test',
        source: { sourceMarkdown: '# Test' },
        cards,
        cardsError: null,
        progress: store.current,
        // Mirrors StudySet's updateStoredProgress: always change the latest stored value.
        updateProgress: (change) => {
          store.current = change(store.current);
          setTick((t) => t + 1);
        },
        waitForCards: async () => cards,
        reload: () => {}
      };
      return <StudyMode mode="arcade" title="Test" difficulty={1} study={study} />;
    }
    render(<Harness />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start round' }));
    const firstAsked = askedCard(cards);
    clickOption(cards.find((c) => c.id !== firstAsked.id)!);
    // The miss went through answered → recordOutcomes(..., 'missed', today()).
    expect(store.current.review[firstAsked.id]).toMatchObject({ box: 1, misses: 1, seen: 1 });
    // Finish the round: right answers after the feedback pause.
    for (let i = 0; i < 3; i++) {
      await waitFor(() => expect(document.querySelector('.game-option:not([disabled])')).toBeTruthy(), { timeout: 5000 });
      clickOption(askedCard(cards));
    }
    await waitFor(() => expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy(), { timeout: 5000 });
    expect(store.current.attempts.at(-1)).toMatchObject({ mode: 'arcade', correct: 3, total: 4, missed: [firstAsked.id] });
    expect(store.current.arcadeBest).toBeGreaterThan(0);
    expect(Object.keys(store.current.review)).toEqual([firstAsked.id]);
  }, 20_000);

  it('a blocks miss reaches review through StudyMode too', async () => {
    const cards = makeCards(4);
    const store = { current: progressFrom({}) };
    function Harness() {
      const [, setTick] = useState(0);
      const study: StudySetState = {
        setId: 'games-test',
        source: { sourceMarkdown: '# Test' },
        cards,
        cardsError: null,
        progress: store.current,
        updateProgress: (change) => {
          store.current = change(store.current);
          setTick((t) => t + 1);
        },
        waitForCards: async () => cards,
        reload: () => {}
      };
      return <StudyMode mode="blocks" title="Test" difficulty={1} study={study} />;
    }
    render(<Harness />);
    fireEvent.click(await screen.findByRole('button', { name: 'Start game' }));
    const asked = askedCard(cards);
    clickOption(cards.find((c) => c.id !== asked.id)!);
    expect(store.current.review[asked.id]).toMatchObject({ box: 1, misses: 1, seen: 1 });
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

  it('match needs 2 distinct pairs and memory and bonds need 3', () => {
    expect(modeShortfall('match', [pair('Cat', 'a pet')])).toBe('Match needs 2 pairs with different terms and definitions; this set has 1');
    expect(modeShortfall('match', two)).toBeNull();
    expect(modeShortfall('memory', two)).toBe('Memory needs 3 pairs with different terms and definitions; this set has 2');
    expect(modeShortfall('memory', three)).toBeNull();
    expect(modeShortfall('bonds', two)).toBe('Bonds needs 3 pairs with different terms and definitions; this set has 2');
    expect(modeShortfall('bonds', three)).toBeNull();
    // Duplicate-heavy sets count less: cards sharing a term or a definition
    // collapse to the usable pairs the Memory deal would keep.
    const shared = [pair('A', 'x'), pair('B', 'x'), pair('C', 'y')];
    expect(modeShortfall('memory', shared)).toBe('Memory needs 3 pairs with different terms and definitions; this set has 2');
  });

  it('arcade, blocks and truefalse need a full gameEligible round of 4', () => {
    expect(modeShortfall('arcade', three)).toBe('Arcade needs 4 cards with different terms and definitions; this set has 3');
    expect(modeShortfall('arcade', four)).toBeNull();
    expect(modeShortfall('blocks', four)).toBeNull();
    expect(modeShortfall('truefalse', three)).toBe('True or false needs 4 cards with different terms and definitions; this set has 3');
    const sharedDefs = [pair('A', 'x'), pair('B', 'x'), pair('C', 'x'), pair('D', 'x')];
    expect(modeShortfall('arcade', sharedDefs)).toBe('Arcade needs 4 cards with different terms and definitions; this set has 1');
  });

  it('helix and assemble need 3 different cards', () => {
    expect(modeShortfall('helix', two)).toBe('Helix needs 3 different cards; this set has 2');
    expect(modeShortfall('helix', three)).toBeNull();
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

  it('helix shortfall agrees with helixEligible when a term or definition repeats (F8 regression)', () => {
    const pairs = [pair('A', 'x'), pair('A', 'y'), pair('B', 'x')];
    const study: StudyCard[] = pairs.map((p, i) => ({ id: `s${i}`, kind: 'definition', term: p.term, definition: p.definition, context: '', line: i + 1 }));
    expect(helixEligible(study)).toBe(false);
    expect(modeShortfall('helix', pairs)).not.toBeNull();
    expect(modeShortfall('helix', pairs)).toContain('Helix');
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
    expect(gameModesReady(four)).toEqual(expect.arrayContaining(['match', 'memory', 'arcade', 'blocks', 'bonds', 'helix', 'truefalse', 'assemble']));
    expect(gameModesReady(four)).toContain('crossword');
    expect(gameModesReady([])).toEqual([]);
  });
});

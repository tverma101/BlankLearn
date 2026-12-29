// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import Crossword from '../../src/client/components/Crossword';
import {
  buildCrossword,
  posKey,
  usableCandidates,
  type CrosswordEntry,
  type CrosswordPuzzle
} from '../../src/client/crossword';
import { clientStorage } from '../../src/client/clientStorage';
import { count, note, setTimer } from './playing';

// A prior round may have saved a choice; each scenario starts with its own default.
beforeEach(() => clientStorage.removeItem('blanklearn:game-settings:v1'));

/** Deterministic random for seeded layouts (the helper other game tests use). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ;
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

/** Definitions avoid every term (except lunar's, which the game must mask). */
const WORD_CARDS = [
  card('planet', 'planet', 'A large round body circling a sun-like centre'),
  card('orbit', 'orbit', 'The curved path of one body around another'),
  card('star', 'star', 'A huge ball of hot glowing gas'),
  card('comet', 'comet', 'An icy body with a glowing tail'),
  card('lunar', 'lunar', 'Of the Moon and its lunar cycle'),
  card('solar', 'solar', 'Relating to the Sun')
];

const SEED = 42;

/** The grid the component will deal for `cards` at `seed`, built independently here. */
function expectedPuzzle(cards: readonly StudyCard[], seed: number = SEED): CrosswordPuzzle {
  const puzzle = buildCrossword(usableCandidates(cards).candidates, mulberry32(seed));
  if (!puzzle || puzzle.entries.length < 3) throw new Error('test fixture does not build a grid');
  return puzzle;
}

function renderGame(cards: readonly StudyCard[] = WORD_CARDS, options: { seed?: number; now?: () => number; best?: number | null } = {}) {
  const onAnswered = vi.fn();
  const onFinish = vi.fn();
  const onRoundDone = vi.fn();
  const onExit = vi.fn();
  render(
    <Crossword
      cards={cards}
      best={options.best ?? null}
      onAnswered={onAnswered}
      onFinish={onFinish}
      onRoundDone={onRoundDone}
      onExit={onExit}
      random={mulberry32(options.seed ?? SEED)}
      now={options.now}
      reducedMotion={false}
    />
  );
  return { onAnswered, onFinish, onRoundDone, onExit };
}

const cellButton = (pos: { x: number; y: number }): HTMLButtonElement =>
  document.querySelector<HTMLButtonElement>(`button.crossword-cell[data-pos="${posKey(pos.x, pos.y)}"]`)!;

const activeCellButton = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('.crossword-cell.is-active')!;

const solvedCount = (): number => parseInt(count(), 10);

const letterOf = (pos: { x: number; y: number }): string =>
  cellButton(pos).querySelector('.crossword-letter')?.textContent ?? '';

const activeLabel = (): string => document.querySelector('.crossword-active-label')?.textContent ?? '';

const startGame = (): void => {
  fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
};

/** Make `entry` the active clue, flipping direction with Space when the click landed the other way. */
function focusEntry(entry: CrosswordEntry): void {
  fireEvent.click(cellButton(entry.start));
  if (!activeLabel().startsWith(`${entry.number} ${entry.dir}`)) {
    fireEvent.keyDown(cellButton(entry.start), { key: ' ' });
  }
  expect(activeLabel().startsWith(`${entry.number} ${entry.dir}`)).toBe(true);
}

/** Type a word's folded letters along its cells, as a learner on any keyboard would. */
function typeWord(puzzle: CrosswordPuzzle, entry: CrosswordEntry): void {
  const foldedByPos = new Map(puzzle.cells.map((c) => [posKey(c.x, c.y), c.folded]));
  focusEntry(entry);
  for (const pos of entry.cells) {
    fireEvent.keyDown(activeCellButton(), { key: foldedByPos.get(posKey(pos.x, pos.y))! });
  }
}

afterEach(() => {
  cleanup();
});

describe('Crossword intro', () => {
  it('asks for at least three usable terms when the set cannot field a grid', () => {
    renderGame([card('a', 'H2O', 'Water'), card('b', 'x^2', 'Square'), card('c', 'a', 'One letter')]);
    expect(document.body.textContent).toContain('needs at least 3 cards');
    expect(screen.queryByRole('button', { name: 'Ready' })).toBeNull();
  });

  it('says how many cards can play and why the rest were skipped', () => {
    renderGame([...WORD_CARDS, card('water', 'H2O', 'Water'), card('long', 'abcdefghijklmnop', 'Too long')]);
    expect(document.body.textContent).toContain('6 cards can play');
    expect(document.body.textContent).toContain('2 skipped');
    expect(document.body.textContent).toContain('numbers, symbols or formulas');
    expect(document.body.textContent).toContain('over 15 letters');
  });

  it('shows the best score on the intro', () => {
    renderGame(WORD_CARDS, { best: 250 });
    expect(document.body.textContent).toContain('250 your best');
  });

  it('reports when the terms cannot be crossed into a grid', () => {
    renderGame([card('a', 'cat', 'A small furry pet'), card('b', 'dog', 'Another furry pet'), card('c', 'sun', 'Our star')]);
    startGame();
    expect(screen.getByRole('alert').textContent).toContain("don't cross enough letters");
    expect(screen.queryByLabelText('Crossword grid')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try a different grid' })).toBeTruthy();
  });
});

describe('Crossword play', () => {
  it('deals a grid with a labelled active clue and no answer words on the page', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    expect(screen.getByLabelText('Crossword grid')).toBeTruthy();
    expect(screen.getByLabelText('Crossword letter input')).toBeTruthy();
    expect(activeLabel()).toContain(`${puzzle.entries[0]!.number} ${puzzle.entries[0]!.dir}`);
    const words = document.body.textContent?.toLowerCase().match(/[\p{L}]+/gu) ?? [];
    for (const term of ['planet', 'orbit', 'star', 'comet', 'lunar', 'solar']) expect(words).not.toContain(term);
    // The lunar clue named its own answer; the game masks it instead.
    expect(document.body.textContent).toContain('___');
    const labels = [...document.querySelectorAll('.crossword-cell')].map((el) => el.getAttribute('aria-label') ?? '');
    expect(labels[0]).toMatch(/^\d+ (across|down), letter 1 of \d+, empty$/);
    for (const label of labels) expect(label).not.toContain('planet');
  });

  it('makes typed and revealed letters readable without exposing unfilled answers', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const pos = puzzle.entries[0]!.start;
    const cell = puzzle.cells.find((c) => c.x === pos.x && c.y === pos.y)!;
    expect(cellButton(pos).getAttribute('aria-label')).toMatch(/, empty$/);
    const wrong = cell.folded === 'q' ? 'z' : 'q';
    fireEvent.keyDown(activeCellButton(), { key: wrong });
    expect(cellButton(pos).getAttribute('aria-label')).toContain(`filled, ${wrong}`);
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(cellButton(pos).getAttribute('aria-label')).toContain(`filled, ${wrong}, marked wrong`);
    fireEvent.click(cellButton(pos));
    fireEvent.click(screen.getByRole('button', { name: 'Hint' }));
    expect(cellButton(pos).getAttribute('aria-label')).toContain(`filled, ${cell.letter}, revealed`);
  });

  it('solves a typed word, announces it and reports correct exactly once when finished', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    const { onAnswered } = renderGame();
    startGame();
    const entry = puzzle.entries[0]!;
    typeWord(puzzle, entry);
    expect(document.querySelector('.crossword-feedback')?.textContent).toContain(`${entry.number} ${entry.dir} solved`);
    // The solved word lights up in its own colour, on its squares and its clue alike.
    const lit = [...document.querySelectorAll<HTMLElement>('.crossword-grid .crossword-cell.is-solved')];
    expect(lit).toHaveLength(entry.cells.length);
    expect(new Set(lit.map((cell) => cell.dataset.tint))).toEqual(new Set(['0']));
    expect(document.querySelector<HTMLElement>('.crossword-clue.is-solved-entry')?.dataset.tint).toBe('0');
    // Outcomes are round-final: deleting before “I'm done” can still un-solve it.
    expect(onAnswered).not.toHaveBeenCalled();
    // Typing the same word again does not report it twice.
    typeWord(puzzle, entry);
    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    const correctCalls = onAnswered.mock.calls.filter(([id, outcome]) => id === entry.cardId && outcome === 'correct');
    expect(correctCalls).toHaveLength(1);
    expect(onAnswered).toHaveBeenCalledTimes(puzzle.entries.length);
  });

  it('un-solves a word when a letter is deleted (#352)', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const entry = puzzle.entries[0]!;
    typeWord(puzzle, entry);
    expect(solvedCount()).toBe(1);
    // Delete a letter of the solved word.
    const last = entry.cells[entry.cells.length - 1]!;
    fireEvent.click(cellButton(last));
    fireEvent.keyDown(activeCellButton(), { key: 'Backspace' });
    expect(solvedCount()).toBe(0);
    const clues = [...document.querySelectorAll('.crossword-clue')];
    expect(clues.some((clue) => clue.classList.contains('is-solved-entry'))).toBe(false);
  });

  it('un-counts a solved word when overwriting one of its letters with a wrong one', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    const { onAnswered, onRoundDone } = renderGame();
    startGame();
    const entry = puzzle.entries[0]!;
    typeWord(puzzle, entry);
    expect(solvedCount()).toBe(1);

    const last = entry.cells[entry.cells.length - 1]!;
    const cell = puzzle.cells.find((c) => c.x === last.x && c.y === last.y)!;
    fireEvent.click(cellButton(last));
    fireEvent.keyDown(activeCellButton(), { key: cell.folded === 'q' ? 'z' : 'q' });
    expect(solvedCount()).toBe(0);
    const clues = [...document.querySelectorAll('.crossword-clue')];
    expect(clues.some((clue) => clue.classList.contains('is-solved-entry'))).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    expect(onAnswered).toHaveBeenCalledWith(entry.cardId, 'missed');
    expect(onAnswered).not.toHaveBeenCalledWith(entry.cardId, 'correct');
    expect(onRoundDone).toHaveBeenCalledWith({
      correct: 0,
      total: puzzle.entries.length,
      missed: puzzle.entries.map((e) => e.cardId)
    });
  });

  it('un-counts a solved word when it is revealed before finishing', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    const { onAnswered, onRoundDone } = renderGame();
    startGame();
    const entry = puzzle.entries[0]!;
    typeWord(puzzle, entry);
    expect(solvedCount()).toBe(1);

    focusEntry(entry);
    fireEvent.click(screen.getByRole('button', { name: 'Show word' }));
    expect(solvedCount()).toBe(0);
    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    expect(onAnswered).toHaveBeenCalledWith(entry.cardId, 'missed');
    expect(onAnswered).not.toHaveBeenCalledWith(entry.cardId, 'correct');
    expect(onRoundDone).toHaveBeenCalledWith({
      correct: 0,
      total: puzzle.entries.length,
      missed: puzzle.entries.map((e) => e.cardId)
    });
  });

  it('types through the hidden phone input', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const entry = puzzle.entries[0]!;
    const firstCell = puzzle.cells.find((c) => c.x === entry.start.x && c.y === entry.start.y)!;
    const input = screen.getByLabelText('Crossword letter input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: firstCell.folded } });
    expect(letterOf(entry.start)).toBe(firstCell.folded);
    expect(input.value).toBe('');
  });

  it('marks wrong letters red on Check', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const entry = puzzle.entries[0]!;
    focusEntry(entry);
    const firstCell = puzzle.cells.find((c) => c.x === entry.start.x && c.y === entry.start.y)!;
    fireEvent.keyDown(activeCellButton(), { key: firstCell.folded === 'q' ? 'z' : 'q' });
    fireEvent.click(screen.getByRole('button', { name: 'Check' }));
    expect(cellButton(entry.start).classList.contains('is-wrong')).toBe(true);
    expect(document.querySelector('.crossword-feedback')?.textContent).toContain('wrong letter');
  });

  it('moves with arrows and jumps clues with Tab', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const first = puzzle.entries[0]!;
    const key = first.dir === 'across' ? 'ArrowRight' : 'ArrowDown';
    fireEvent.keyDown(activeCellButton(), { key });
    const expectedPos = first.cells[1]!;
    expect(activeCellButton().dataset.pos).toBe(posKey(expectedPos.x, expectedPos.y));
    fireEvent.keyDown(activeCellButton(), { key: 'Tab' });
    const second = puzzle.entries[1]!;
    expect(activeLabel()).toContain(`${second.number} ${second.dir}`);
  });

  it('flips direction with Space on a crossing cell', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const counts = new Map<string, number>();
    for (const entry of puzzle.entries) {
      for (const cellPos of entry.cells) {
        const key = posKey(cellPos.x, cellPos.y);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    const crossingKey = [...counts].find(([, n]) => n >= 2)![0];
    const [cx, cy] = crossingKey.split(',').map(Number);
    fireEvent.click(cellButton({ x: cx!, y: cy! }));
    const before = activeLabel();
    fireEvent.keyDown(cellButton({ x: cx!, y: cy! }), { key: ' ' });
    const after = activeLabel();
    expect(after).not.toBe(before);
    expect(`${before} ${after}`).toMatch(/across/);
    expect(`${before} ${after}`).toMatch(/down/);
  });

  it('backspace clears the cell, then steps back and clears there', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const entry = puzzle.entries[0]!;
    focusEntry(entry);
    const foldedByPos = new Map(puzzle.cells.map((c) => [posKey(c.x, c.y), c.folded]));
    fireEvent.keyDown(activeCellButton(), { key: foldedByPos.get(posKey(entry.start.x, entry.start.y))! });
    expect(letterOf(entry.start)).not.toBe('');
    fireEvent.keyDown(activeCellButton(), { key: 'Backspace' });
    expect(letterOf(entry.start)).toBe('');
    expect(activeCellButton().dataset.pos).toBe(posKey(entry.start.x, entry.start.y));
  });

  it('Back to Study leaves without finishing the round', () => {
    const { onFinish, onRoundDone, onExit } = renderGame();
    startGame();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Study' }));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
    expect(onRoundDone).not.toHaveBeenCalled();
  });
});

describe('Crossword finishing', () => {
  it('a revealed word counts as missed: scoring, callbacks and the done screen agree', () => {
    let fakeNow = 1000;
    const puzzle = expectedPuzzle(WORD_CARDS);
    const { onAnswered, onFinish, onRoundDone } = renderGame(WORD_CARDS, { now: () => fakeNow });
    startGame();
    const entry = puzzle.entries[0]!;
    focusEntry(entry);
    fireEvent.click(screen.getByRole('button', { name: 'Hint' }));
    const firstCell = puzzle.cells.find((c) => c.x === entry.start.x && c.y === entry.start.y)!;
    expect(letterOf(entry.start)).toBe(firstCell.letter);
    // Finish the word by typing its remaining letters: completed, but revealed.
    const foldedByPos = new Map(puzzle.cells.map((c) => [posKey(c.x, c.y), c.folded]));
    for (const pos of entry.cells.slice(1)) {
      fireEvent.keyDown(activeCellButton(), { key: foldedByPos.get(posKey(pos.x, pos.y))! });
    }
    expect(onAnswered).not.toHaveBeenCalledWith(entry.cardId, 'correct');

    fakeNow = 11_000;
    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    // 0 solved − 15 for one revealed letter + 110 time bonus at ten seconds.
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith(95);
    expect(onRoundDone).toHaveBeenCalledTimes(1);
    expect(onRoundDone).toHaveBeenCalledWith({
      correct: 0,
      total: puzzle.entries.length,
      missed: puzzle.entries.map((e) => e.cardId)
    });
    expect(onAnswered).toHaveBeenCalledWith(entry.cardId, 'missed');
    expect(onAnswered.mock.calls.filter(([, outcome]) => outcome === 'missed')).toHaveLength(puzzle.entries.length);

    // Done screen: completed grid, then the missed term with its definition.
    expect(screen.getByLabelText('Completed crossword grid')).toBeTruthy();
    const missed = document.querySelector('.play-missed')!.textContent ?? '';
    expect(missed).toContain(entry.term);
    expect(missed).toContain(WORD_CARDS.find((c) => c.id === entry.cardId)!.definition);

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    expect(screen.getByLabelText('Crossword grid')).toBeTruthy();
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('a solved word that is deleted before finishing is reviewed as missed, not correct', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    const { onAnswered, onRoundDone } = renderGame();
    startGame();
    const entry = puzzle.entries[0]!;
    typeWord(puzzle, entry);

    const last = entry.cells[entry.cells.length - 1]!;
    fireEvent.click(cellButton(last));
    fireEvent.keyDown(activeCellButton(), { key: 'Backspace' });
    fireEvent.click(screen.getByRole('button', { name: /done/ }));

    expect(onAnswered).toHaveBeenCalledWith(entry.cardId, 'missed');
    expect(onAnswered).not.toHaveBeenCalledWith(entry.cardId, 'correct');
    expect(onRoundDone).toHaveBeenCalledWith({
      correct: 0,
      total: puzzle.entries.length,
      missed: puzzle.entries.map((e) => e.cardId)
    });
  });

  it('turning the timer off banks the crossword clock instead of counting that time when it comes back on', () => {
    let fakeNow = 1000;
    const puzzle = expectedPuzzle(WORD_CARDS);
    const { onFinish } = renderGame(WORD_CARDS, { now: () => fakeNow });
    startGame();
    fakeNow = 11_000;
    setTimer('Off');
    fakeNow = 111_000;
    setTimer('On');
    typeWord(puzzle, puzzle.entries[0]!);
    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    // Ten timed seconds before the pause: 100 for the word plus a 110-point time bonus.
    expect(onFinish).toHaveBeenCalledWith(210);
  });

  it('calm mode drops the time bonus but keeps the same solve rules', () => {
    let fakeNow = 1000;
    const puzzle = expectedPuzzle(WORD_CARDS);
    const { onFinish } = renderGame(WORD_CARDS, { now: () => fakeNow });
    setTimer('Off');
    startGame();
    typeWord(puzzle, puzzle.entries[0]!);
    fakeNow = 11_000;
    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    expect(onFinish).toHaveBeenCalledWith(100);
  });

  it('Show word fills the word and sends it to Review as missed', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    const { onAnswered } = renderGame();
    startGame();
    const entry = puzzle.entries[0]!;
    focusEntry(entry);
    fireEvent.click(screen.getByRole('button', { name: 'Show word' }));
    for (const pos of entry.cells) expect(letterOf(pos)).not.toBe('');
    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    expect(onAnswered).toHaveBeenCalledWith(entry.cardId, 'missed');
    expect(onAnswered).not.toHaveBeenCalledWith(entry.cardId, 'correct');
  });

  it("I'm done with an untouched grid misses every word exactly once", () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    const { onAnswered, onFinish, onRoundDone } = renderGame();
    startGame();
    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    expect(onRoundDone).toHaveBeenCalledWith({
      correct: 0,
      total: puzzle.entries.length,
      missed: puzzle.entries.map((e) => e.cardId)
    });
    expect(onAnswered.mock.calls).toHaveLength(puzzle.entries.length);
    expect(onFinish).toHaveBeenCalledTimes(1);
    const score = onFinish.mock.calls[0]![0] as number;
    expect(Number.isInteger(score)).toBe(true);
    expect(score).toBeGreaterThanOrEqual(0);
  });
});

describe('Crossword accents', () => {
  const ACCENT_CARDS = [
    card('cafe', 'café', 'A cosy coffee shop'),
    card('leaf', 'leaf', 'A flat green part of a plant'),
    card('tea', 'tea', 'A hot drink made from dried leaves')
  ];

  it('accepts a supplementary-plane letter in a supported crossword term through grid keys', () => {
    const cards = [
      card('yoshino', '𠮷野山', 'Mountain in Nara'),
      card('noda', '野田市', 'City in Chiba'),
      card('tanaka', '田中町', 'Town name'),
      card('nakayama', '中山駅', 'Station name'),
      card('yamakawa', '山川町', 'Town name in Kyushu'),
      card('kawada', '川田駅', 'Station in Tokushima')
    ];
    const puzzle = expectedPuzzle(cards);
    const { onAnswered } = renderGame(cards);
    startGame();
    const entry = puzzle.entries.find((e) => e.cardId === 'yoshino')!;
    typeWord(puzzle, entry);
    for (const pos of entry.cells) expect(letterOf(pos)).not.toBe('');
    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    expect(onAnswered).toHaveBeenCalledWith('yoshino', 'correct');
  });

  it('accepts unaccented typing for accented answers and shows accents when done', () => {
    const puzzle = expectedPuzzle(ACCENT_CARDS);
    const { onAnswered, onRoundDone } = renderGame(ACCENT_CARDS);
    startGame();
    const cafeEntry = puzzle.entries.find((e) => e.cardId === 'cafe')!;
    // typeWord types folded letters, so é is typed as plain "e".
    typeWord(puzzle, cafeEntry);
    expect(document.querySelector('.crossword-feedback')?.textContent).toContain('solved');

    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    expect(onAnswered).toHaveBeenCalledWith('cafe', 'correct');
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 1, total: 3, missed: ['leaf', 'tea'] });
    const accentPos = cafeEntry.cells[cafeEntry.cells.length - 1]!;
    const doneLetter = document
      .querySelector(`.crossword-cell[data-pos="${posKey(accentPos.x, accentPos.y)}"] .crossword-letter`)
      ?.textContent;
    expect(doneLetter).toBe('é');
    expect(document.querySelector('.play-missed')?.textContent).not.toContain('café');
  });
});

/* ── Wave-3 regression tests (written against the fixed behaviour) ────── */

describe('Crossword Tab exit (F1 regression)', () => {
  it('closing settings returns focus to the active crossword cell', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    focusEntry(puzzle.entries[0]!);
    expect(document.activeElement).toBe(activeCellButton());
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const panel = screen.getByRole('region', { name: 'Game settings' });
    fireEvent.keyDown(panel, { key: 'Escape' });
    expect(document.activeElement).toBe(activeCellButton());
  });

  it('Tab past the last clue leaves the grid instead of wrapping, so the controls are reachable', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const last = puzzle.entries[puzzle.entries.length - 1]!;
    focusEntry(last);
    const cell = activeCellButton();
    const notPrevented = fireEvent.keyDown(cell, { key: 'Tab' });
    const focusOutsideGrid = !document.activeElement?.closest('.crossword-grid-wrap');
    // Either the keydown is left to the browser tab order, or focus is
    // moved straight out of the grid: both let a keyboard learner reach
    // Check, Reveal, Delete and "I'm done" by tabbing on.
    expect(notPrevented || focusOutsideGrid).toBe(true);
    // The active clue must not wrap around to the first entry.
    expect(activeLabel()).toContain(`${last.number} ${last.dir}`);
    for (const name of [/^Check$/, /^Hint$/, /^Show word$/, /done/]) {
      expect(screen.getByRole('button', { name }).tabIndex).toBeGreaterThanOrEqual(0);
    }
  });

  it('Shift+Tab before the first clue leaves the grid instead of wrapping', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const first = puzzle.entries[0]!;
    focusEntry(first);
    const cell = activeCellButton();
    const notPrevented = fireEvent.keyDown(cell, { key: 'Tab', shiftKey: true });
    const focusOutsideGrid = !document.activeElement?.closest('.crossword-grid-wrap');
    expect(notPrevented || focusOutsideGrid).toBe(true);
    expect(activeLabel()).toContain(`${first.number} ${first.dir}`);
  });

  it('Tab inside the grid still jumps to the next clue (guard)', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const first = puzzle.entries[0]!;
    const second = puzzle.entries[1]!;
    focusEntry(first);
    const notPrevented = fireEvent.keyDown(activeCellButton(), { key: 'Tab' });
    expect(notPrevented).toBe(false);
    expect(activeLabel()).toContain(`${second.number} ${second.dir}`);
  });
});

describe('Crossword grid cell minimum size (F13 regression)', () => {
  /** Smallest cell width the grid promises, from the inline template or the stylesheet. */
  function minCellFloorPx(grid: HTMLElement): number {
    const inlineMatch = /minmax\(\s*(\d+(?:\.\d+)?)px/.exec(grid.style.gridTemplateColumns ?? '');
    if (inlineMatch) return Number(inlineMatch[1]);
    const css = readFileSync(new URL('../../src/client/styles/crossword.css', import.meta.url), 'utf8');
    const floors: number[] = [];
    for (const match of css.matchAll(/minmax\(\s*(\d+(?:\.\d+)?)px/g)) floors.push(Number(match[1]));
    for (const match of css.matchAll(/\.crossword-(?:grid|cell)\b[^{]*\{[^}]*?min-width:\s*(\d+(?:\.\d+)?)px/g)) floors.push(Number(match[1]));
    return floors.length > 0 ? Math.max(...floors) : 0;
  }

  it('gives wide-grid cells a minimum size instead of shrinking them below about 28px', () => {
    renderGame();
    startGame();
    const grid = document.querySelector<HTMLElement>('.crossword-grid');
    expect(grid, 'playing grid').toBeTruthy();
    expect(minCellFloorPx(grid!)).toBeGreaterThanOrEqual(28);

    fireEvent.click(screen.getByRole('button', { name: /done/ }));
    const doneGrid = screen.getByLabelText('Completed crossword grid') as HTMLElement;
    expect(minCellFloorPx(doneGrid)).toBeGreaterThanOrEqual(28);
  });
});

describe('Crossword solve rewards', () => {
  it('builds a combo, peeks a few letters of another word without filling them, and moves on', () => {
    vi.useFakeTimers();
    try {
      const puzzle = expectedPuzzle(WORD_CARDS);
      renderGame();
      startGame();
      const [first, second] = puzzle.entries as [CrosswordEntry, CrosswordEntry];
      typeWord(puzzle, first);
      const cue = document.querySelector('.crossword-feedback')?.textContent ?? '';
      expect(cue).toContain(`${first.number} ${first.dir} solved`);
      expect(cue).toMatch(/Peek: \d letters? of \d+ (across|down)/);
      const peeked = [...document.querySelectorAll('.crossword-cell.is-peek')];
      expect(peeked.length).toBeGreaterThan(0);
      // A peek is shown, never typed in: the cell still reads as empty and nothing new is solved.
      for (const cell of peeked) expect(cell.getAttribute('aria-label')).toContain('empty');
      expect(solvedCount()).toBe(1);
      // Solving the active word jumps to a word still open.
      expect(activeLabel().startsWith(`${first.number} ${first.dir}`)).toBe(false);

      typeWord(puzzle, second);
      expect(note()).toBe('Combo ×2');

      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(document.querySelectorAll('.crossword-cell.is-peek')).toHaveLength(0);

      fireEvent.click(screen.getByRole('button', { name: 'Hint' }));
      expect(note()).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('pays the combo and peek once per word: deleting and retyping a solved word does not re-reward', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const [first, second] = puzzle.entries as [CrosswordEntry, CrosswordEntry];
    typeWord(puzzle, first);
    typeWord(puzzle, second);
    expect(note()).toBe('Combo ×2');

    // Click the first word's last square, delete its letter and type it back.
    const last = first.cells[first.cells.length - 1]!;
    fireEvent.click(cellButton(last));
    if (!activeLabel().startsWith(`${first.number} ${first.dir}`)) {
      fireEvent.keyDown(cellButton(last), { key: ' ' });
    }
    expect(activeLabel().startsWith(`${first.number} ${first.dir}`)).toBe(true);
    fireEvent.keyDown(activeCellButton(), { key: 'Backspace' });
    expect(letterOf(last)).toBe('');
    const foldedByPos = new Map(puzzle.cells.map((c) => [posKey(c.x, c.y), c.folded]));
    fireEvent.keyDown(activeCellButton(), { key: foldedByPos.get(posKey(last.x, last.y))! });

    // The word is solved again on the board, but the reward is not paid twice.
    expect(letterOf(last)).not.toBe('');
    expect(note()).toBe('Combo ×2');
    const cue = document.querySelector('.crossword-feedback')?.textContent ?? '';
    expect(cue).not.toContain('Peek:');
  });


  it('keeps the pals decorative and has one hold up the solved word\'s first letter', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    renderGame();
    startGame();
    const pals = document.querySelector('.crossword-pals');
    expect(pals?.getAttribute('aria-hidden')).toBe('true');
    expect(document.querySelector('.pal-tile-letter')?.textContent).toBe('?');
    const first = puzzle.entries[0] as CrosswordEntry;
    typeWord(puzzle, first);
    const firstCell = puzzle.cells.find((c) => c.x === first.cells[0]!.x && c.y === first.cells[0]!.y)!;
    expect(document.querySelector('.pal-tile-letter')?.textContent).toBe(firstCell.letter.toUpperCase());
    expect(document.querySelectorAll('.pal.is-cheer').length).toBeGreaterThan(0);
  });

  it('keeps the cursor in a word finished early, so typing it straight through never spills into another word', () => {
    const puzzle = expectedPuzzle(WORD_CARDS);
    const lastKey = (e: CrosswordEntry) => posKey(e.cells[e.cells.length - 1]!.x, e.cells[e.cells.length - 1]!.y);
    // A word whose last square another word crosses: solving that one first fills it.
    const pair = puzzle.entries
      .map((word) => ({ word, crossing: puzzle.entries.find((o) => o.key !== word.key && o.cells.some((c) => posKey(c.x, c.y) === lastKey(word))) }))
      .find((p) => p.crossing);
    expect(pair, 'a word with a crossed last square').toBeDefined();
    const { word, crossing } = pair as { word: CrosswordEntry; crossing: CrosswordEntry };
    renderGame();
    startGame();
    typeWord(puzzle, crossing);
    typeWord(puzzle, word);
    const mine = new Set([...word.cells, ...crossing.cells].map((c) => posKey(c.x, c.y)));
    for (const cell of puzzle.cells) {
      // Read the typed state, not the face: a reward peek may show a letter in an empty square.
      if (!mine.has(posKey(cell.x, cell.y))) expect(cellButton(cell).getAttribute('aria-label'), `square ${posKey(cell.x, cell.y)}`).toMatch(/, empty$/);
    }
    expect(solvedCount()).toBe(2);
  });

  it('names word lengths in plain words', () => {
    renderGame();
    startGame();
    expect(activeLabel()).toMatch(/\d+ letters$/);
  });

  it('draws each answer as tiles, grouped by word, that show the letters typed so far', () => {
    const cards = [...WORD_CARDS, card('nova', 'red giant', 'A huge cool star late in its life')];
    const entry = expectedPuzzle(cards).entries.find((e) => e.enumeration === '3 + 5 letters')!;
    renderGame(cards);
    startGame();
    const clue = [...document.querySelectorAll<HTMLElement>('.crossword-clue')].find((el) => el.textContent?.includes('A huge cool star'))!;
    const words = () => [...clue.querySelectorAll('.crossword-shape-word')].map((word) => [word.querySelectorAll('i').length, word.querySelectorAll('.is-in').length]);
    expect(words()).toEqual([[3, 0], [5, 0]]);
    expect(clue.textContent).toContain('3 + 5 letters');
    typeWord(expectedPuzzle(cards), entry);
    expect(words()).toEqual([[3, 3], [5, 5]]);
    expect(clue.querySelector('.crossword-shape')!.textContent).toMatch(/^redgiant$/i);
  });
});

describe('Crossword word breaks', () => {
  it('rules a heavy line after each word of a multi-word answer, and nowhere else', () => {
    const cards = [...WORD_CARDS, card('nova', 'red giant', 'A huge cool star late in its life')];
    const puzzle = expectedPuzzle(cards);
    const entry = puzzle.entries.find((e) => e.enumeration === '3 + 5 letters');
    expect(entry, 'two-word answer placed').toBeTruthy();
    renderGame(cards);
    startGame();
    const cls = entry!.dir === 'across' ? 'is-break-across' : 'is-break-down';
    const marked = [...document.querySelectorAll<HTMLElement>(`.crossword-cell.${cls}`)].map((el) => el.dataset.pos);
    expect(marked).toEqual([posKey(entry!.cells[2].x, entry!.cells[2].y)]);
  });
});

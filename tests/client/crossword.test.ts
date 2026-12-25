import { describe, expect, it } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import {
  CROSSWORD_GRID_LIMIT,
  CROSSWORD_GRID_WIDE_LIMIT,
  CROSSWORD_MAX_WORDS,
  analyseTerm,
  buildCrossword,
  clampClueText,
  crosswordEligible,
  crosswordScore,
  entryIsCorrect,
  foldLetter,
  foldText,
  maskClue,
  posKey,
  timeBonus,
  usableCandidates,
  type CrosswordCandidate,
  type CrosswordPuzzle
} from '../../src/client/crossword';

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

const WORD_CARDS = [
  card('planet', 'planet', 'A large round body circling a sun-like centre'),
  card('orbit', 'orbit', 'The curved path of one body around another'),
  card('star', 'star', 'A huge ball of hot glowing gas'),
  card('comet', 'comet', 'An icy body with a glowing tail'),
  card('lunar', 'lunar', 'Relating to the Moon'),
  card('solar', 'solar', 'Relating to the Sun')
];

function candidatesOf(cards: readonly StudyCard[]): CrosswordCandidate[] {
  return usableCandidates(cards).candidates;
}

function candidateOf(term: string): CrosswordCandidate {
  const [found] = candidatesOf([card('x', term, 'A definition that stays plain')]);
  expect(found, term).toBeTruthy();
  return found!;
}

/** Independent legality oracle: re-derives the rules from the finished puzzle alone. */
function expectLegalPuzzle(puzzle: CrosswordPuzzle, candidates: readonly CrosswordCandidate[]): void {
  const byCard = new Map(candidates.map((c) => [c.cardId, c]));
  const occupied = new Map(puzzle.cells.map((c) => [posKey(c.x, c.y), c]));
  const entryAt = (x: number, y: number, dir: 'across' | 'down') =>
    puzzle.entries.find((e) => e.dir === dir && e.cells.some((c) => c.x === x && c.y === y));

  // Numbering: starts numbered row-major, 1..N with no gaps.
  const starts = new Set(puzzle.entries.map((e) => posKey(e.start.x, e.start.y)));
  let expectedNumber = 1;
  const rowMajor = [...puzzle.cells].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const cell of rowMajor) {
    if (starts.has(posKey(cell.x, cell.y))) expect(cell.number).toBe(expectedNumber++);
    else expect(cell.number).toBeNull();
  }

  for (const entry of puzzle.entries) {
    const candidate = byCard.get(entry.cardId);
    expect(candidate, entry.term).toBeTruthy();
    expect(entry.length).toBe(candidate!.foldedLetters.length);
    expect(entry.clue).toBe(maskClue(candidate!.definition, candidate!));
    const dx = entry.dir === 'across' ? 1 : 0;
    const dy = entry.dir === 'down' ? 1 : 0;
    entry.cells.forEach((cellPos, i) => {
      expect(cellPos.x).toBe(entry.start.x + dx * i);
      expect(cellPos.y).toBe(entry.start.y + dy * i);
      expect(occupied.get(posKey(cellPos.x, cellPos.y))?.folded).toBe(candidate!.foldedLetters[i]);
    });
    // Nothing jammed against either end.
    const before = occupied.get(posKey(entry.start.x - dx, entry.start.y - dy));
    const afterPos = entry.cells[entry.cells.length - 1]!;
    const after = occupied.get(posKey(afterPos.x + dx, afterPos.y + dy));
    expect(before).toBeUndefined();
    expect(after).toBeUndefined();
    // No letter touching the word's side unless a crossing word owns both cells.
    const perp: Array<[number, number]> = entry.dir === 'across' ? [[0, 1], [0, -1]] : [[1, 0], [-1, 0]];
    const perpDir = entry.dir === 'across' ? 'down' : 'across';
    for (const cellPos of entry.cells) {
      for (const [px, py] of perp) {
        const nx = cellPos.x + px!;
        const ny = cellPos.y + py!;
        if (!occupied.has(posKey(nx, ny))) continue;
        const crossingHere = entryAt(cellPos.x, cellPos.y, perpDir);
        const crossingThere = entryAt(nx, ny, perpDir);
        expect(crossingHere, `side touch at ${cellPos.x},${cellPos.y}`).toBeTruthy();
        expect(crossingThere).toBe(crossingHere);
      }
    }
  }
  // Every entry's card appears once; placed plus unplaced covers the candidates.
  expect(new Set(puzzle.entries.map((e) => e.cardId)).size).toBe(puzzle.entries.length);
  expect(puzzle.entries.length + puzzle.unplaced.length).toBe(candidates.length);
}

describe('foldLetter and foldText', () => {
  it('folds case and accents away', () => {
    expect(foldLetter('É')).toBe('e');
    expect(foldLetter('é')).toBe('e');
    expect(foldLetter('Ñ')).toBe('n');
    expect(foldLetter('ü')).toBe('u');
    expect(foldText('CAFÉ')).toBe('cafe');
    expect(foldText('Niño')).toBe('nino');
  });

  it('keeps Greek letters and unifies sigma', () => {
    expect(foldText('Δ')).toBe('δ');
    expect(foldText('Σς')).toBe('σσ');
  });
});

describe('analyseTerm', () => {
  it('accepts plain, multi-word, hyphenated, apostrophe and accented terms', () => {
    expect(analyseTerm('  planet ')).toEqual({ letters: [...'planet'], enumeration: '6 letters' });
    expect(analyseTerm('black hole')).toEqual({ letters: [...'blackhole'], enumeration: '5 + 4 letters' });
    expect(analyseTerm('mother-in-law')).toEqual({ letters: [...'motherinlaw'], enumeration: '6-2-3 letters' });
    expect(analyseTerm("don't")).toEqual({ letters: [...'dont'], enumeration: '4 letters' });
    expect(analyseTerm('café')).toEqual({ letters: [...'café'], enumeration: '4 letters' });
    expect(analyseTerm('Δv')).toEqual({ letters: ['Δ', 'v'], enumeration: '2 letters' });
    expect(analyseTerm('go')).toEqual({ letters: ['g', 'o'], enumeration: '2 letters' });
    expect(analyseTerm('abcdefghijklmno')).toMatchObject({ enumeration: '15 letters' });
  });

  it('refuses formulas, numbers and code as symbols', () => {
    for (const term of ['H2O', 'x^2', 'e=mc2', 'C++', '`if`', '$x$', '123', 'a/b', 'hello_world', '**bold**', '']) {
      expect(analyseTerm(term), term).toEqual({ reason: 'symbols' });
    }
  });

  it('refuses terms outside 2–15 letters', () => {
    expect(analyseTerm('a')).toEqual({ reason: 'too-short' });
    expect(analyseTerm('abcdefghijklmnop')).toEqual({ reason: 'too-long' });
  });
});

describe('usableCandidates and crosswordEligible', () => {
  it('keeps usable cards in order and reports skips with reasons', () => {
    const { candidates, skipped } = usableCandidates([
      card('a', 'planet', 'A large body'),
      card('b', 'H2O', 'Water'),
      card('c', 'x', 'One letter'),
      card('d', 'abcdefghijklmnop', 'Too long'),
      card('e', 'comet', '   ')
    ]);
    expect(candidates.map((c) => c.cardId)).toEqual(['a']);
    expect(skipped).toEqual([
      { cardId: 'b', term: 'H2O', reason: 'symbols' },
      { cardId: 'c', term: 'x', reason: 'too-short' },
      { cardId: 'd', term: 'abcdefghijklmnop', reason: 'too-long' },
      { cardId: 'e', term: 'comet', reason: 'no-clue' }
    ]);
  });

  it('dedupes answers that differ only by case, accents or spacing', () => {
    const { candidates, skipped } = usableCandidates([
      card('a', 'café', 'First'),
      card('b', 'cafe', 'Second'),
      card('c', 'BLACK HOLE', 'Third'),
      card('d', 'black  hole', 'Fourth')
    ]);
    expect(candidates.map((c) => c.cardId)).toEqual(['a', 'c']);
    expect(skipped.map((s) => [s.cardId, s.reason])).toEqual([
      ['b', 'duplicate'],
      ['d', 'duplicate']
    ]);
  });

  it('ignores a repeated card id', () => {
    const { candidates, skipped } = usableCandidates([card('a', 'planet', 'One'), card('a', 'comet', 'Two')]);
    expect(candidates.map((c) => c.term)).toEqual(['planet']);
    expect(skipped).toEqual([]);
  });

  it('needs at least three usable terms', () => {
    expect(crosswordEligible([])).toBe(false);
    expect(crosswordEligible(WORD_CARDS.slice(0, 2))).toBe(false);
    expect(crosswordEligible(WORD_CARDS.slice(0, 3))).toBe(true);
    expect(crosswordEligible([card('a', 'H2O', 'x'), card('b', 'x^2', 'y'), card('c', 'C++', 'z')])).toBe(false);
  });
});

describe('maskClue', () => {
  it('masks whole-word occurrences, case-insensitively', () => {
    const cell = candidateOf('cell');
    expect(maskClue('The Cell is the smallest unit', cell)).toBe('The ___ is the smallest unit');
    expect(maskClue('Cells divide', cell)).toBe('___ divide');
    expect(maskClue('A cell, a cell!', cell)).toBe('A ___, a ___!');
    expect(maskClue('**cell** wall', cell)).toBe('**___** wall');
  });

  it('handles terms named like Object.prototype members (a Java set crashed Study)', () => {
    expect(maskClue('A constructor builds the object', candidateOf('constructor'))).toBe('A ___ builds the object');
    expect(maskClue('toString returns text', candidateOf('toString'))).toBe('___ returns text');
    expect(maskClue('Every hasOwnProperty call', candidateOf('hasOwnProperty'))).toBe('Every ___ call');
  });

  it('masks -ies, -is→-es and irregular plurals, whole word only', () => {
    expect(maskClue('Analyses compare samples', candidateOf('analysis'))).toBe('___ compare samples');
    expect(maskClue('Children grow', candidateOf('child'))).toBe('___ grow');
    expect(maskClue('Feet and a foot', candidateOf('foot'))).toBe('___ and a ___');
    expect(maskClue('Bacteria divide; bacterial walls', candidateOf('bacterium'))).toBe('___ divide; bacterial walls');
    expect(maskClue('Cities grow', candidateOf('city'))).toBe('___ grow');
    expect(maskClue('Days pass', candidateOf('day'))).toBe('___ pass');
    expect(maskClue('Childish games', candidateOf('child'))).toBe('Childish games');
  });

  it('masks accent-insensitively', () => {
    expect(maskClue('A cafe in Paris', candidateOf('café'))).toBe('A ___ in Paris');
    expect(maskClue('A café in Paris', usableCandidates([card('x', 'cafe', 'd')]).candidates[0]!)).toBe('A ___ in Paris');
  });

  it('masks multi-word answers as one blank, spaces and hyphens alike', () => {
    const blackHole = candidateOf('black hole');
    expect(maskClue('A black hole pulls hard', blackHole)).toBe('A ___ pulls hard');
    expect(maskClue('A black-hole pulls hard', blackHole)).toBe('A ___ pulls hard');
    expect(maskClue('A blackhole pulls hard', blackHole)).toBe('A ___ pulls hard');
    expect(maskClue('A black tunnel', blackHole)).toBe('A black tunnel');
  });

  it('leaves the definition untouched when the answer never appears', () => {
    expect(maskClue('No leak here', candidateOf('planet'))).toBe('No leak here');
  });
});

describe('clampClueText', () => {
  it('passes short text through and cuts long text at a word boundary', () => {
    expect(clampClueText('short clue')).toEqual({ text: 'short clue', truncated: false });
    const long = `${'word '.repeat(60).trim()}`;
    const clamped = clampClueText(long);
    expect(clamped.truncated).toBe(true);
    expect(clamped.text.endsWith('…')).toBe(true);
    expect(clamped.text.length).toBeLessThanOrEqual(161);
    expect(long.startsWith(clamped.text.slice(0, -1).trimEnd())).toBe(true);
  });
});

describe('buildCrossword', () => {
  it('is deterministic for the same cards and seed', () => {
    const candidates = candidatesOf(WORD_CARDS);
    const a = buildCrossword(candidates, mulberry32(42));
    const b = buildCrossword(candidates, mulberry32(42));
    expect(a).not.toBeNull();
    expect(a).toEqual(b);
  });

  it('places crossing words legally under standard numbering', () => {
    const candidates = candidatesOf(WORD_CARDS);
    const puzzle = buildCrossword(candidates, mulberry32(42))!;
    expect(puzzle.entries.length).toBeGreaterThanOrEqual(3);
    expect(puzzle.width).toBeLessThanOrEqual(CROSSWORD_GRID_LIMIT);
    expect(puzzle.height).toBeLessThanOrEqual(CROSSWORD_GRID_LIMIT);
    expect(puzzle.intersections).toBeGreaterThan(0);
    expectLegalPuzzle(puzzle, candidates);
  });

  it('stays legal and deterministic across seeds', () => {
    const candidates = candidatesOf(WORD_CARDS);
    for (const seed of [1, 7, 99, 12345]) {
      const puzzle = buildCrossword(candidates, mulberry32(seed))!;
      expectLegalPuzzle(puzzle, candidates);
      expect(puzzle.width).toBeLessThanOrEqual(CROSSWORD_GRID_WIDE_LIMIT);
      expect(puzzle.height).toBeLessThanOrEqual(CROSSWORD_GRID_WIDE_LIMIT);
    }
  });

  it('leaves unconnectable words unplaced instead of forcing them in', () => {
    const candidates = candidatesOf([card('a', 'cat', 'A pet'), card('b', 'dog', 'Another pet'), card('c', 'sun', 'Our star')]);
    const puzzle = buildCrossword(candidates, mulberry32(3))!;
    expect(puzzle.entries.length).toBe(1);
    expect(puzzle.unplaced).toHaveLength(2);
    expectLegalPuzzle(puzzle, candidates);
  });

  it('aims for at most twelve words and respects the wide cap', () => {
    const words = [
      'planet', 'orbit', 'star', 'comet', 'lunar', 'solar', 'venus', 'earth', 'mars', 'jupiter',
      'saturn', 'neptune', 'mercury', 'galaxy', 'nebula', 'quasar', 'meteor', 'eclipse', 'gravity', 'photon'
    ];
    const candidates = candidatesOf(words.map((w, i) => card(`w${i}`, w, `Definition ${i}`)));
    const puzzle = buildCrossword(candidates, mulberry32(11))!;
    expect(puzzle.entries.length).toBeLessThanOrEqual(CROSSWORD_MAX_WORDS);
    expect(puzzle.width).toBeLessThanOrEqual(CROSSWORD_GRID_WIDE_LIMIT);
    expect(puzzle.height).toBeLessThanOrEqual(CROSSWORD_GRID_WIDE_LIMIT);
    expectLegalPuzzle(puzzle, candidates);
  });

  it('returns null with no candidates', () => {
    expect(buildCrossword([], mulberry32(1))).toBeNull();
  });

  it('builds a 40-term grid fast', { retry: 2 }, () => {
    const words = [
      'planet', 'orbit', 'star', 'comet', 'lunar', 'solar', 'venus', 'earth', 'mars', 'jupiter',
      'saturn', 'neptune', 'mercury', 'galaxy', 'nebula', 'quasar', 'asteroid', 'meteor', 'eclipse',
      'gravity', 'photon', 'proton', 'neutron', 'electron', 'atom', 'molecule', 'organism', 'bacteria',
      'virus', 'protein', 'enzyme', 'gene', 'chromosome', 'mitosis', 'meiosis', 'habitat', 'ecosystem',
      'climate', 'volcano', 'glacier'
    ];
    const candidates = candidatesOf(words.map((w, i) => card(`w${i}`, w, `Definition ${i}`)));
    expect(candidates).toHaveLength(40);
    const started = Date.now();
    const puzzle = buildCrossword(candidates, mulberry32(7))!;
    const elapsed = Date.now() - started;
    expect(puzzle.entries.length).toBeGreaterThanOrEqual(3);
    expect(elapsed).toBeLessThan(150);
  });
});

describe('entryIsCorrect', () => {
  it('compares folded letters, accents and case aside', () => {
    const candidates = candidatesOf(WORD_CARDS);
    const puzzle = buildCrossword(candidates, mulberry32(42))!;
    const entry = puzzle.entries[0]!;
    const foldedByPos = new Map(puzzle.cells.map((c) => [posKey(c.x, c.y), c.folded]));
    const answer = new Map(entry.cells.map((c) => [posKey(c.x, c.y), foldedByPos.get(posKey(c.x, c.y))!]));
    expect(entryIsCorrect(puzzle, entry, answer)).toBe(true);
    const upper = new Map([...answer].map(([k, v]) => [k, v.toUpperCase()]));
    expect(entryIsCorrect(puzzle, entry, upper)).toBe(true);
    const missing = new Map(answer);
    missing.delete(posKey(entry.cells[0]!.x, entry.cells[0]!.y));
    expect(entryIsCorrect(puzzle, entry, missing)).toBe(false);
    const wrong = new Map(answer);
    wrong.set(posKey(entry.cells[0]!.x, entry.cells[0]!.y), 'q');
    expect(entryIsCorrect(puzzle, entry, wrong)).toBe(false);
  });
});

describe('crosswordScore and timeBonus', () => {
  it('scores 100 per solved word minus reveals and checks', () => {
    expect(crosswordScore({ solved: 2, revealedLetters: 0, checks: 0, elapsedMs: 0, calm: true })).toBe(200);
    expect(crosswordScore({ solved: 1, revealedLetters: 2, checks: 3, elapsedMs: 12345, calm: true })).toBe(55);
    expect(crosswordScore({ solved: 0, revealedLetters: 10, checks: 10, elapsedMs: 0, calm: true })).toBe(0);
  });

  it('adds a decaying time bonus outside calm mode only', () => {
    expect(timeBonus(0, false)).toBe(0);
    expect(timeBonus(1000, false)).toBe(119);
    expect(timeBonus(10_000, false)).toBe(110);
    expect(timeBonus(120_000, false)).toBe(0);
    expect(timeBonus(5_000, true)).toBe(0);
    expect(crosswordScore({ solved: 1, revealedLetters: 0, checks: 0, elapsedMs: 10_000, calm: false })).toBe(210);
    expect(crosswordScore({ solved: 1, revealedLetters: 0, checks: 0, elapsedMs: 10_000, calm: true })).toBe(100);
  });
});

/* ── Wave-3 regression tests (written against the fixed behaviour) ────── */

describe('maskClue inflected answers (F12 regression)', () => {
  it('masks plural and possessive whole words of the answer', () => {
    const cell = candidateOf('cell');
    expect(maskClue('Cells divide', cell)).toBe('___ divide');
    expect(maskClue('The cells divide rapidly', cell)).toBe('The ___ divide rapidly');
    expect(maskClue("The cell's wall is thick", cell)).toBe('The ___ wall is thick');
    expect(maskClue('Celles divide', cell)).toBe('___ divide');
    const klass = candidateOf('class');
    expect(maskClue('Classes meet daily', klass)).toBe('___ meet daily');
  });

  it('leaves longer unrelated words that merely start with the answer (guard)', () => {
    expect(maskClue('A cellular process runs', candidateOf('cell'))).toBe('A cellular process runs');
    expect(maskClue('A classic example', candidateOf('class'))).toBe('A classic example');
  });
});

describe('NFD accented terms in Crossword (F6 regression)', () => {
  const nfdCafe = 'cafe\u0301';

  it('analyseTerm accepts decomposed café as four letters, not symbols', () => {
    expect(analyseTerm(nfdCafe)).toEqual({ letters: ['c', 'a', 'f', '\u00e9'], enumeration: '4 letters' });
  });

  it('usableCandidates keeps the NFD term as a usable candidate', () => {
    const { candidates, skipped } = usableCandidates([
      card('a', nfdCafe, 'A coffee house'),
      card('b', 'dog', 'A pet'),
      card('c', 'sun', 'Our star')
    ]);
    expect(candidates.map((c) => c.cardId)).toEqual(['a', 'b', 'c']);
    expect(skipped).toEqual([]);
    expect(candidates[0]?.folded).toBe('cafe');
    expect(candidates[0]?.enumeration).toBe('4 letters');
  });
});

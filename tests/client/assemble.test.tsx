// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import {
  ASSEMBLE_MIN_CARDS,
  assembleEligible,
  assemblePoints,
  assembleRevealText,
  buildAssembleRound,
  classifyTerm,
  decoyCountForIndex,
  isCorrectAssembly,
  speedBonus,
  tokenizeTerm,
  usableAssembleCards,
  wrongPiecePositions,
  type AssembleToken
} from '../../src/client/assemble';
import Assemble from '../../src/client/components/Assemble';
import { clientStorage } from '../../src/client/clientStorage';
import { count } from './playing';

// A prior round may have saved a choice; each scenario starts with its own default.
beforeEach(() => clientStorage.removeItem('blanklearn:game-settings:v1'));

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

const texts = (tokens: readonly AssembleToken[]): string[] => tokens.map((t) => t.text);

describe('tokenizeTerm: chemical formulas and equations', () => {
  it('breaks C6H12O6 into elements and subscript counts', () => {
    const tokens = tokenizeTerm('C6H12O6');
    expect(texts(tokens)).toEqual(['C', '6', 'H', '12', 'O', '6']);
    expect(tokens.map((t) => t.kind)).toEqual(['element', 'count', 'element', 'count', 'element', 'count']);
    expect(tokens.filter((t) => t.kind === 'count').every((t) => t.sub)).toBe(true);
    expect(classifyTerm('C6H12O6')).toBe('chemical');
  });

  it('reads an equation with coefficients on the baseline', () => {
    const tokens = tokenizeTerm('2H2 + O2 -> 2H2O');
    expect(texts(tokens)).toEqual(['2', 'H', '2', '+', 'O', '2', '->', '2', 'H', '2', 'O']);
    expect(tokens[0]).toMatchObject({ text: '2', kind: 'count' });
    expect(tokens[0]?.sub).toBeUndefined();
    expect(tokens[2]).toMatchObject({ text: '2', sub: true });
  });

  it('keeps parentheses and their count together in Ca(OH)2', () => {
    expect(texts(tokenizeTerm('Ca(OH)2'))).toEqual(['Ca', '(', 'O', 'H', ')', '2']);
    expect(tokenizeTerm('Ca(OH)2').at(-1)).toMatchObject({ text: '2', kind: 'count', sub: true });
  });

  it('reads a charge as its own superscript piece in SO4^2-', () => {
    const tokens = tokenizeTerm('SO4^2-');
    expect(texts(tokens)).toEqual(['S', 'O', '4', '^', '2-']);
    expect(tokens.at(-1)).toMatchObject({ text: '2-', kind: 'charge', sup: true });
    expect(texts(tokenizeTerm('Fe^3+'))).toEqual(['Fe', '^', '3+']);
  });

  it('folds Unicode subscripts and superscripts to plain digits', () => {
    expect(texts(tokenizeTerm('H₂O'))).toEqual(['H', '2', 'O']);
    expect(tokenizeTerm('H₂O')[1]).toMatchObject({ kind: 'count', sub: true });
    expect(texts(tokenizeTerm('SO₄²⁻'))).toEqual(['S', 'O', '4', '2-']);
    expect(tokenizeTerm('SO₄²⁻').at(-1)).toMatchObject({ kind: 'charge', sup: true });
  });

  it('treats a bare formula with real elements as chemical, and a word as a word', () => {
    expect(texts(tokenizeTerm('NaCl'))).toEqual(['Na', 'Cl']);
    expect(classifyTerm('NaCl')).toBe('chemical');
    expect(classifyTerm('Water')).toBe('word');
    expect(texts(tokenizeTerm('Water')).join('')).toBe('Water');
  });
});

describe('tokenizeTerm: maths', () => {
  it('breaks E = mc^2 into variables, operators and a superscript exponent', () => {
    const tokens = tokenizeTerm('E = mc^2');
    expect(texts(tokens)).toEqual(['E', '=', 'm', 'c', '^', '2']);
    expect(tokens.at(-1)).toMatchObject({ kind: 'number', sup: true });
    expect(classifyTerm('E = mc^2')).toBe('math');
  });

  it('breaks a^2 + b^2 = c^2 and F = ma the same way', () => {
    expect(texts(tokenizeTerm('a^2 + b^2 = c^2'))).toEqual(['a', '^', '2', '+', 'b', '^', '2', '=', 'c', '^', '2']);
    expect(texts(tokenizeTerm('F = ma'))).toEqual(['F', '=', 'm', 'a']);
    expect(classifyTerm('F = ma')).toBe('math');
  });

  it('ignores $ wrappers and keeps known functions whole', () => {
    expect(texts(tokenizeTerm('$E = mc^2$'))).toEqual(texts(tokenizeTerm('E = mc^2')));
    const tokens = tokenizeTerm('sin(x) + 1');
    expect(texts(tokens)).toEqual(['sin', '(', 'x', ')', '+', '1']);
    expect(tokens[0]).toMatchObject({ kind: 'function' });
  });

  it('flags a subscript after _', () => {
    const tokens = tokenizeTerm('x_1 + y_2');
    expect(texts(tokens)).toEqual(['x', '_', '1', '+', 'y', '_', '2']);
    expect(tokens[2]).toMatchObject({ text: '1', sub: true });
    expect(tokens[6]).toMatchObject({ text: '2', sub: true });
  });
});

describe('tokenizeTerm: words, chunks and code', () => {
  it('gives multi-word terms one piece per word, binomials included', () => {
    expect(texts(tokenizeTerm('Homo sapiens'))).toEqual(['Homo', 'sapiens']);
    expect(tokenizeTerm('Homo sapiens').every((t) => t.kind === 'word')).toBe(true);
    expect(texts(tokenizeTerm('unit of measurement'))).toEqual(['unit', 'of', 'measurement']);
    expect(classifyTerm('Homo sapiens')).toBe('words');
  });

  it('chunks photosynthesis near syllable boundaries, at least two letters a piece', () => {
    const tokens = tokenizeTerm('photosynthesis');
    expect(texts(tokens)).toEqual(['pho', 'to', 'syn', 'the', 'sis']);
    expect(tokens.every((t) => t.kind === 'chunk' && t.text.length >= 2)).toBe(true);
    expect(texts(tokens).join('')).toBe('photosynthesis');
  });

  it('chunks other long words into 3–5 pieces that rejoin exactly', () => {
    for (const word of ['chlorophyll', 'mitochondria', 'respiration', 'biodiversity', 'supercalifragilistic']) {
      const tokens = tokenizeTerm(word);
      expect(tokens.length).toBeGreaterThanOrEqual(3);
      expect(tokens.length).toBeLessThanOrEqual(5);
      expect(texts(tokens).join('')).toBe(word);
      expect(tokens.every((t) => t.text.length >= 2)).toBe(true);
    }
    expect(texts(tokenizeTerm('enzyme'))).toHaveLength(3);
    expect(texts(tokenizeTerm('atom'))).toHaveLength(2);
  });

  it('falls back to letters for one-, two- and three-letter terms', () => {
    expect(texts(tokenizeTerm('x'))).toEqual(['x']);
    expect(texts(tokenizeTerm('go'))).toEqual(['g', 'o']);
    expect(tokenizeTerm('go').every((t) => t.kind === 'letter')).toBe(true);
    expect(texts(tokenizeTerm('cat'))).toEqual(['c', 'a', 't']);
  });

  it('splits code-like terms on symbols and keeps identifiers whole', () => {
    expect(texts(tokenizeTerm('print(x);'))).toEqual(['print', '(', 'x', ')', ';']);
    expect(classifyTerm('print(x);')).toBe('code');
    expect(texts(tokenizeTerm('`obj.method()`'))).toEqual(['obj', '.', 'method', '(', ')']);
    expect(texts(tokenizeTerm('my_func(x);'))).toEqual(['my_func', '(', 'x', ')', ';']);
  });

  it('consumes dollar signs in code identifiers instead of stalling', () => {
    expect(texts(tokenizeTerm('int $count = 3;'))).toEqual(['int', '$count', '=', '3', ';']);
    expect(texts(tokenizeTerm('total$USD++;'))).toEqual(['total$USD', '++', ';']);
    expect(texts(tokenizeTerm('`$`'))).toEqual(['$']);
    const imported = [card('java1', 'int $count = 3;', 'declare a counter'), card('java2', 'ArrayList', 'resizable array'), card('java3', 'Recursion', 'a self-calling function')];
    expect(assembleEligible(imported)).toBe(true);
    expect(buildAssembleRound(imported, mulberry32(1)).find((entry) => entry.card.id === 'java1')?.answer.map((token) => token.text)).toEqual(['int', '$count', '=', '3', ';']);
  });

  it('preserves literal paired dollar signs in code tiles and the answer reveal', () => {
    const term = '`int $a = $b;`';
    expect(texts(tokenizeTerm(term))).toEqual(['int', '$a', '=', '$b', ';']);
    expect(assembleRevealText(term)).toBe('int $a = $b;');
    expect(texts(tokenizeTerm('`value$USD = total$EUR;`'))).toEqual(['value$USD', '=', 'total$EUR', ';']);
    expect(texts(tokenizeTerm('$x^2$'))).toEqual(['x', '^', '2']);
    expect(assembleRevealText('$x^2$')).toBe('x^2');
    expect(assembleRevealText('Calculate $x^2$;')).toBe('Calculate x^2;');
    expect(assembleRevealText('Use `$count` for $x^2$')).toBe('Use $count for x^2');
    expect(assembleRevealText('price $5 and $10')).toBe('price $5 and $10');
  });

  it('keeps hyphenated parts as words with the hyphens between them', () => {
    expect(texts(tokenizeTerm('mother-in-law'))).toEqual(['mother', '-', 'in', '-', 'law']);
  });

  it('handles accents and very long phrases sensibly', () => {
    expect(texts(tokenizeTerm('café')).join('')).toBe('café');
    const phrase = 'a very long multi word phrase term here now';
    const tokens = tokenizeTerm(phrase);
    expect(tokens.length).toBeLessThanOrEqual(6);
    expect(texts(tokens).join(' ')).toBe(phrase);
  });

  it('returns no pieces for an empty term', () => {
    expect(tokenizeTerm('')).toEqual([]);
    expect(tokenizeTerm('   ')).toEqual([]);
    expect(tokenizeTerm('$$')).toEqual([]);
  });
});

const formulaCards = [
  card('h2o', 'H2O', 'water'),
  card('co2', 'CO2', 'carbon dioxide'),
  card('ch4', 'CH4', 'methane'),
  card('nacl', 'NaCl', 'table salt'),
  card('o2', 'O2', 'oxygen gas'),
  card('nh3', 'NH3', 'ammonia'),
  card('cao', 'CaO', 'calcium oxide'),
  card('h2so4', 'H2SO4', 'sulfuric acid')
];

describe('buildAssembleRound', () => {
  it('deals each picked card once, with its answer pieces on the bench', () => {
    const round = buildAssembleRound(formulaCards, mulberry32(42));
    expect(round).toHaveLength(formulaCards.length);
    expect(new Set(round.map((entry) => entry.card.id)).size).toBe(round.length);
    for (const entry of round) {
      const real = entry.tiles.filter((tile) => !tile.decoy).sort((a, b) => (a.answerIndex ?? 0) - (b.answerIndex ?? 0));
      expect(texts(real)).toEqual(texts(entry.answer));
      expect(texts(entry.answer)).toEqual(texts(tokenizeTerm(entry.card.term)));
    }
  });

  it('is deterministic for a seeded random', () => {
    expect(buildAssembleRound(formulaCards, mulberry32(7))).toEqual(buildAssembleRound(formulaCards, mulberry32(7)));
  });

  it('ramps decoys: two from the first card, then three, then four, from other cards', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 9].map(decoyCountForIndex)).toEqual([2, 2, 2, 3, 3, 3, 4, 4]);
    const round = buildAssembleRound(formulaCards, mulberry32(11));
    round.forEach((entry, i) => {
      const decoys = entry.tiles.filter((tile) => tile.decoy);
      expect(decoys).toHaveLength(decoyCountForIndex(i));
      for (const decoy of decoys) {
        // A decoy is another card's piece, and never a copy of this answer.
        expect(texts(entry.answer)).not.toContain(decoy.text);
        const fromOthers = formulaCards
          .filter((other) => other.id !== entry.card.id)
          .flatMap((other) => texts(tokenizeTerm(other.term)));
        expect(fromOthers).toContain(decoy.text);
      }
      expect(new Set(decoys.map((tile) => tile.text)).size).toBe(decoys.length);
    });
  });

  const biology = ['Catabolism', 'Anabolism', 'Glycolysis', 'Pyruvate', 'Cytoplasm', 'ATP', 'NADH', 'Krebs cycle', 'Electron transport chain'].map((term) => card(term, term, `about ${term}`));
  const deals = (cards: StudyCard[]) => Array.from({ length: 40 }, (_, seed) => buildAssembleRound(cards, mulberry32(seed))).flat();
  const decoysOf = (entry: ReturnType<typeof deals>[number]) => entry.tiles.filter((tile) => tile.decoy);

  it('gives a capital first piece a capital rival, so the capital does not give it away', () => {
    const rounds = deals(biology).filter((entry) => entry.card.term === 'Catabolism');
    expect(rounds.length).toBeGreaterThan(20);
    for (const entry of rounds) expect(decoysOf(entry).some((tile) => /^\p{Lu}\p{Ll}/u.test(tile.text))).toBe(true);
  });

  it('never offers a decoy the answer itself continues with ("Cat" for Ca-ta-bo-lism)', () => {
    for (const entry of deals([...biology, card('cat', 'Cat naps', 'short sleeps'), card('bolt', 'Bol', 'a bowl')])) {
      const rests = entry.answer.map((_, i) => texts(entry.answer.slice(i)).join('').toLowerCase());
      for (const decoy of decoysOf(entry)) expect(rests.some((rest) => rest.startsWith(decoy.text.toLowerCase())), `${decoy.text} in ${entry.card.term}`).toBe(false);
    }
  });

  it('cuts decoys the way the answer is cut', () => {
    const history = ['French Revolution', 'Napoleon Bonaparte', 'Reign of Terror', 'Bastille', 'Jacobins', 'DNA'].map((term) => card(term, term, `about ${term}`));
    const seen = (term: string) => deals(history).filter((entry) => entry.card.term === term).flatMap(decoysOf);
    expect(seen('DNA').every((tile) => tile.text.length === 1)).toBe(true);
    expect(seen('Bastille').some((tile) => ['Reign', 'Terror', 'French', 'Napoleon'].includes(tile.text))).toBe(false);
    expect(seen('French Revolution').every((tile) => history.some((c) => c.term.split(' ').includes(tile.text)))).toBe(true);
  });

  it("deals pieces of the card's own decoys before other cards' pieces", () => {
    const cards = biology.map((entry) => (entry.term === 'Catabolism' ? { ...entry, decoys: ['Anabolism', 'Metabolism', 'Catalysis'] } : entry));
    const own = ['Anabolism', 'Metabolism', 'Catalysis'].flatMap((term) => texts(tokenizeTerm(term)));
    const entries = Array.from({ length: 20 }, (_, seed) => buildAssembleRound(cards, mulberry32(seed + 1))).flat().filter((entry) => entry.card.term === 'Catabolism');
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      const dealt = decoysOf(entry).map((tile) => tile.text);
      expect(dealt.filter((text) => !own.includes(text)), dealt.join(' ')).toEqual([]);
    }
  });

  it('keeps the bench to ten pieces beside a long answer, with at least one decoy', () => {
    const maths = ['$a^2+b^2=c^2$', '$E=mc^2$', '$F=ma$', '$V=IR$'].map((term) => card(term, term, `about ${term}`));
    for (const entry of deals(maths)) {
      expect(decoysOf(entry).length).toBeGreaterThan(0);
      expect(entry.tiles.length).toBeLessThanOrEqual(Math.max(10, entry.answer.length + 1));
    }
  });

  it('never deals the bench already solved when pieces differ', () => {
    const round = buildAssembleRound(formulaCards, mulberry32(23));
    for (const entry of round) {
      if (entry.answer.length < 2) continue;
      const benchOrder = entry.tiles.filter((tile) => !tile.decoy).map((tile) => tile.answerIndex);
      expect(benchOrder).not.toEqual(entry.answer.map((_, i) => i));
    }
  });

  it('caps a round at ten cards and deals nothing from an empty set', () => {
    const twelve = Array.from({ length: 12 }, (_, i) => card(`c${i}`, `Term${i}word`, `definition ${i}`));
    expect(buildAssembleRound(twelve, mulberry32(3))).toHaveLength(10);
    expect(buildAssembleRound([], mulberry32(3))).toEqual([]);
    expect(buildAssembleRound(twelve, mulberry32(3), 0)).toEqual([]);
  });

  it('needs three distinct usable cards', () => {
    expect(ASSEMBLE_MIN_CARDS).toBe(3);
    expect(assembleEligible(formulaCards.slice(0, 3))).toBe(true);
    expect(assembleEligible(formulaCards.slice(0, 2))).toBe(false);
    expect(assembleEligible([])).toBe(false);
    const dupes = [card('a', 'same', 'd1'), card('b', 'same', 'd2'), card('c', 'other', 'd1'), card('d', 'third', 'd3')];
    expect(usableAssembleCards(dupes).map((c) => c.id)).toEqual(['a', 'd']);
    expect(assembleEligible(dupes)).toBe(false);
    const unusable = [card('a', '', 'd1'), card('b', 'term', '  '), card('c', 'word', 'definition')];
    expect(usableAssembleCards(unusable).map((c) => c.id)).toEqual(['c']);
  });
});

describe('checking and scoring (pure)', () => {
  it('treats identical pieces as interchangeable in their slots', () => {
    const answer = tokenizeTerm('C6H12O6');
    expect(isCorrectAssembly(['C', '6', 'H', '12', 'O', '6'], answer)).toBe(true);
    expect(isCorrectAssembly(['6', 'C', 'H', '12', 'O', '6'], answer)).toBe(false);
    expect(isCorrectAssembly(['C', '6', 'H', '12', 'O'], answer)).toBe(false);
    // Either "2" tile fills a "2" slot: only texts per slot matter.
    expect(isCorrectAssembly(['H', '2', 'O'], tokenizeTerm('H₂O'))).toBe(true);
  });

  it('names exactly the rail slots that are out of place', () => {
    const answer = tokenizeTerm('photosynthesis');
    expect(wrongPiecePositions(['pho', 'to', 'syn', 'the', 'sis'], answer)).toEqual([]);
    expect(wrongPiecePositions(['sis', 'the', 'syn', 'to', 'pho'], answer)).toEqual([0, 1, 3, 4]);
    expect(wrongPiecePositions(['pho', 'zz', 'syn', 'the', 'sis'], answer)).toEqual([1]);
  });

  it('scores 100 first try, 50 second, plus a fading speed bonus outside calm mode', () => {
    expect(speedBonus(0, false)).toBe(50);
    expect(speedBonus(15_000, false)).toBe(25);
    expect(speedBonus(30_000, false)).toBe(0);
    expect(speedBonus(90_000, false)).toBe(0);
    expect(speedBonus(0, true)).toBe(0);
    expect(assemblePoints(true, 0, false)).toBe(150);
    expect(assemblePoints(true, 15_000, false)).toBe(125);
    expect(assemblePoints(true, 0, true)).toBe(100);
    expect(assemblePoints(false, 0, false)).toBe(50);
    expect(assemblePoints(false, 0, true)).toBe(50);
    expect(Number.isInteger(assemblePoints(true, 12_345, false))).toBe(true);
  });
});

/* ── component ──────────────────────────────────────────────────────── */

const chemCards = [
  card('h2o', 'H2O', 'water'),
  card('co2', 'CO2', 'carbon dioxide'),
  card('ch4', 'CH4', 'methane'),
  card('nacl', 'NaCl', 'table salt')
];
const threeChemCards = chemCards.slice(0, 3);

let nowMs = 0;

function renderGame(cards: readonly StudyCard[], extra: Partial<Parameters<typeof Assemble>[0]> = {}) {
  return render(
    <Assemble
      cards={cards}
      best={null}
      random={mulberry32(3)}
      now={() => nowMs}
      feedbackMs={20}
      reducedMotion={false}
      {...extra}
    />
  );
}

const benchButtons = (): HTMLButtonElement[] =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('.assemble-bench .assemble-tile'));
const railButtons = (): HTMLButtonElement[] =>
  Array.from(document.querySelectorAll<HTMLButtonElement>('.assemble-rail .assemble-rail-tile'));
const railLabel = (): string => document.querySelector('.assemble-rail')?.getAttribute('aria-label') ?? '';

/** The card on the bench now, read from the definition being shown. */
function currentCard(cards: readonly StudyCard[]): StudyCard {
  const shown = document.querySelector('.assemble-definition')?.textContent ?? '';
  const found = cards.find((c) => shown.includes(c.definition));
  if (!found) throw new Error(`no card matches shown definition: ${shown}`);
  return found;
}

function benchTileWithText(text: string): HTMLButtonElement {
  const button = benchButtons().find((b) => b.textContent === text);
  if (!button) throw new Error(`no bench tile with text ${JSON.stringify(text)} in [${benchButtons().map((b) => b.textContent).join(', ')}]`);
  return button;
}

/** Tap the answer pieces in order, as a learner who knows the term would. */
function placeCorrect(cards: readonly StudyCard[]): StudyCard {
  const asked = currentCard(cards);
  for (const token of tokenizeTerm(asked.term)) fireEvent.click(benchTileWithText(token.text));
  return asked;
}

/** Fill only the slots that are still empty, with the right pieces. */
function placeMissing(cards: readonly StudyCard[]): void {
  const tokens = tokenizeTerm(currentCard(cards).term);
  const empty = Array.from(document.querySelectorAll<HTMLElement>('.assemble-slot')).map((slot) => Number(slot.dataset.slot));
  for (const slot of empty) fireEvent.click(benchTileWithText(tokens[slot]!.text));
}

/** Tap the bench pieces in reverse order (every test term reads differently backwards). */
function placeReversed(cards: readonly StudyCard[]): StudyCard {
  const asked = currentCard(cards);
  const tokens = [...tokenizeTerm(asked.term)].reverse();
  for (const token of tokens) fireEvent.click(benchTileWithText(token.text));
  return asked;
}

const startRound = () => fireEvent.click(screen.getByRole('button', { name: 'Ready' }));
const advanceTimers = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
/** Run any feedback pause (correct/reveal 20ms here, wrong pop-back 12ms). */
const settleFeedback = () => advanceTimers(30);
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next' }));

describe('Assemble component', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    nowMs = 0;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('needs at least three usable cards and says how many it has', () => {
    renderGame(chemCards.slice(0, 2));
    expect(screen.getByText(/needs at least three cards with different terms and definitions/)).toBeTruthy();
    expect(screen.getByText(/has 2 usable cards/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Ready' })).toBeNull();
  });

  it('shows the best score on the intro, then snaps a first-try assembly shut in calm mode', () => {
    const onAnswered = vi.fn();
    renderGame(chemCards, { best: 250, reducedMotion: true, onAnswered });
    expect(document.body.textContent).toContain('250 your best');

    startRound();
    const asked = currentCard(chemCards);
    // The definition is the prompt; the term itself only exists as pieces.
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(document.querySelector('.assemble')?.classList.contains('is-calm')).toBe(true);
    expect(railLabel()).not.toContain(asked.term);
    // The bench holds them all, plus two that belong to other cards.
    const bench = benchButtons().map((b) => b.textContent);
    const pieces = texts(tokenizeTerm(asked.term));
    expect(bench).toEqual(expect.arrayContaining(pieces));
    expect(bench).toHaveLength(pieces.length + 2);

    placeCorrect(chemCards);
    expect(railLabel()).toContain(`${tokenizeTerm(asked.term).length} of ${tokenizeTerm(asked.term).length} pieces placed`);
    // The last piece checks the answer by itself.
    expect(screen.getByText('Assembled! +100 points.')).toBeTruthy();
    expect(document.querySelector('.assemble-rail')?.classList.contains('is-correct')).toBe(true);
    expect(onAnswered).not.toHaveBeenCalled();

    advanceTimers(5_000);
    expect(count()).toBe('1 of 4');
    expect(screen.getByText('Assembled! +100 points.')).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next' }));
    next();
    expect(count()).toBe('2 of 4');
    expect(railButtons()).toHaveLength(0);
  });

  it('earns the speed bonus outside calm mode, where the round clock shows', () => {
    renderGame(chemCards, { feedbackMs: 20 });
    startRound();
    expect(screen.getByRole('progressbar', { name: 'Time left in this round' })).toBeTruthy();
    placeCorrect(chemCards);
    // nowMs never moved, so the full 50-point bonus lands.
    expect(screen.getByText('Assembled! +150 points.')).toBeTruthy();
    settleFeedback();
    expect(count()).toBe('2 of 4');
  });

  it('sends only the wrong pieces back after a wrong try, then scores a second try at 50', () => {
    const onAnswered = vi.fn();
    renderGame(chemCards, { reducedMotion: true, onAnswered });
    startRound();

    placeReversed(chemCards);
    expect(screen.getByRole('status').textContent).toMatch(/Not quite/);
    const wrong = document.querySelectorAll('.assemble-rail-tile.is-wrong').length;
    const right = document.querySelectorAll('.assemble-rail-tile.is-right').length;
    expect(wrong).toBeGreaterThan(0);
    expect(onAnswered).not.toHaveBeenCalled();

    settleFeedback();
    // The right pieces stay in their slots; only the wrong ones are back on the bench, beside the two decoys.
    expect(railButtons()).toHaveLength(right);
    expect(benchButtons()).toHaveLength(wrong + 2);
    expect(screen.getByText(/Not quite/)).toBeTruthy();

    placeMissing(chemCards);
    expect(screen.getByText('Assembled! +50 points.')).toBeTruthy();
    expect(onAnswered).not.toHaveBeenCalled();
    next();
    expect(count()).toBe('2 of 4');
  });

  it('reveals the answer and records one miss on the second wrong try', () => {
    const onAnswered = vi.fn();
    renderGame(chemCards, { reducedMotion: true, onAnswered });
    startRound();
    const asked = placeReversed(chemCards);
    settleFeedback();

    while (benchButtons().length > 0 && !screen.queryByText(/The answer was/)) {
      const tokens = tokenizeTerm(asked.term);
      const slot = Number(document.querySelector<HTMLElement>('.assemble-slot')!.dataset.slot);
      const wrong = benchButtons().find((b) => b.textContent !== tokens[slot]!.text) ?? benchButtons()[0]!;
      fireEvent.click(wrong);
    }
    expect(screen.getByText(`The answer was: ${asked.term}`)).toBeTruthy();
    expect(railButtons().map((b) => b.textContent).join('')).toBe(asked.term);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(asked.id, 'missed');

    next();
    expect(count()).toBe('2 of 4');
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('counts Show answer as the card missed, once, with the answer revealed', () => {
    const onAnswered = vi.fn();
    renderGame(chemCards, { reducedMotion: true, onAnswered });
    startRound();
    const asked = currentCard(chemCards);
    fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
    expect(screen.getByText(`The answer was: ${asked.term}`)).toBeTruthy();
    expect(railButtons().map((b) => b.textContent).join('')).toBe(asked.term);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(asked.id, 'missed');
    // Nothing left to press but Next.
    expect(screen.queryByRole('button', { name: 'Show answer' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Hint' })).toBeNull();
    advanceTimers(5_000);
    expect(screen.getByText(`The answer was: ${asked.term}`)).toBeTruthy();
    expect(count()).toBe('1 of 4');
    next();
    expect(count()).toBe('2 of 4');
  });

  it('sends a tapped rail piece back, and Backspace takes the last one back', () => {
    renderGame(chemCards, { reducedMotion: true });
    startRound();
    const asked = currentCard(chemCards);
    const tokens = tokenizeTerm(asked.term);
    fireEvent.click(benchTileWithText(tokens[0]!.text));
    fireEvent.click(benchTileWithText(tokens[1]!.text));
    expect(railButtons()).toHaveLength(2);

    // Tap the first placed piece: it returns, the second stays.
    fireEvent.click(railButtons()[0]!);
    expect(railButtons()).toHaveLength(1);
    expect(railButtons()[0]?.textContent).toBe(tokens[1]!.text);
    expect(benchButtons().some((b) => b.textContent === tokens[0]!.text)).toBe(true);

    // Focus follows the returned piece; activating it places it again.
    fireEvent.click(document.activeElement as HTMLButtonElement);
    expect(railButtons()).toHaveLength(2);

    fireEvent.keyDown(document.activeElement!, { key: 'Backspace' });
    expect(railButtons()).toHaveLength(1);
    expect(railLabel()).toContain('1 of');
  });

  it('moves between bench pieces with the arrow keys', () => {
    renderGame(chemCards, { reducedMotion: true });
    startRound();
    const tiles = benchButtons();
    expect(tiles.length).toBeGreaterThan(1);
    expect(document.activeElement).toBe(tiles[0]);
    fireEvent.keyDown(tiles[0]!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(tiles[1]);
    fireEvent.keyDown(tiles[1]!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(tiles[2] ?? tiles[0]);
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(benchButtons()).toContain(document.activeElement as HTMLButtonElement);
  });

  it('drags a piece to the rail by pointer, and a drop outside sends nothing', () => {
    renderGame(chemCards, { reducedMotion: true });
    startRound();
    const rail = document.querySelector<HTMLElement>('.assemble-rail')!;
    vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 500, bottom: 200, width: 500, height: 200, x: 0, y: 0, toJSON: () => ({})
    } as DOMRect);

    const first = benchButtons()[0]!;
    fireEvent.pointerDown(first, { clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(first, { clientX: 120, clientY: 90, pointerId: 1 });
    expect(document.querySelector('.assemble-drag-ghost')).toBeTruthy();
    fireEvent.pointerUp(first, { clientX: 120, clientY: 90, pointerId: 1 });
    expect(railButtons()).toHaveLength(1);
    // The click that follows a drag must not place a second piece.
    fireEvent.click(first);
    expect(railButtons()).toHaveLength(1);
    expect(document.querySelector('.assemble-drag-ghost')).toBeNull();

    const second = benchButtons()[0]!;
    fireEvent.pointerDown(second, { clientX: 10, clientY: 10, pointerId: 2 });
    fireEvent.pointerMove(second, { clientX: 900, clientY: 600, pointerId: 2 });
    fireEvent.pointerUp(second, { clientX: 900, clientY: 600, pointerId: 2 });
    expect(railButtons()).toHaveLength(1);
  });

  it('keeps focus on a rail piece after drag-reordering it', () => {
    renderGame(chemCards, { reducedMotion: true });
    startRound();
    const asked = currentCard(chemCards);
    const tokens = tokenizeTerm(asked.term);
    fireEvent.click(benchTileWithText(tokens[0]!.text));
    fireEvent.click(benchTileWithText(tokens[1]!.text));
    expect(railButtons()).toHaveLength(2);

    const rail = document.querySelector<HTMLElement>('.assemble-rail')!;
    vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 500, bottom: 200, width: 500, height: 200, x: 0, y: 0, toJSON: () => ({})
    } as DOMRect);
    const first = railButtons()[0]!;
    const movedUid = first.dataset.uid;
    first.focus();
    fireEvent.pointerDown(first, { clientX: 10, clientY: 10, pointerId: 7 });
    fireEvent.pointerMove(first, { clientX: 120, clientY: 90, pointerId: 7 });
    fireEvent.pointerUp(first, { clientX: 120, clientY: 90, pointerId: 7 });

    expect(railButtons().at(-1)?.dataset.uid).toBe(movedUid);
    expect(document.activeElement).toBe(railButtons().at(-1));
  });

  it('does not swallow a deliberate click after a drag-reorder or drag-return', () => {
    // Five pieces, so three can be placed without filling (and checking) the answer.
    const longTerms = [card('photo', 'Photosynthesis', 'plants'), card('mito', 'Mitochondrion', 'energy'), card('chloro', 'Chlorophyllase', 'enzyme')];
    renderGame(longTerms, { reducedMotion: true });
    startRound();
    expect(benchButtons().length).toBeGreaterThan(3);
    for (let count = 0; count < 3; count += 1) fireEvent.click(benchButtons()[0]!);
    expect(railButtons()).toHaveLength(3);

    const rail = document.querySelector<HTMLElement>('.assemble-rail')!;
    vi.spyOn(rail, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 500, bottom: 200, width: 500, height: 200, x: 0, y: 0, toJSON: () => ({})
    } as DOMRect);
    const first = railButtons()[0]!;
    const movedUid = first.dataset.uid;
    fireEvent.pointerDown(first, { clientX: 10, clientY: 10, pointerId: 8 });
    fireEvent.pointerMove(first, { clientX: 120, clientY: 90, pointerId: 8 });
    fireEvent.pointerUp(first, { clientX: 120, clientY: 90, pointerId: 8 });
    expect(railButtons().at(-1)?.dataset.uid).toBe(movedUid);

    advanceTimers(1);
    fireEvent.click(railButtons()[0]!);
    expect(railButtons()).toHaveLength(2);

    const bench = document.querySelector<HTMLElement>('.assemble-bench')!;
    vi.spyOn(bench, 'getBoundingClientRect').mockReturnValue({
      left: 0, top: 0, right: 500, bottom: 200, width: 500, height: 200, x: 0, y: 0, toJSON: () => ({})
    } as DOMRect);
    const returned = railButtons()[0]!;
    const returnedUid = returned.dataset.uid;
    fireEvent.pointerDown(returned, { clientX: 10, clientY: 10, pointerId: 9 });
    fireEvent.pointerMove(returned, { clientX: 120, clientY: 90, pointerId: 9 });
    fireEvent.pointerUp(returned, { clientX: 120, clientY: 90, pointerId: 9 });
    expect(railButtons()).toHaveLength(1);
    const benchReturned = benchButtons().find((button) => button.dataset.uid === returnedUid);
    expect(benchReturned).toBeTruthy();

    advanceTimers(1);
    fireEvent.click(benchReturned!);
    expect(railButtons()).toHaveLength(2);
  });

  it('keeps a dragged piece from counting as a page flick, and leaves the bench around it to scroll', () => {
    renderGame([card('photo', 'Photosynthesis', 'plants'), card('mito', 'Mitochondrion', 'energy'), card('chloro', 'Chlorophyllase', 'enzyme')], { reducedMotion: true });
    startRound();
    fireEvent.click(benchButtons()[0]!);
    // fireEvent is false when the page called preventDefault.
    expect(fireEvent.touchMove(benchButtons()[0]!)).toBe(false);
    expect(fireEvent.touchMove(railButtons()[0]!)).toBe(false);
    expect(fireEvent.touchMove(document.querySelector('.assemble-bench')!)).toBe(true);
  });

  it('finishes a round once: score, accuracy, missed cards, and Play again', () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    const onAnswered = vi.fn();
    renderGame(threeChemCards, { best: 120, reducedMotion: true, onFinish, onRoundDone, onAnswered });
    startRound();

    const missedAsked = currentCard(threeChemCards);
    fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
    next();

    placeCorrect(threeChemCards);
    next();

    placeCorrect(threeChemCards);
    next();

    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('200');
    expect(screen.getByText('New best score.')).toBeTruthy();
    expect(screen.getByText('2 of 3 assembled')).toBeTruthy();
    const missedList = document.querySelector('.play-missed');
    expect(missedList?.textContent).toContain(missedAsked.term);
    expect(missedList?.textContent).toContain(missedAsked.definition);
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith(200);
    expect(onRoundDone).toHaveBeenCalledTimes(1);
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 2, total: 3, missed: [missedAsked.id] });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(missedAsked.id, 'missed');

    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    expect(count()).toBe('1 of 3');
    expect(railButtons()).toHaveLength(0);
  }, 15_000);

  it('ends the round when the clock runs out, missing the shown card once', () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    const onAnswered = vi.fn();
    renderGame(chemCards, { roundMs: 1000, onFinish, onRoundDone, onAnswered });
    startRound();
    const asked = currentCard(chemCards);
    nowMs = 1001;
    advanceTimers(200);
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith(0);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(asked.id, 'missed');
    // Only the shown (attempted) card counts; cards the clock never
    // reached are neither correct nor missed.
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 0, total: 1, missed: [asked.id] });
    expect(onRoundDone.mock.calls[0]![0].missed).toHaveLength(1);
  });

  it('pauses the round clock while the tab is hidden', () => {
    const onFinish = vi.fn();
    renderGame(chemCards, { roundMs: 1000, onFinish });
    let visibility: string = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    try {
      startRound();
      nowMs = 400;
      advanceTimers(200);
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('60');

      visibility = 'hidden';
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      nowMs = 5000;
      advanceTimers(2000);
      expect(onFinish).not.toHaveBeenCalled();
      expect(count()).toBe('1 of 4');

      visibility = 'visible';
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
      nowMs = 5200;
      advanceTimers(200);
      expect(onFinish).not.toHaveBeenCalled();
      expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40');
    } finally {
      visibility = 'visible';
      delete (document as { visibilityState?: string }).visibilityState;
    }
  });

  it('clamps a long definition with a way to read it all', () => {
    const longCards = [
      card('a', 'Alpha', 'Alpha is the first letter of the Greek alphabet and is used in many science classes to name the brightest star in a constellation, observed from farms and gardens across the whole northern hemisphere on clear winter nights, which is why it turns up in so many old sailing charts and farming calendars'),
      card('b', 'Beta', 'Beta is the second letter of the Greek alphabet and is used in many science classes to name the second brightest star in a constellation, observed from farms and gardens across the whole northern hemisphere on clear winter nights, which is why it turns up in so many old sailing charts and farming calendars'),
      card('c', 'Gamma', 'Gamma is the third letter of the Greek alphabet and is used in many science classes to name the third brightest star in a constellation, observed from farms and gardens across the whole northern hemisphere on clear winter nights, which is why it turns up in so many old sailing charts and farming calendars')
    ];
    renderGame(longCards, { reducedMotion: true });
    startRound();
    const definition = document.querySelector('.assemble-definition')!;
    expect(definition.classList.contains('is-clamped')).toBe(true);
    const toggle = screen.getByRole('button', { name: 'Show full definition' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(definition.classList.contains('is-clamped')).toBe(false);
    expect(screen.getByRole('button', { name: 'Show less' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('a hint places one right piece, once a card, and the card is then worth 50', () => {
    renderGame(chemCards, { reducedMotion: true });
    startRound();
    const asked = currentCard(chemCards);
    fireEvent.click(screen.getByRole('button', { name: 'Hint' }));
    expect(railButtons()).toHaveLength(1);
    expect(railButtons()[0]?.textContent).toBe(tokenizeTerm(asked.term)[0]!.text);
    expect(railButtons()[0]?.classList.contains('is-right')).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Hint' }).disabled).toBe(true);
    placeMissing(chemCards);
    expect(screen.getByText('Assembled! +50 points.')).toBeTruthy();
  });

  it('a hint that fills the last slot still makes the card worth 50', () => {
    renderGame(chemCards, { reducedMotion: true });
    startRound();
    const tokens = tokenizeTerm(currentCard(chemCards).term);
    for (const token of tokens.slice(0, -1)) fireEvent.click(benchTileWithText(token.text));
    expect(screen.queryByText(/Assembled/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Hint' }));
    expect(screen.getByText('Assembled! +50 points.')).toBeTruthy();
  });

  it('a right piece the learner takes out is not green when it goes back in', () => {
    renderGame(chemCards, { reducedMotion: true });
    startRound();
    fireEvent.click(screen.getByRole('button', { name: 'Hint' }));
    fireEvent.click(railButtons()[0]!);
    expect(railButtons()).toHaveLength(0);
    fireEvent.click(document.activeElement as HTMLButtonElement);
    expect(railButtons()).toHaveLength(1);
    expect(railButtons()[0]?.classList.contains('is-right')).toBe(false);
  });

  it('keeps typing shortcuts usable immediately after closing round settings', () => {
    renderGame(chemCards);
    startRound();
    const first = tokenizeTerm(currentCard(chemCards).term)[0]!.text[0]!;
    const gear = screen.getByRole('button', { name: 'Settings' });
    gear.focus();
    fireEvent.click(gear);
    fireEvent.keyDown(screen.getByRole('region', { name: 'Game settings' }), { key: first });
    expect(railButtons()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(document.activeElement).toBe(gear);
    fireEvent.keyDown(document.activeElement!, { key: first });
    expect(railButtons()).toHaveLength(1);
  });

  it('typing a piece places it, and modifier keys are left to the browser', () => {
    renderGame(chemCards, { reducedMotion: true });
    startRound();
    const first = tokenizeTerm(currentCard(chemCards).term)[0]!.text;
    fireEvent.keyDown(benchButtons()[0]!, { key: first[0]!, metaKey: true });
    expect(railButtons()).toHaveLength(0);
    fireEvent.keyDown(benchButtons()[0]!, { key: first[0]!.toLowerCase() });
    expect(railButtons().map((b) => b.textContent)).toEqual([first]);
  });

  it('does not call a score of zero a new best', () => {
    renderGame(threeChemCards, { reducedMotion: true });
    startRound();
    for (let i = 0; i < 3; i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Show answer' }));
      next();
    }
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(screen.queryByText(/New best/)).toBeNull();
  });

  it('Back to Study mid-round leaves without finishing the round', () => {
    const onExit = vi.fn();
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    renderGame(chemCards, { reducedMotion: true, onFinish, onRoundDone, onExit });
    startRound();
    fireEvent.click(screen.getByRole('button', { name: 'Back to Study' }));
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(onFinish).not.toHaveBeenCalled();
    expect(onRoundDone).not.toHaveBeenCalled();
  });
});

/* ── Wave-3 regression tests (written against the fixed behaviour) ────── */

describe('Assemble feedback pauses while hidden', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    nowMs = 0;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('holds the feedback pause while settings are open and advances after they close', () => {
    renderGame(chemCards);
    startRound();
    placeCorrect(chemCards);
    expect(screen.getByText(/Assembled!/)).toBeTruthy();
    expect(count()).toBe('1 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    advanceTimers(100);
    expect(screen.getByText(/Assembled!/)).toBeTruthy();
    expect(count()).toBe('1 of 4');
    fireEvent.keyDown(screen.getByRole('region', { name: 'Game settings' }), { key: 'Escape' });
    advanceTimers(30);
    expect(count()).toBe('2 of 4');
  });
});

describe('Assemble dollar terms (F11 regression)', () => {
  it('a lone price dollar is not maths and keeps word tiles', () => {
    expect(classifyTerm('price $5')).not.toBe('math');
    const tokens = tokenizeTerm('price $5');
    expect(tokens).toContainEqual(expect.objectContaining({ text: 'price', kind: 'word' }));
    expect(texts(tokens)).not.toEqual(['p', 'r', 'i', 'c', 'e', '5']);
  });

  it('a $…$ span still classifies as maths (guard)', () => {
    expect(classifyTerm('$x^2$')).toBe('math');
    expect(texts(tokenizeTerm('$x^2$'))).toEqual(['x', '^', '2']);
  });
});

describe('Assemble timeout and decoys (F9/F14 regression)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    nowMs = 0;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('on timeout after one correct card, missed holds only the shown card and total counts attempted cards', () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    const onAnswered = vi.fn();
    renderGame(chemCards, { roundMs: 1000, onFinish, onRoundDone, onAnswered });
    startRound();
    const first = placeCorrect(chemCards);
    settleFeedback();
    expect(count()).toBe('2 of 4');
    const shown = currentCard(chemCards);
    expect(shown.id).not.toBe(first.id);

    nowMs = 1001;
    advanceTimers(200);
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(onRoundDone).toHaveBeenCalledTimes(1);
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 1, total: 2, missed: [shown.id] });
    expect(onAnswered).toHaveBeenCalledWith(shown.id, 'missed');
    expect(onAnswered.mock.calls.filter(([id]) => id === shown.id)).toHaveLength(1);

    const missedList = document.querySelector('.play-missed')?.textContent ?? '';
    expect(missedList).toContain(shown.term);
    for (const unseen of chemCards.filter((c) => c.id !== first.id && c.id !== shown.id)) {
      expect(missedList, unseen.term).not.toContain(unseen.term);
      expect((onRoundDone.mock.calls[0]![0] as { missed: string[] }).missed).not.toContain(unseen.id);
    }
  });

  it('does not award a correct assembly placed after the deadline but before the next clock tick', () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    const onAnswered = vi.fn();
    renderGame(chemCards, { roundMs: 1000, onFinish, onRoundDone, onAnswered });
    startRound();
    const shown = currentCard(chemCards);
    const tokens = tokenizeTerm(shown.term);
    for (const token of tokens.slice(0, -1)) fireEvent.click(benchTileWithText(token.text));
    nowMs = 1001;
    fireEvent.click(benchTileWithText(tokens.at(-1)!.text));
    advanceTimers(200);
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(onFinish).toHaveBeenCalledWith(0);
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 0, total: 1, missed: [shown.id] });
    expect(onAnswered).toHaveBeenCalledExactlyOnceWith(shown.id, 'missed');
  });

  it('finishes a timed round on its resolved card when feedback expires past the deadline', () => {
    const onRoundDone = vi.fn();
    const onAnswered = vi.fn();
    renderGame(chemCards, { roundMs: 1000, onRoundDone, onAnswered });
    startRound();
    nowMs = 990;
    placeCorrect(chemCards);
    nowMs = 1001;
    settleFeedback();
    advanceTimers(200);
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(onRoundDone).toHaveBeenCalledExactlyOnceWith({ correct: 1, total: 1, missed: [] });
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it('on timeout on the first card, only the shown card is missed and total is one', () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    const onAnswered = vi.fn();
    renderGame(chemCards, { roundMs: 1000, onFinish, onRoundDone, onAnswered });
    startRound();
    const shown = currentCard(chemCards);
    nowMs = 1001;
    advanceTimers(200);
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 0, total: 1, missed: [shown.id] });
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(shown.id, 'missed');
    // Cards the clock never reached are not shown as missed on the round map.
    expect(document.querySelectorAll('.is-missed')).toHaveLength(1);
  });

  it('no bench tile carries a data-decoy attribute on a card with decoys', () => {
    renderGame(chemCards, { reducedMotion: true });
    startRound();
    for (let i = 0; i < 3; i += 1) {
      placeCorrect(chemCards);
      next();
    }
    expect(count()).toBe('4 of 4');
    expect(benchButtons().length).toBeGreaterThan(0);
    expect(document.querySelectorAll('[data-decoy]')).toHaveLength(0);
    for (const button of benchButtons()) expect(button.hasAttribute('data-decoy')).toBe(false);
  });
});

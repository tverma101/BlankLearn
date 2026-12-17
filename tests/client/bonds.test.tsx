// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import {
  BOND_MAX_PAIRS,
  BOND_MIN_PAIRS,
  bondCounts,
  bondOrderFor,
  bondUsablePairs,
  bondsEligible,
  breaksAtTemperature,
  dealBonds,
  elementTileColors,
  firstElementSymbol,
  formulaTokens,
  isPlainFormula,
  ordersBrokenAt,
  scoreBonds,
  speedBonusFor,
  stabilityPercent,
  temperatureAt,
  upgrade
} from '../../src/client/bonds';
import * as bondsLib from '../../src/client/bonds';
import Bonds from '../../src/client/components/Bonds';
import { clientStorage } from '../../src/client/clientStorage';

// A prior round may have saved a choice; each scenario starts with its own default.
beforeEach(() => clientStorage.removeItem('blanklearn:calm-mode:v1'));

/** A seeded random, so deals are exact in tests (the helper other game tests use). */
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
const manyCards = Array.from({ length: 10 }, (_, i) => card(`c${i}`, `Term ${i + 1}`, `Definition ${i + 1}`));

describe('dealBonds and eligibility', () => {
  it('deals distinct pairs, each card once per side, deterministically', () => {
    const first = dealBonds(manyCards, mulberry32(42));
    const second = dealBonds(manyCards, mulberry32(42));
    expect(first.pieces.map((p) => p.key)).toEqual(second.pieces.map((p) => p.key));
    expect(first.cards).toHaveLength(BOND_MAX_PAIRS);
    expect(first.pieces).toHaveLength(BOND_MAX_PAIRS * 2);
    expect(new Set(first.cards.map((c) => c.term)).size).toBe(BOND_MAX_PAIRS);
    for (const dealt of first.cards) {
      const mine = first.pieces.filter((p) => p.cardId === dealt.id);
      expect(mine).toHaveLength(2);
      expect(mine.find((p) => p.side === 'term')?.text).toBe(dealt.term);
      expect(mine.find((p) => p.side === 'definition')?.text).toBe(dealt.definition);
    }
  });

  it('clamps to usable pairs and to the requested count, duplicates included', () => {
    expect(dealBonds(threeCards, mulberry32(1)).cards).toHaveLength(3);
    expect(dealBonds(manyCards, mulberry32(1), 4).cards).toHaveLength(4);
    expect(dealBonds(manyCards, mulberry32(1), 0).cards).toEqual([]);
    const dupHeavy = [card('a', 'same', 'd1'), card('b', 'same', 'd2'), card('c', 't3', 'd3'), card('d', 't4', 'd4')];
    const dealt = dealBonds(dupHeavy, mulberry32(3));
    expect(new Set(dealt.cards.map((c) => c.term)).size).toBe(dealt.cards.length);
    expect(new Set(dealt.cards.map((c) => c.definition)).size).toBe(dealt.cards.length);
  });

  it('needs at least three usable distinct pairs', () => {
    expect(BOND_MIN_PAIRS).toBe(3);
    expect(bondsEligible(threeCards)).toBe(true);
    expect(bondsEligible(threeCards.slice(0, 2))).toBe(false);
    expect(bondsEligible([])).toBe(false);
    expect(bondUsablePairs(threeCards.slice(0, 2))).toBe(2);
    expect(bondUsablePairs(manyCards)).toBe(BOND_MAX_PAIRS);
    const dupes = [card('a', 't1', 'd1'), card('b', 't1', 'd2'), card('c', 't2', 'd1')];
    expect(bondsEligible(dupes)).toBe(false);
    expect(bondUsablePairs(dupes)).toBe(1);
  });
});

describe('bond orders', () => {
  it('rewards first-try quick answers most, then slow, then misses', () => {
    expect(bondOrderFor({ firstTry: true, quick: true, misses: 0 })).toBe('disulfide');
    expect(bondOrderFor({ firstTry: true, quick: false, misses: 0 })).toBe('salt-bridge');
    expect(bondOrderFor({ firstTry: false, quick: true, misses: 1 })).toBe('hydrophobic');
    expect(bondOrderFor({ firstTry: false, quick: false, misses: 1 })).toBe('hydrophobic');
    expect(bondOrderFor({ firstTry: false, quick: true, misses: 2 })).toBe('hydrogen');
    expect(bondOrderFor({ firstTry: false, quick: false, misses: 7 })).toBe('hydrogen');
    expect(bondOrderFor({ firstTry: false, quick: true, misses: 0 })).toBe('hydrophobic');
  });

  it('upgrades one rung at a time and holds at disulfide', () => {
    expect(upgrade('hydrogen')).toBe('hydrophobic');
    expect(upgrade('hydrophobic')).toBe('salt-bridge');
    expect(upgrade('salt-bridge')).toBe('disulfide');
    expect(upgrade('disulfide')).toBe('disulfide');
  });
});

describe('heat thresholds', () => {
  it('breaks the weakest interactions first, at their threshold temperatures', () => {
    expect(breaksAtTemperature('hydrogen', 39)).toBe(false);
    expect(breaksAtTemperature('hydrogen', 40)).toBe(true);
    expect(breaksAtTemperature('hydrophobic', 59)).toBe(false);
    expect(breaksAtTemperature('hydrophobic', 60)).toBe(true);
    expect(breaksAtTemperature('salt-bridge', 79)).toBe(false);
    expect(breaksAtTemperature('salt-bridge', 80)).toBe(true);
    expect(breaksAtTemperature('disulfide', 100)).toBe(false);
    expect(ordersBrokenAt(['hydrogen', 'hydrophobic', 'salt-bridge', 'disulfide'], 25)).toEqual([]);
    expect(ordersBrokenAt(['hydrogen', 'hydrophobic', 'salt-bridge', 'disulfide'], 60)).toEqual(['hydrogen', 'hydrophobic']);
    expect(ordersBrokenAt(['salt-bridge', 'disulfide'], 100)).toEqual(['salt-bridge']);
  });

  it('climbs from 25 °C to 100 °C over the denaturing time', () => {
    expect(temperatureAt(0)).toBe(25);
    expect(temperatureAt(15_000)).toBe(62.5);
    expect(temperatureAt(30_000)).toBe(100);
    expect(temperatureAt(999_999)).toBe(100);
    expect(temperatureAt(-5_000)).toBe(25);
  });
});

describe('scoring', () => {
  it('scales end strengths to 900 and adds the speed bonus up to 1000', () => {
    expect(scoreBonds([])).toBe(0);
    expect(scoreBonds(['disulfide'])).toBe(900);
    expect(scoreBonds(['disulfide'], 100)).toBe(1000);
    expect(scoreBonds(['disulfide'], 500)).toBe(1000);
    expect(scoreBonds([null])).toBe(0);
    expect(scoreBonds(['hydrogen'])).toBe(150);
    expect(scoreBonds(['disulfide', 'salt-bridge', 'hydrophobic', 'hydrogen', null])).toBe(390);
    expect(scoreBonds(['salt-bridge'], -50)).toBe(600);
  });

  it('reports stability as a percent of the strongest molecule', () => {
    expect(stabilityPercent([])).toBe(0);
    expect(stabilityPercent(['disulfide', 'disulfide'])).toBe(100);
    expect(stabilityPercent(['disulfide', null])).toBe(50);
    expect(stabilityPercent(['hydrogen'])).toBe(17);
    expect(bondCounts(['disulfide', 'hydrogen', null, null])).toEqual({ hydrogen: 1, hydrophobic: 0, 'salt-bridge': 0, disulfide: 1, broken: 2 });
  });

  it('pays the speed bonus for finishing against par', () => {
    expect(speedBonusFor(0)).toBe(100);
    expect(speedBonusFor(45_000)).toBe(50);
    expect(speedBonusFor(90_000)).toBe(0);
    expect(speedBonusFor(900_000)).toBe(0);
    expect(speedBonusFor(1_000, 0)).toBe(0);
  });
});

describe('formula detection for subscripts', () => {
  it('tokenises plain formulas with their counts', () => {
    expect(formulaTokens('H2O')).toEqual([
      { kind: 'element', symbol: 'H', subscript: '2' },
      { kind: 'element', symbol: 'O' }
    ]);
    expect(formulaTokens('C6H12O6')).toEqual([
      { kind: 'element', symbol: 'C', subscript: '6' },
      { kind: 'element', symbol: 'H', subscript: '12' },
      { kind: 'element', symbol: 'O', subscript: '6' }
    ]);
    expect(isPlainFormula('NaCl')).toBe(true);
    expect(isPlainFormula('CO2')).toBe(true);
    expect(isPlainFormula('Fe2O3')).toBe(true);
    expect(isPlainFormula('  H2O  ')).toBe(true);
  });

  it('keeps a charge with its formula', () => {
    const tokens = formulaTokens('SO4^2-');
    expect(tokens).toEqual([
      { kind: 'element', symbol: 'S' },
      { kind: 'element', symbol: 'O', subscript: '4' },
      { kind: 'charge', text: '^2-' }
    ]);
  });

  it('leaves words, prose, math and long text plain', () => {
    for (const text of ['Water', 'Mercury', 'Carbon', 'Oxygen', 'H2O is water', '$x^2$', 'x^2', '', 'hello world', 'NaCl solution']) {
      expect(formulaTokens(text), text).toBeNull();
      expect(isPlainFormula(text), text).toBe(false);
    }
    expect(formulaTokens('H2O'.repeat(20))).toBeNull();
    expect(formulaTokens('Ångström ünïcode')).toBeNull();
  });
});

describe('first element and tile colours', () => {
  it('finds the first element of a formula the text is or starts with', () => {
    expect(firstElementSymbol('H2O')).toBe('H');
    expect(firstElementSymbol('NaCl')).toBe('Na');
    expect(firstElementSymbol('NaCl solution')).toBe('Na');
    expect(firstElementSymbol('Fe2O3 rust')).toBe('Fe');
    expect(firstElementSymbol('CO2 in the air')).toBe('C');
    expect(firstElementSymbol('O2 tank')).toBe('O');
  });

  it('gives ordinary words no element, so their tile takes the mode colour', () => {
    for (const text of ['Oxygen', 'Carbon', 'Water', 'Mercury', 'Heating plan', 'Iron (Fe)', '']) {
      expect(firstElementSymbol(text), text).toBeNull();
    }
  });

  it('colours common elements CPK-style, others grey, non-elements not at all', () => {
    expect(elementTileColors('H')?.background).toBe('#f5f5f2');
    expect(elementTileColors('C')?.background).toBe('#45413c');
    expect(elementTileColors('O')?.background).toBe('#d92b2b');
    expect(elementTileColors('Cl')?.background).not.toBe(elementTileColors('F')?.background);
    expect(elementTileColors('Na')?.background).toBe(elementTileColors('K')?.background);
    expect(elementTileColors('Fe')).toBeTruthy();
    expect(elementTileColors('He')?.background).toBe('#8a8f98');
    expect(elementTileColors('Xx')).toBeNull();
    expect(elementTileColors('W')).toBeTruthy();
  });
});

/* ── Component ─────────────────────────────────────────────────────── */

let nowMs = 0;
const now = () => nowMs;

const benchPieces = () => [...document.querySelectorAll<HTMLButtonElement>('.bond-piece')];
const pieceOf = (cardId: string, side: 'term' | 'definition') => {
  const found = benchPieces().find((p) => p.dataset.cardId === cardId && p.dataset.side === side);
  expect(found, `${cardId}:${side}`).toBeTruthy();
  return found!;
};
const bondCard = (cardId: string) => {
  fireEvent.click(pieceOf(cardId, 'term'));
  fireEvent.click(pieceOf(cardId, 'definition'));
};
const wrongAttempt = (termCardId: string, definitionCardId: string) => {
  fireEvent.click(pieceOf(termCardId, 'term'));
  fireEvent.click(pieceOf(definitionCardId, 'definition'));
};
const gaugeNow = () => document.querySelector('.bonds-gauge')?.getAttribute('aria-valuenow');
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });
const startGame = () => fireEvent.click(screen.getByRole('button', { name: 'Start game' }));
const moleculeOf = (cardId: string) => {
  const molecules = [...document.querySelectorAll<HTMLElement>('.bond-molecule')];
  return molecules.find((m) => m.textContent?.includes(threeCards.find((c) => c.id === cardId)?.term ?? '')) ?? null;
};
const setVisibility = (state: string) => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
};

beforeEach(() => {
  vi.useFakeTimers();
  nowMs = 100_000;
});

afterEach(() => {
  cleanup();
  setVisibility('visible');
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('Bond Lab component', () => {
  it('asks for at least three usable pairs on a thin set', () => {
    render(<Bonds cards={threeCards.slice(0, 2)} best={null} random={mulberry32(31)} now={now} />);
    expect(screen.getByText(/at least three cards/)).toBeTruthy();
    expect(screen.getByText(/has 2 usable pairs/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start game' })).toBeNull();
  });

  it('shows the intro copy, the bond legend and the best score', () => {
    render(<Bonds cards={threeCards} best={750} random={mulberry32(3)} now={now} />);
    expect(screen.getByText(/Join each piece to its partner to form a bond\. Fast, sure answers make strong interactions/)).toBeTruthy();
    expect(screen.getByText(/weak interactions break and you rebuild them stronger/)).toBeTruthy();
    expect(screen.getByText(/Best: 750/)).toBeTruthy();
    const legend = screen.getByLabelText('Interaction strength legend');
    for (const symbol of ['S–S', '+−', '○○○', '···']) expect(legend.textContent).toContain(symbol);
    expect(legend.textContent).toContain('disulfide bridge');
    expect(legend.textContent).toContain('hydrogen bond');
  });

  it('bonds a quick first-try pair as a disulfide bridge in the molecule tray', () => {
    render(<Bonds cards={threeCards} best={null} random={mulberry32(11)} now={now} />);
    startGame();
    expect(benchPieces()).toHaveLength(6);
    nowMs += 1_000;
    bondCard('a');
    expect(screen.getByText(/Bond formed: S–S disulfide bridge/)).toBeTruthy();
    expect(benchPieces()).toHaveLength(4);
    expect(moleculeOf('a')?.textContent).toContain('S–S');
    expect(moleculeOf('a')?.textContent).toContain('disulfide bridge');
    expect(screen.getByText(/Synthesis · 1 \/ 3 bonded/)).toBeTruthy();
  });

  it('repels a wrong pair, records the term card once, and weakens its bond', () => {
    const onAnswered = vi.fn();
    render(<Bonds cards={threeCards} best={null} random={mulberry32(5)} now={now} onAnswered={onAnswered} />);
    startGame();
    nowMs += 1_000;
    wrongAttempt('a', 'b');
    expect(screen.getByText('Repelled — no stable bond there.')).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith('a', 'missed');
    expect(pieceOf('a', 'term').classList.contains('is-wrong')).toBe(true);
    advance(500);
    expect(pieceOf('a', 'term').classList.contains('is-wrong')).toBe(false);

    // A second wrong try on the same card still records only one miss.
    nowMs += 1_000;
    wrongAttempt('a', 'c');
    expect(onAnswered).toHaveBeenCalledTimes(1);

    // Two misses on the card leave only the weakest bond kind.
    nowMs += 1_000;
    bondCard('a');
    expect(screen.getByText(/Bond formed: ··· hydrogen bond/)).toBeTruthy();
    expect(moleculeOf('a')?.textContent).toContain('hydrogen bond');
  });

  it('makes a slow first-try bond only a salt bridge', () => {
    render(<Bonds cards={threeCards} best={null} random={mulberry32(7)} now={now} />);
    startGame();
    nowMs += 9_000;
    bondCard('b');
    expect(screen.getByText(/Bond formed: \+− salt bridge/)).toBeTruthy();
  });

  it('moves between pieces with the arrow keys and clears the selection with Escape', () => {
    render(<Bonds cards={threeCards} best={null} random={mulberry32(13)} now={now} />);
    startGame();
    advance(0);
    const first = benchPieces()[0]!;
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    const second = benchPieces()[1]!;
    expect(document.activeElement).toBe(second);
    fireEvent.click(second);
    expect(second.getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(second, { key: 'Escape' });
    expect(second.getAttribute('aria-pressed')).toBe('false');
  });

  it('joins a pair dragged onto its partner', () => {
    render(<Bonds cards={threeCards} best={null} random={mulberry32(17)} now={now} />);
    startGame();
    const term = pieceOf('b', 'term');
    const definition = pieceOf('b', 'definition');
    Object.defineProperty(document, 'elementFromPoint', { value: () => definition, configurable: true });
    fireEvent.pointerDown(term, { pointerId: 1, button: 0, isPrimary: true, pointerType: 'mouse', clientX: 10, clientY: 10 });
    fireEvent.pointerMove(term, { pointerId: 1, clientX: 90, clientY: 80 });
    fireEvent.pointerUp(term, { pointerId: 1, clientX: 90, clientY: 80 });
    expect(screen.getByText(/Bond formed/)).toBeTruthy();
    expect(benchPieces()).toHaveLength(4);
    expect(moleculeOf('b')).toBeTruthy();
  });

  it('renders plain formula card text with subscript digits', () => {
    const chemCards = [card('a', 'H2O', 'water'), card('b', 'NaCl', 'table salt'), card('c', 'CO2', 'carbon dioxide')];
    render(<Bonds cards={chemCards} best={null} random={mulberry32(19)} now={now} />);
    startGame();
    const water = pieceOf('a', 'term');
    expect(water.querySelector('sub')?.textContent).toBe('2');
    const tile = water.querySelector('.bond-tile');
    expect(tile?.textContent).toBe('H');
    expect(water.textContent).toContain('H2O');
  });

  it('exits back to the intro without finishing the round', () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    render(<Bonds cards={threeCards} best={null} random={mulberry32(23)} now={now} onFinish={onFinish} onRoundDone={onRoundDone} />);
    startGame();
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    expect(screen.getByRole('button', { name: 'Start game' })).toBeTruthy();
    expect(onFinish).not.toHaveBeenCalled();
    expect(onRoundDone).not.toHaveBeenCalled();
  });
});

describe('Bond Lab denaturing', () => {
  /** Synthesis with known orders: b hydrogen (two misses), c hydrophobic (one miss), a strongest rung for the mode (disulfide timed, salt bridge calm). */
  const synthesizeMixed = () => {
    wrongAttempt('b', 'c');
    wrongAttempt('b', 'c');
    bondCard('b');
    expect(screen.getByText(/Bond formed: ··· hydrogen bond/)).toBeTruthy();
    wrongAttempt('c', 'a');
    bondCard('c');
    expect(screen.getByText(/Bond formed: ○○○ hydrophobic contact/)).toBeTruthy();
    bondCard('a');
    expect(screen.getByText(/Molecule complete\. Now the heat comes on/)).toBeTruthy();
  };

  const raiseHeat = (times: number) => {
    for (let i = 0; i < times; i++) fireEvent.click(screen.getByRole('button', { name: /Raise heat/ }));
  };

  it('in calm mode breaks the weakest bonds first and strengthens each rebuild', () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    const onAnswered = vi.fn();
    render(
      <Bonds cards={threeCards} best={null} reducedMotion random={mulberry32(29)} now={now} onFinish={onFinish} onRoundDone={onRoundDone} onAnswered={onAnswered} />
    );
    startGame();
    synthesizeMixed();
    expect(screen.getByText(/weakest interactions give way first/)).toBeTruthy();
    expect(gaugeNow()).toBe('25');

    // No clock in calm mode: time passing changes nothing.
    nowMs += 60_000;
    advance(5_000);
    expect(gaugeNow()).toBe('25');

    // 40 °C: only the hydrogen bond (b) breaks. Calm first tries earn a
    // salt bridge (accuracy only), so a holds a salt bridge here.
    raiseHeat(3);
    expect(gaugeNow()).toBe('40');
    expect(screen.getByText(/weak interaction broke/)).toBeTruthy();
    expect(moleculeOf('b')).toBeNull();
    expect(benchPieces()).toHaveLength(2);
    expect(moleculeOf('a')?.textContent).toContain('salt bridge');
    expect(moleculeOf('c')?.textContent).toContain('hydrophobic contact');

    // Rebonding b strengthens it to a hydrophobic contact and steps the heat up.
    bondCard('b');
    expect(screen.getByText(/Rebonded stronger: ○○○ hydrophobic contact/)).toBeTruthy();
    expect(gaugeNow()).toBe('45');

    // 60 °C: both hydrophobic contacts (b, c) break. A wrong try also steps the heat.
    raiseHeat(3);
    expect(gaugeNow()).toBe('60');
    expect(benchPieces()).toHaveLength(4);
    wrongAttempt('b', 'c');
    expect(screen.getByText('Repelled — no stable bond there.')).toBeTruthy();
    expect(gaugeNow()).toBe('65');
    expect(onAnswered.mock.calls.filter(([id]) => id === 'b')).toHaveLength(1);

    bondCard('b');
    expect(screen.getByText(/Rebonded stronger: \+− salt bridge/)).toBeTruthy();
    bondCard('c');
    expect(gaugeNow()).toBe('75');

    // 80 °C: every salt bridge breaks (a's calm first-try bond included);
    // rebonding them all stronger ends the round early.
    raiseHeat(1);
    expect(gaugeNow()).toBe('80');
    expect(benchPieces()).toHaveLength(6);
    bondCard('a');
    bondCard('b');
    bondCard('c');
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(screen.getByText(/Stability 100%/)).toBeTruthy();
    expect(screen.getByText(/Every bond held strong\.|Missed or weak interactions/)).toBeTruthy();
    expect(screen.getByText(/Beta/)).toBeTruthy();
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith(900);
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 1, total: 3, missed: ['b', 'c'] });

    // Play again deals a fresh bench.
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    expect(benchPieces()).toHaveLength(6);
    expect(screen.getByText(/Synthesis · 0 \/ 3 bonded/)).toBeTruthy();
  });

  it('schedules an unrebuilt weak card for review even without a wrong attempt', () => {
    const onAnswered = vi.fn();
    const onRoundDone = vi.fn();
    render(
      <Bonds cards={threeCards} best={null} reducedMotion random={mulberry32(41)} now={now} onAnswered={onAnswered} onRoundDone={onRoundDone} />
    );
    startGame();
    // Calm first-try bonds are salt bridges. At 80 °C all three break.
    bondCard('a');
    bondCard('b');
    bondCard('c');
    raiseHeat(11);
    expect(gaugeNow()).toBe('80');
    expect(benchPieces()).toHaveLength(6);

    // Rebuild two stronger; leave c broken until the heat peaks.
    bondCard('a');
    bondCard('b');
    raiseHeat(2);
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(screen.getByText(/Missed or weak interactions/)).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith('c', 'missed');
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 2, total: 3, missed: ['c'] });
  });

  it('on the clock, pauses the heat while the tab is hidden and ends at 100 °C', () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    render(<Bonds cards={threeCards} best={null} random={mulberry32(37)} now={now} onFinish={onFinish} onRoundDone={onRoundDone} />);
    startGame();
    synthesizeMixed();
    expect(gaugeNow()).toBe('25');

    // Hidden tab: elapsed wall time does not heat the molecule.
    setVisibility('hidden');
    nowMs += 12_000;
    advance(300);
    expect(gaugeNow()).toBe('25');
    setVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // Visible again: 12 s of heating reaches 55 °C and breaks only the hydrogen bond.
    nowMs += 12_000;
    advance(100);
    expect(gaugeNow()).toBe('55');
    expect(moleculeOf('b')).toBeNull();
    expect(benchPieces()).toHaveLength(2);
    bondCard('b');
    expect(screen.getByText(/Rebonded stronger: ○○○ hydrophobic contact/)).toBeTruthy();

    // Heating to 100 °C ends the round: b's and c's hydrophobic contacts
    // break again, leaving only a's disulfide bridge (3 of 9 strength).
    nowMs += 18_000;
    advance(100);
    expect(screen.getByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(screen.getByText(/Stability 33%/)).toBeTruthy();
    expect(onFinish).toHaveBeenCalledTimes(1);
    const score = onFinish.mock.calls[0][0] as number;
    expect(Number.isInteger(score)).toBe(true);
    expect(score).toBeGreaterThan(300);
    expect(score).toBeLessThanOrEqual(1000);
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 1, total: 3, missed: ['b', 'c'] });
  });
});

/* ── Wave-3 regression tests (written against the fixed behaviour) ────── */

describe('Bond Lab elements (F3 regression)', () => {
  it('recognises W, Ir, Os, Np and Og as elements and in formulas', () => {
    for (const symbol of ['W', 'Ir', 'Os', 'Np', 'Og']) {
      expect(elementTileColors(symbol), symbol).not.toBeNull();
      expect(isPlainFormula(symbol), symbol).toBe(true);
      expect(formulaTokens(symbol), symbol).toEqual([{ kind: 'element', symbol }]);
    }
    expect(isPlainFormula('WO3')).toBe(true);
    expect(formulaTokens('WO3')).toEqual([
      { kind: 'element', symbol: 'W' },
      { kind: 'element', symbol: 'O', subscript: '3' }
    ]);
    expect(firstElementSymbol('WO3')).toBe('W');
  });

  it('reads Fe3+ as Fe with a 3+ charge, not a subscript 3', () => {
    expect(formulaTokens('Fe3+')).toEqual([
      { kind: 'element', symbol: 'Fe' },
      { kind: 'charge', text: '3+' }
    ]);
  });

  it('gives fluorine and chlorine different tile colours', () => {
    expect(elementTileColors('F')?.background).toBeTruthy();
    expect(elementTileColors('Cl')?.background).toBeTruthy();
    expect(elementTileColors('F')?.background).not.toBe(elementTileColors('Cl')?.background);
  });
});

describe('Bond Lab heat science (F5 regression)', () => {
  // Looked up by label, not by rung key, so renaming the internal keys
  // (for example 'single' becoming a non-covalent rung) does not break
  // the specification: the learner-facing names are the contract.
  type BondsSurface = {
    BOND_ORDERS?: readonly string[];
    BOND_LABEL?: Record<string, string>;
    breaksAtTemperature?: (order: string, tempC: number) => boolean;
    ordersBrokenAt?: (orders: readonly string[], tempC: number) => string[];
    upgrade?: (order: string) => string;
  };
  const lib = bondsLib as unknown as BondsSurface;
  const orderByLabel = (label: string): string => {
    const orders = lib.BOND_ORDERS ?? [];
    const labels = lib.BOND_LABEL ?? {};
    const found = orders.find((order) => labels[order]?.toLowerCase() === label);
    expect(found, `a rung labelled "${label}"`).toBeTruthy();
    return found!;
  };

  it('orders the rungs weakest to strongest: hydrogen bond, hydrophobic contact, salt bridge, disulfide bridge', () => {
    expect(lib.BOND_ORDERS).toBeTruthy();
    expect(lib.BOND_LABEL).toBeTruthy();
    expect((lib.BOND_ORDERS ?? []).map((order) => lib.BOND_LABEL?.[order]?.toLowerCase())).toEqual([
      'hydrogen bond',
      'hydrophobic contact',
      'salt bridge',
      'disulfide bridge'
    ]);
    expect(lib.upgrade?.(orderByLabel('hydrogen bond'))).toBe(orderByLabel('hydrophobic contact'));
    expect(lib.upgrade?.(orderByLabel('hydrophobic contact'))).toBe(orderByLabel('salt bridge'));
    expect(lib.upgrade?.(orderByLabel('salt bridge'))).toBe(orderByLabel('disulfide bridge'));
    expect(lib.upgrade?.(orderByLabel('disulfide bridge'))).toBe(orderByLabel('disulfide bridge'));
  });

  it('breaks hydrogen at 40°C, hydrophobic at 60°C, salt bridge at 80°C, and disulfide never at 100°C', () => {
    const breaks = lib.breaksAtTemperature!;
    expect(breaks(orderByLabel('hydrogen bond'), 39)).toBe(false);
    expect(breaks(orderByLabel('hydrogen bond'), 40)).toBe(true);
    expect(breaks(orderByLabel('hydrophobic contact'), 59)).toBe(false);
    expect(breaks(orderByLabel('hydrophobic contact'), 60)).toBe(true);
    expect(breaks(orderByLabel('salt bridge'), 79)).toBe(false);
    expect(breaks(orderByLabel('salt bridge'), 80)).toBe(true);
    expect(breaks(orderByLabel('disulfide bridge'), 100)).toBe(false);
    const brokenAt100 = (lib.ordersBrokenAt?.(lib.BOND_ORDERS ?? [], 100) ?? []).map((order) => lib.BOND_LABEL?.[order]?.toLowerCase());
    expect(brokenAt100).toEqual(['hydrogen bond', 'hydrophobic contact', 'salt bridge']);
  });

  it('names the four non-covalent rungs in the intro legend', () => {
    render(<Bonds cards={threeCards} best={null} random={mulberry32(3)} now={now} />);
    const legend = screen.getByLabelText('Interaction strength legend').textContent?.toLowerCase() ?? '';
    for (const label of ['hydrogen bond', 'hydrophobic contact', 'salt bridge', 'disulfide bridge']) {
      expect(legend, label).toContain(label);
    }
  });

  it('never claims single, double or triple covalent bonds break with heat in the denaturing phase', () => {
    render(<Bonds cards={threeCards} best={null} reducedMotion random={mulberry32(29)} now={now} />);
    startGame();
    bondCard('a');
    bondCard('b');
    bondCard('c');
    expect(screen.getByText(/Molecule complete\. Now the heat comes on/)).toBeTruthy();
    const shown = document.body.textContent?.toLowerCase() ?? '';
    expect(shown).not.toContain('single bond');
    expect(shown).not.toContain('double bond');
    expect(shown).not.toContain('triple bond');
    expect(shown).toMatch(/hydrogen bond|hydrophobic contact|salt bridge|disulfide bridge/);
  });
});

describe('Bond Lab calm mode strength (F7 regression)', () => {
  const labelOf = (cardId: string): string =>
    moleculeOf(cardId)?.querySelector('.bond-symbol-label')?.textContent ?? '';

  it('does not give a slow first-try pair the strongest rung in calm mode', () => {
    render(<Bonds cards={threeCards} best={null} random={mulberry32(7)} now={now} reducedMotion />);
    startGame();
    nowMs += 60_000;
    bondCard('a');
    const molecule = moleculeOf('a')?.textContent ?? '';
    expect(molecule).not.toContain('disulfide');
    expect(molecule).not.toContain('≡');
    expect(labelOf('a')).toBeTruthy();
  });

  it('grades calm first-try pairs the same at any speed (guard)', () => {
    render(<Bonds cards={threeCards} best={null} random={mulberry32(7)} now={now} reducedMotion />);
    startGame();
    bondCard('a');
    nowMs += 60_000;
    bondCard('b');
    expect(labelOf('b')).toBe(labelOf('a'));
    expect(labelOf('a')).toBeTruthy();
  });
});

describe('Bond Lab cancelled drags (F10 regression)', () => {
  it('a tap after a pointercancel still selects the piece', () => {
    render(<Bonds cards={threeCards} best={null} random={mulberry32(7)} now={now} reducedMotion />);
    startGame();
    const piece = pieceOf('a', 'term');
    fireEvent.pointerDown(piece, { pointerId: 3, button: 0, isPrimary: true, pointerType: 'mouse', clientX: 10, clientY: 10 });
    fireEvent.pointerMove(piece, { pointerId: 3, isPrimary: true, pointerType: 'mouse', clientX: 300, clientY: 10 });
    fireEvent.pointerCancel(piece, { pointerId: 3, isPrimary: true, pointerType: 'mouse' });
    fireEvent.click(piece);
    expect(piece.getAttribute('aria-pressed')).toBe('true');
  });

  it('the click following a completed drag stays suppressed (guard)', () => {
    render(<Bonds cards={threeCards} best={null} random={mulberry32(7)} now={now} reducedMotion />);
    startGame();
    const piece = pieceOf('a', 'term');
    fireEvent.pointerDown(piece, { pointerId: 4, button: 0, isPrimary: true, pointerType: 'mouse', clientX: 10, clientY: 10 });
    fireEvent.pointerMove(piece, { pointerId: 4, isPrimary: true, pointerType: 'mouse', clientX: 300, clientY: 10 });
    fireEvent.pointerUp(piece, { pointerId: 4, isPrimary: true, pointerType: 'mouse', clientX: 300, clientY: 10 });
    fireEvent.click(piece);
    expect(piece.getAttribute('aria-pressed')).toBe('false');
  });
});



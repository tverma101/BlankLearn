// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import {
  HELIX_MIN_CARDS,
  HELIX_ROUND,
  baseForTerm,
  blankGroups,
  damerauLevenshtein,
  dealHelix,
  gradeHelixAnswer,
  helixEligible,
  helixUsableCards,
  letterPattern,
  letterPatternText,
  looksLikeFormula,
  maxHintsFor,
  mutationPairForTerm,
  pairForTerm,
  pointsForAnswer,
  repairInsertIndex,
  streakMultiplier,
  typoAllowance,
  withRepairQueued
} from '../../src/client/helix';
import Helix from '../../src/client/components/Helix';
import { clientStorage } from '../../src/client/clientStorage';

// A prior round may have saved a choice; each scenario starts with its own default.
beforeEach(() => clientStorage.removeItem('blanklearn:calm-mode:v1'));

/** A seeded random, so deals are exact in tests. */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const card = (id: string, term: string, definition: string): StudyCard => ({ id, kind: 'definition', term, definition, context: '', line: 1 });

const TERMS = ['Photosynthesis', 'Mitochondria', 'Chlorophyll', 'Stomata', 'Glucose', 'Ribosome', 'Nucleus', 'Vacuole'];
const makeCards = (count: number): StudyCard[] =>
  TERMS.slice(0, count).map((term, i) => card(`card-${term}`, term, `Definition of ${term} for the strand`));

const CARDS = makeCards(5);

afterEach(() => cleanup());

describe('dealHelix and eligibility', () => {
  it('needs at least three distinct usable cards', () => {
    expect(HELIX_MIN_CARDS).toBe(3);
    expect(helixEligible(makeCards(3))).toBe(true);
    expect(helixEligible(makeCards(2))).toBe(false);
    expect(helixEligible([])).toBe(false);
    expect(
      helixEligible([card('a', 'Same', 'one'), card('b', 'Same', 'two'), card('c', 'Other', 'one'), card('d', 'Third', 'three')])
    ).toBe(false);
  });

  it('keeps one card per term and per definition, and drops blank sides and duplicate ids', () => {
    const cards = [
      card('a', 'Alpha', 'first definition'),
      card('a', 'Alpha again', 'repeated id definition'),
      card('b', 'Alpha', 'second definition'),
      card('c', 'Beta', 'first definition'),
      card('d', '', 'blank term definition'),
      card('e', 'Gamma', '   '),
      card('f', 'Delta', 'fourth definition')
    ];
    expect(helixUsableCards(cards).map((c) => c.id)).toEqual(['a', 'f']);
  });

  it('deals at most twelve cards deterministically for a seeded random', () => {
    const many = Array.from({ length: 15 }, (_, i) => card(`c${i}`, `Term number ${i}`, `Definition number ${i} here`));
    const first = dealHelix(many, mulberry32(7));
    const second = dealHelix(many, mulberry32(7));
    expect(first).toHaveLength(HELIX_ROUND);
    expect(first.map((c) => c.id)).toEqual(second.map((c) => c.id));
    expect(new Set(first.map((c) => c.id)).size).toBe(HELIX_ROUND);
    expect(dealHelix(makeCards(4), mulberry32(1)).length).toBe(4);
    expect(dealHelix(makeCards(4), mulberry32(1), 0)).toEqual([]);
  });

  it('spaces a repair two cards later, or at the end of a short queue', () => {
    expect(repairInsertIndex(5)).toBe(2);
    expect(repairInsertIndex(1)).toBe(1);
    expect(repairInsertIndex(0)).toBe(0);
    expect(withRepairQueued(['b', 'c', 'd'], 'a')).toEqual(['b', 'c', 'a', 'd']);
    expect(withRepairQueued(['b'], 'a')).toEqual(['b', 'a']);
    expect(withRepairQueued([], 'a')).toEqual(['a']);
  });
});

describe('scoring helpers', () => {
  it('tiers the polymerase multiplier at streaks of three and five', () => {
    expect(streakMultiplier(0)).toBe(1);
    expect(streakMultiplier(2)).toBe(1);
    expect(streakMultiplier(3)).toBe(1.5);
    expect(streakMultiplier(4)).toBe(1.5);
    expect(streakMultiplier(5)).toBe(2);
    expect(streakMultiplier(9)).toBe(2);
  });

  it('scores first tries with the multiplier and repairs flat, halving per hint', () => {
    expect(pointsForAnswer(true, 0, 1)).toBe(100);
    expect(pointsForAnswer(true, 0, 3)).toBe(150);
    expect(pointsForAnswer(true, 0, 5)).toBe(200);
    expect(pointsForAnswer(true, 1, 1)).toBe(50);
    expect(pointsForAnswer(true, 2, 3)).toBe(38);
    expect(pointsForAnswer(false, 0, 7)).toBe(50);
    expect(pointsForAnswer(false, 1, 7)).toBe(25);
    expect(pointsForAnswer(false, 2, 1)).toBe(13);
  });
});

describe('base pairs', () => {
  it('chooses the base from the term letters deterministically and pairs complements', () => {
    expect(baseForTerm('Photosynthesis')).toBe('T');
    expect(pairForTerm('Photosynthesis')).toEqual({ left: 'T', right: 'A' });
    expect(pairForTerm('Glucose')).toEqual({ left: 'G', right: 'C' });
    expect(pairForTerm('Stomata')).toEqual({ left: 'T', right: 'A' });
    const odd = pairForTerm('Myrrh');
    expect(odd.left).toMatch(/^[ACGT]$/);
    expect(pairForTerm('Myrrh')).toEqual(odd);
  });

  it('makes every mutation pair mismatched', () => {
    for (const term of [...TERMS, 'Myrrh', 'H2O', 'x']) {
      const mutation = mutationPairForTerm(term);
      const matched = pairForTerm(term);
      expect(mutation.left).toBe(matched.left);
      expect(mutation.right).not.toBe(matched.right);
    }
  });
});

describe('blank pattern and hints', () => {
  it('counts non-space characters per word', () => {
    expect(letterPattern('cell wall')).toEqual([4, 4]);
    expect(letterPattern('H2O')).toEqual([3]);
    expect(letterPattern('  plant   cell  ')).toEqual([5, 4]);
    expect(letterPatternText('plant cell')).toBe('(5, 4)');
    expect(letterPatternText('Glucose')).toBe('(7)');
  });

  it('reveals letters in reading order and never the last character', () => {
    expect(blankGroups('cell wall', 0)).toEqual([
      ['_', '_', '_', '_'],
      ['_', '_', '_', '_']
    ]);
    expect(blankGroups('cell wall', 1)[0]?.[0]).toBe('c');
    expect(blankGroups('cell wall', 5)[1]?.[0]).toBe('w');
    expect(maxHintsFor('H2O')).toBe(2);
    expect(blankGroups('H2O', 99)).toEqual([['H', '2', '_']]);
    expect(maxHintsFor('I')).toBe(0);
    expect(blankGroups('', 3)).toEqual([]);
  });
});

describe('damerauLevenshtein', () => {
  it('counts edits with adjacent transpositions at cost one', () => {
    expect(damerauLevenshtein('', '')).toBe(0);
    expect(damerauLevenshtein('abc', 'abc')).toBe(0);
    expect(damerauLevenshtein('abc', 'abd')).toBe(1);
    expect(damerauLevenshtein('abc', 'acb')).toBe(1);
    expect(damerauLevenshtein('receive', 'recieve')).toBe(1);
    expect(damerauLevenshtein('kitten', 'sitting')).toBe(3);
    expect(damerauLevenshtein('photosynthesis', 'photosyntesis')).toBe(1);
    expect(damerauLevenshtein('', 'abcd')).toBe(4);
  });

  it('allows one typo from five characters and two from ten', () => {
    expect(typoAllowance('cell')).toBe(0);
    expect(typoAllowance('plant')).toBe(1);
    expect(typoAllowance('chlorophyl')).toBe(2);
    expect(typoAllowance('photosynthesis')).toBe(2);
  });
});

describe('looksLikeFormula', () => {
  it('spots chemistry formulas and written maths', () => {
    for (const term of ['H2O', 'CO2', 'Co', 'CO', 'Fe2O3', 'Ca(OH)2', 'NaCl', 'H2SO4', 'x^2', 'x_1', 'SO4^2-', '$H2O$']) {
      expect(looksLikeFormula(term), term).toBe(true);
    }
  });

  it('leaves ordinary words and spaced prose on the forgiving path', () => {
    for (const term of ['Water', 'DNA', 'ATP', 'Gold', 'cell wall', 'Apollo 11', 'vitamin B12', 'Photosynthesis', '']) {
      expect(looksLikeFormula(term), term).toBe(false);
    }
  });
});

describe('gradeHelixAnswer', () => {
  const outcome = (expected: string, submitted: string) => gradeHelixAnswer(expected, submitted).outcome;

  it('is trim, case, accent, and whitespace insensitive for ordinary terms', () => {
    expect(outcome('Photosynthesis', '  photosynTHESIS ')).toBe('correct');
    expect(outcome('Résumé', 'resume')).toBe('correct');
    expect(outcome('Café', 'CAFE')).toBe('correct');
    expect(outcome('cell wall', 'Cell   Wall')).toBe('correct');
    expect(outcome('Überlongtermword', 'uberlongtermword')).toBe('correct');
  });

  it('ignores surrounding punctuation and a leading article on either side', () => {
    expect(outcome('Glucose', '"Glucose".')).toBe('correct');
    expect(outcome('Glucose', '  (glucose), ')).toBe('correct');
    expect(outcome('The Beatles', 'Beatles')).toBe('correct');
    expect(outcome('Beatles', 'the Beatles')).toBe('correct');
    expect(outcome('A Team', 'team')).toBe('correct');
    expect(outcome('An Apple', 'the apple')).toBe('correct');
  });

  it('accepts a near-miss typo as close, within the length allowance', () => {
    expect(outcome('Photosynthesis', 'photosyntesis')).toBe('close');
    expect(outcome('Photosynthesis', 'photosyntheis')).toBe('close');
    expect(outcome('Plant', 'plan')).toBe('close');
    expect(damerauLevenshtein('photosynthesis', 'photsyntesis')).toBe(2);
    expect(outcome('Photosynthesis', 'photsyntesis')).toBe('close');
    expect(outcome('Cell', 'cel')).toBe('wrong');
    expect(outcome('Photosynthesis', 'photo')).toBe('wrong');
    expect(outcome('Glucose', 'cellulose')).toBe('wrong');
  });

  it('keeps internal punctuation meaningful', () => {
    expect(outcome('mother-in-law', 'mother in law')).toBe('close');
    expect(outcome('mother-in-law', 'mother-in-law')).toBe('correct');
  });

  it('grades formulas exactly and case-sensitively, numbers included', () => {
    expect(outcome('H2O', 'H2O')).toBe('correct');
    expect(outcome('H2O', 'h2o')).toBe('wrong');
    expect(outcome('H2O', 'H2O.')).toBe('correct');
    expect(outcome('H2O', 'HO')).toBe('wrong');
    expect(outcome('Co', 'CO')).toBe('wrong');
    expect(outcome('CO', 'Co')).toBe('wrong');
    expect(outcome('CO', 'CO')).toBe('correct');
    expect(outcome('Fe2O3', 'Fe2O3')).toBe('correct');
    expect(outcome('Fe2O3', 'Fe2O4')).toBe('wrong');
    expect(outcome('x^2', 'x^2')).toBe('correct');
    expect(outcome('x^2', 'X^2')).toBe('wrong');
    expect(outcome('$x^2$', 'x^2')).toBe('correct');
    expect(outcome('H₂O', 'H2O')).toBe('correct');
  });

  it('requires exact numbers in non-formula terms and never typo-tolerates them', () => {
    expect(outcome('Apollo 11', 'apollo 11')).toBe('correct');
    expect(outcome('Apollo 11', 'Apollo 12')).toBe('wrong');
    expect(outcome('Apollo 11', 'Apollo 1')).toBe('wrong');
    expect(outcome('Apollo 11', 'Applo 11')).toBe('wrong');
  });

  it('grades an empty or whitespace submission wrong and reports the normalised forms', () => {
    expect(outcome('Glucose', '   ')).toBe('wrong');
    const grade = gradeHelixAnswer('The Café', ' cafe ');
    expect(grade.outcome).toBe('correct');
    expect(grade.normalizedExpected).toBe('cafe');
    expect(grade.normalizedSubmitted).toBe('cafe');
  });
});

/* ── Component ─────────────────────────────────────────────────────── */

const termInput = () => screen.getByLabelText('Type the term') as HTMLInputElement;
const currentCard = (cards: readonly StudyCard[] = CARDS): StudyCard => {
  const shown = document.querySelector('.helix-definition')?.textContent ?? '';
  return cards.find((c) => shown.includes(c.definition))!;
};
const typeAndSubmit = (text: string) => {
  const input = termInput();
  fireEvent.change(input, { target: { value: text } });
  fireEvent.submit(input.closest('form') as HTMLFormElement);
};
const continueIfRevealed = () => {
  const button = screen.queryByRole('button', { name: 'Continue' });
  if (button) fireEvent.click(button);
};
const startRound = () => fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
const rungEls = () => [...document.querySelectorAll('.helix-rung')];

describe('Helix component', () => {
  it('shows a friendly message below three usable cards', () => {
    render(<Helix cards={makeCards(2)} best={null} random={mulberry32(1)} />);
    expect(screen.getByText(/at least three cards/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start round' })).toBeNull();
  });

  it('shows the best score on the intro and starts a round', () => {
    render(<Helix cards={CARDS} best={420} random={mulberry32(3)} />);
    expect(screen.getByText(/Best: 420\./)).toBeTruthy();
    startRound();
    expect(termInput()).toBeTruthy();
    expect(document.activeElement).toBe(termInput());
    expect(screen.getByText(/Strand 0 \/ 5 pairs/)).toBeTruthy();
    // The unanswered term is in no accessible name.
    expect(termInput().getAttribute('aria-label')).toBe('Type the term');
    expect(document.title).not.toContain(currentCard().term);
    expect(document.querySelector('.helix-blanks')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('a right answer zips a matched pair, reports correct once, and keeps focus', () => {
    const onAnswered = vi.fn();
    render(<Helix cards={CARDS} best={null} random={mulberry32(5)} onAnswered={onAnswered} />);
    startRound();
    const asked = currentCard();
    typeAndSubmit(asked.term.toLowerCase());
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(asked.id, 'correct');
    expect(screen.getByText(/Correct! \+100 points/)).toBeTruthy();
    expect(rungEls()).toHaveLength(1);
    expect(rungEls()[0]?.classList.contains('is-match')).toBe(true);
    expect(rungEls()[0]?.classList.contains('is-new')).toBe(true);
    expect(document.querySelector('.game-score')?.textContent).toBe('100');
    expect(termInput().value).toBe('');
    expect(document.activeElement).toBe(termInput());
    expect(currentCard().id).not.toBe(asked.id);
  });

  it('three in a row earn the polymerase multiplier', () => {
    render(<Helix cards={CARDS} best={null} random={mulberry32(9)} />);
    startRound();
    for (let i = 0; i < 3; i += 1) typeAndSubmit(currentCard().term);
    expect(document.querySelector('.game-score')?.textContent).toBe('350');
    expect(screen.getByText(/polymerase ×1\.5/)).toBeTruthy();
    expect(screen.getByText(/streak 3/)).toBeTruthy();
  });

  it('a wrong answer mutates, reports missed once, and its repair earns half', async () => {
    const onAnswered = vi.fn();
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    render(<Helix cards={CARDS} best={null} random={mulberry32(13)} onAnswered={onAnswered} onFinish={onFinish} onRoundDone={onRoundDone} />);
    startRound();
    const first = currentCard();
    typeAndSubmit('definitely not the term');
    expect(screen.getByText(new RegExp(`Not quite: the answer was ${first.term}`))).toBeTruthy();
    expect(screen.getByText(/The term is:/)).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(first.id, 'missed');
    expect(rungEls()[0]?.classList.contains('is-mutation')).toBe(true);
    continueIfRevealed();
    // Answer everything else right; the missed card returns for its repair.
    let repaired = false;
    for (let guard = 0; guard < 16 && !screen.queryByRole('button', { name: 'Play again' }); guard += 1) {
      continueIfRevealed();
      if (!document.querySelector('.helix-input')) break;
      const asked = currentCard();
      typeAndSubmit(asked.term);
      if (asked.id === first.id) repaired = true;
    }
    expect(repaired).toBe(true);
    expect(await screen.findByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(rungEls().find((r) => r.classList.contains('is-repaired'))).toBeTruthy();
    expect(rungEls().some((r) => r.classList.contains('is-mutation'))).toBe(false);
    // The missed card reported 'correct' exactly once, on its repair, never a second miss.
    const answeredCalls = onAnswered.mock.calls as Array<[string, string]>;
    expect(answeredCalls.filter(([id, outcome]) => id === first.id && outcome === 'missed')).toHaveLength(1);
    expect(answeredCalls.filter(([id, outcome]) => id === first.id && outcome === 'correct')).toHaveLength(1);
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(Number.isInteger(onFinish.mock.calls[0][0])).toBe(true);
    expect(onFinish.mock.calls[0][0]).toBeGreaterThan(0);
    expect(onRoundDone).toHaveBeenCalledTimes(1);
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 4, total: 5, missed: [first.id] });
    expect(screen.getByText(/80% right first try/)).toBeTruthy();
    expect(screen.queryByText(/Missed — still mutated/)).toBeNull();
  });

  it('a near-miss typo is close enough and shows the exact spelling', () => {
    const onAnswered = vi.fn();
    render(<Helix cards={CARDS} best={null} random={mulberry32(21)} onAnswered={onAnswered} />);
    startRound();
    for (let guard = 0; guard < 8 && currentCard().term !== 'Photosynthesis'; guard += 1) typeAndSubmit(currentCard().term);
    expect(currentCard().term).toBe('Photosynthesis');
    typeAndSubmit('photosyntesis');
    expect(screen.getByText(/Close enough — check the spelling: Photosynthesis/)).toBeTruthy();
    expect((onAnswered.mock.calls as Array<[string, string]>).filter(([id, outcome]) => id === 'card-Photosynthesis' && outcome === 'correct')).toHaveLength(1);
    expect(rungEls().some((r) => r.classList.contains('is-match'))).toBe(true);
  });

  it('a hint reveals the next letter and halves the card, and stops at the last letter', () => {
    render(<Helix cards={CARDS} best={null} random={mulberry32(27)} />);
    startRound();
    const asked = currentCard();
    fireEvent.click(screen.getByRole('button', { name: 'Hint' }));
    const slots = [...document.querySelectorAll('.helix-blank')];
    expect(slots[0]?.textContent).toBe(asked.term[0]);
    expect(slots[1]?.textContent).toBe('_');
    expect(screen.getByRole('button', { name: 'Hint (1)' })).toBeTruthy();
    expect(document.activeElement).toBe(termInput());
    typeAndSubmit(asked.term);
    expect(document.querySelector('.game-score')?.textContent).toBe('50');
    // Exhaust the hints on the next card: the last letter is never revealed.
    const next = currentCard();
    for (let i = 0; i < next.term.length + 2; i += 1) {
      const button = screen.queryByRole('button', { name: /Hint/ });
      if (!button || (button as HTMLButtonElement).disabled) break;
      fireEvent.click(button);
    }
    const nextSlots = [...document.querySelectorAll('.helix-blank')].map((s) => s.textContent);
    expect(nextSlots.at(-1)).toBe('_');
    expect(nextSlots.join('')).toContain(next.term.slice(0, -1));
    expect((screen.getByRole('button', { name: /Hint/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('Show me reveals the term as a miss without a typed answer, and empty Enter does nothing', () => {
    const onAnswered = vi.fn();
    render(<Helix cards={CARDS} best={null} random={mulberry32(31)} onAnswered={onAnswered} />);
    startRound();
    const asked = currentCard();
    fireEvent.submit(termInput().closest('form') as HTMLFormElement);
    expect(onAnswered).not.toHaveBeenCalled();
    expect(currentCard().id).toBe(asked.id);
    fireEvent.click(screen.getByRole('button', { name: 'Show me' }));
    expect(onAnswered).toHaveBeenCalledWith(asked.id, 'missed');
    expect(screen.getByText(/The answer was:/)).toBeTruthy();
    expect(rungEls()[0]?.classList.contains('is-mutation')).toBe(true);
  });

  it('letters typed into the field never fire game shortcuts', () => {
    render(<Helix cards={CARDS} best={null} random={mulberry32(37)} />);
    startRound();
    const input = termInput();
    fireEvent.change(input, { target: { value: 'h' } });
    fireEvent.keyDown(input, { key: 'h' });
    expect(termInput().value).toBe('h');
    expect([...document.querySelectorAll('.helix-blank')].every((s) => s.textContent === '_')).toBe(true);
    expect(screen.queryByText(/Hint used/)).toBeNull();
  });

  it('calm mode drops the clock and stills the strand', () => {
    render(<Helix cards={CARDS} best={null} random={mulberry32(41)} reducedMotion />);
    startRound();
    expect(document.querySelector('.helix-game')?.classList.contains('is-calm')).toBe(true);
    expect(screen.queryByRole('progressbar', { name: 'Time left in round' })).toBeNull();
    expect(document.querySelector('.helix-spin')?.classList.contains('is-static')).toBe(true);
    expect(screen.getByRole('button', { name: 'Calm mode: on' })).toBeTruthy();
    typeAndSubmit(currentCard().term);
    expect(document.querySelector('.game-score')?.textContent).toBe('100');
  });

  it('the clock ends the round once, with unfinished cards neither correct nor newly missed', async () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    const onAnswered = vi.fn();
    render(<Helix cards={CARDS} best={null} random={mulberry32(43)} roundMs={250} onFinish={onFinish} onRoundDone={onRoundDone} onAnswered={onAnswered} />);
    startRound();
    expect(screen.getByRole('progressbar', { name: 'Time left in round' })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Play again' }, { timeout: 5000 })).toBeTruthy();
    expect(onFinish).toHaveBeenCalledTimes(1);
    expect(onFinish).toHaveBeenCalledWith(0);
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 0, total: 5, missed: [] });
    expect(onAnswered).not.toHaveBeenCalled();
  });

  it('missing every card twice finishes with the mutations and missed list, then plays again', async () => {
    const onAnswered = vi.fn();
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    render(<Helix cards={CARDS} best={null} random={mulberry32(47)} onAnswered={onAnswered} onFinish={onFinish} onRoundDone={onRoundDone} />);
    startRound();
    for (let guard = 0; guard < 24 && !screen.queryByRole('button', { name: 'Play again' }); guard += 1) {
      continueIfRevealed();
      if (!document.querySelector('.helix-input')) break;
      typeAndSubmit('not the term at all');
    }
    expect(await screen.findByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(rungEls().every((r) => r.classList.contains('is-mutation'))).toBe(true);
    expect(rungEls()).toHaveLength(5);
    const missedIds = (onAnswered.mock.calls as Array<[string, string]>).filter(([, o]) => o === 'missed').map(([id]) => id);
    expect(new Set(missedIds)).toEqual(new Set(CARDS.map((c) => c.id)));
    expect(missedIds).toHaveLength(5);
    expect(onRoundDone.mock.calls[0][0].correct).toBe(0);
    expect(onRoundDone.mock.calls[0][0].total).toBe(5);
    expect(new Set(onRoundDone.mock.calls[0][0].missed)).toEqual(new Set(CARDS.map((c) => c.id)));
    expect(screen.getByText(/0% right first try/)).toBeTruthy();
    expect(screen.getByText('Missed — still mutated')).toBeTruthy();
    for (const c of CARDS) expect(document.querySelector('.helix-missed')?.textContent).toContain(c.term);
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    expect(termInput()).toBeTruthy();
    expect(rungEls()).toHaveLength(0);
    expect(document.querySelector('.game-score')?.textContent).toBe('0');
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it('exit returns to the intro without finishing', async () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    render(<Helix cards={CARDS} best={null} random={mulberry32(53)} onFinish={onFinish} onRoundDone={onRoundDone} />);
    startRound();
    typeAndSubmit(currentCard().term);
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    expect(await screen.findByRole('button', { name: 'Start round' })).toBeTruthy();
    expect(onFinish).not.toHaveBeenCalled();
    expect(onRoundDone).not.toHaveBeenCalled();
  });
});

/* ── Wave-3 regression tests (written against the fixed behaviour) ────── */

describe('Helix formula detection (F2 regression)', () => {
  const outcome = (expected: string, submitted: string) => gradeHelixAnswer(expected, submitted).outcome;

  it('does not treat snake_case identifiers or element-symbol English words as formulas', () => {
    for (const term of ['snake_case', 'my_func', 'No', 'Be', 'He', 'At', 'In', 'As']) {
      expect(looksLikeFormula(term), term).toBe(false);
    }
  });

  it('still treats real formulas and maths subscripts as formulas (guard)', () => {
    for (const term of ['x_1', 'x_{n}', 'H2O', 'NaCl', 'CO2', 'Fe2O3']) {
      expect(looksLikeFormula(term), term).toBe(true);
    }
  });

  it('grades snake_case with typo allowance and No case-insensitively, but H2O exactly', () => {
    expect(['close', 'correct']).toContain(outcome('snake_case', 'snake_cas'));
    expect(outcome('snake_case', 'Snake_Case')).toBe('correct');
    expect(outcome('No', 'no')).toBe('correct');
    expect(outcome('H2O', 'h2o')).toBe('wrong');
  });

  it('reveals a missed snake_case term with its underscore intact', () => {
    const cards = [
      card('s', 'snake_case', 'A naming style joining words with underscores'),
      card('b', 'Beta', 'Second Greek letter'),
      card('g', 'Gamma', 'Third Greek letter')
    ];
    render(<Helix cards={cards} best={null} random={() => 0.999} reducedMotion />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    expect(document.querySelector('.helix-definition')?.textContent).toContain('naming style');
    typeAndSubmit('snake_cas');
    const cue = document.querySelector('.helix-cue')?.textContent ?? '';
    expect(cue).toContain('snake_case');
    expect(cue).not.toContain('snakecase');
  });
});

describe('Helix decomposed accents (F6 regression)', () => {
  const nfdCafe = 'cafe\u0301';

  it('counts decomposed café as four letters, with no phantom slot', () => {
    expect(letterPattern(nfdCafe)).toEqual([4]);
    expect(letterPatternText(nfdCafe)).toBe('(4)');
    expect(blankGroups(nfdCafe, 0)).toEqual([['_', '_', '_', '_']]);
  });

  it('shows four letter slots for decomposed café on screen', () => {
    const cards = [
      card('cafe', nfdCafe, 'A cosy coffee shop'),
      card('b', 'Beta', 'Second Greek letter'),
      card('g', 'Gamma', 'Third Greek letter')
    ];
    render(<Helix cards={cards} best={null} random={() => 0.999} reducedMotion />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    expect(document.querySelector('.helix-definition')?.textContent).toContain('coffee shop');
    expect(document.querySelectorAll('.helix-blank')).toHaveLength(4);
  });
});

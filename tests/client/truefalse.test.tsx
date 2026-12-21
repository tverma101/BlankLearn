// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudyCard } from '../../src/core/facts';
import TrueFalse from '../../src/client/components/TrueFalse';
import {
  TRUEFALSE_TIME_MS,
  arrangeVerdicts,
  buildClaims,
  confusableScore,
  definitionWords,
  pickConfusable,
  trueFalsePoints,
  type TrueFalseClaim
} from '../../src/client/truefalse';
import { clientStorage } from '../../src/client/clientStorage';

// A prior round may have saved a choice; each scenario starts with its own default.
beforeEach(() => clientStorage.removeItem('blanklearn:game-settings:v1'));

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

const WORDS = ['Mercury', 'Venus', 'Earth', 'Mars', 'Jupiter', 'Saturn', 'Uranus', 'Neptune'];

function card(id: number, term: string, definition: string): StudyCard {
  return { id: `card_${String(id).padStart(16, '0')}`, kind: 'definition', term, definition, context: '', line: id };
}

function makeCards(count: number): StudyCard[] {
  return WORDS.slice(0, count).map((term, i) => card(i + 1, term, `Definition of ${term}`));
}

const CARDS = makeCards(5);

/** The claim on screen, read back from the card itself (never from hidden state). */
function shownClaim(cards: readonly StudyCard[] = CARDS): { card: StudyCard; isTrue: boolean } {
  const termText = document.querySelector('.tf-term')?.textContent ?? '';
  const found = cards.find((c) => termText.includes(c.term));
  expect(found, `claim term in: ${termText}`).toBeTruthy();
  const shownText = document.querySelector('.tf-definition')?.textContent ?? '';
  return { card: found!, isTrue: shownText.includes(found!.definition) };
}

function judgeButton(guessTrue: boolean): HTMLButtonElement {
  return screen.getByRole('button', { name: guessTrue ? 'True' : 'False' }) as HTMLButtonElement;
}

function judgeCorrectly(cards: readonly StudyCard[] = CARDS) {
  const { isTrue } = shownClaim(cards);
  fireEvent.click(judgeButton(isTrue));
}

function judgeWrongly(cards: readonly StudyCard[] = CARDS) {
  const { isTrue } = shownClaim(cards);
  fireEvent.click(judgeButton(!isTrue));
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

const setVisibility = (state: string) => {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setVisibility('visible');
});

describe('true-or-false deal (pure logic)', () => {
  it('deals up to 16 distinct terms, about half true, deterministically', () => {
    const cards = Array.from({ length: 20 }, (_, i) => card(i + 1, `Term ${i + 1}`, `Definition number ${i + 1}`));
    const a = buildClaims(cards, mulberry32(7));
    const b = buildClaims(cards, mulberry32(7));
    expect(a).toEqual(b);
    expect(a).toHaveLength(16);
    expect(new Set(a.map((c) => c.cardId)).size).toBe(16);
    expect(new Set(a.map((c) => c.term)).size).toBe(16);
    expect(a.filter((c) => c.isTrue)).toHaveLength(8);
    expect(a.filter((c) => !c.isTrue)).toHaveLength(8);
  });

  it('never repeats one verdict more than three times in a row', () => {
    for (let seed = 0; seed < 100; seed += 1) {
      const pattern = arrangeVerdicts(16, mulberry32(seed));
      expect(pattern.filter(Boolean)).toHaveLength(8);
      let run = 1;
      let worst = 1;
      for (let i = 1; i < pattern.length; i += 1) {
        run = pattern[i] === pattern[i - 1] ? run + 1 : 1;
        worst = Math.max(worst, run);
      }
      expect(worst, `seed ${seed}`).toBeLessThanOrEqual(3);
    }
    expect(arrangeVerdicts(5, mulberry32(1)).filter(Boolean)).toHaveLength(3);
    expect(arrangeVerdicts(4, mulberry32(1)).filter(Boolean)).toHaveLength(2);
    expect(arrangeVerdicts(1, mulberry32(1))).toEqual([true]);
    expect(arrangeVerdicts(0, mulberry32(1))).toEqual([]);
  });

  it('false claims show another card definition, never the right one', () => {
    const cards = makeCards(6);
    const byId = new Map(cards.map((c) => [c.id, c]));
    for (const claim of buildClaims(cards, mulberry32(3))) {
      const own = byId.get(claim.cardId)!;
      expect(claim.term).toBe(own.term);
      expect(claim.correctDefinition).toBe(own.definition);
      if (claim.isTrue) {
        expect(claim.shownDefinition).toBe(own.definition);
        expect(claim.wrongCardId).toBeNull();
      } else {
        expect(claim.shownDefinition).not.toBe(own.definition);
        expect(claim.wrongCardId).not.toBe(claim.cardId);
        expect(claim.shownDefinition).toBe(byId.get(claim.wrongCardId!)?.definition);
      }
    }
  });

  it('prefers a confusable definition that shares words with the right one', () => {
    const target = card(1, 'Alpha', 'a small nocturnal mammal that eats insects at night');
    const sharing = card(2, 'Beta', 'small nocturnal mammal');
    const similarLength = card(3, 'Gamma', 'the long curved horn of a unicorn used in heraldry and old stories told');
    const filler = card(4, 'Delta', 'a river delta forming wetlands where birds nest each spring');
    const cards = [target, sharing, similarLength, filler];
    expect(confusableScore(target.definition, sharing.definition)).toBeGreaterThan(
      confusableScore(target.definition, similarLength.definition)
    );
    expect(pickConfusable(target, cards)?.id).toBe(sharing.id);
    // Wherever the seeded deal makes Alpha a false claim, Beta is the pairing.
    let sawFalse = false;
    for (let seed = 1; seed <= 30; seed += 1) {
      const claim = buildClaims(cards, mulberry32(seed)).find((c) => c.cardId === target.id);
      if (claim && !claim.isTrue) {
        sawFalse = true;
        expect(claim.shownDefinition).toBe(sharing.definition);
      }
    }
    expect(sawFalse).toBe(true);
  });

  it('stays sound when many cards share words, terms or definitions', () => {
    const cards = [
      card(1, 'One', 'shared words about apples and orchards'),
      card(2, 'Two', 'shared words about apples and orchards'),
      card(3, 'One', 'another definition entirely here'),
      card(4, 'Three', 'shared words about rivers and deltas'),
      card(5, 'Four', 'shared words about rivers and deltas'),
      card(6, 'Five', 'unique mountain definition here'),
      card(7, 'Six', 'unique ocean definition here')
    ];
    for (let seed = 1; seed <= 20; seed += 1) {
      const claims = buildClaims(cards, mulberry32(seed));
      expect(claims.length).toBeGreaterThanOrEqual(4);
      expect(new Set(claims.map((c) => c.term)).size).toBe(claims.length);
      for (const claim of claims) {
        if (!claim.isTrue) expect(claim.shownDefinition).not.toBe(claim.correctDefinition);
      }
    }
    // Only three distinct definitions cannot field a round at all.
    const thin = makeCards(6).map((c, i) => ({ ...c, definition: `Only ${Math.min(i, 2)} of three` }));
    expect(buildClaims(thin, mulberry32(1))).toEqual([]);
  });

  it('deals exactly four claims from exactly four cards, and none from fewer', () => {
    expect(buildClaims(makeCards(4), mulberry32(5))).toHaveLength(4);
    expect(buildClaims(makeCards(4), mulberry32(5)).filter((c) => c.isTrue)).toHaveLength(2);
    expect(buildClaims(makeCards(3), mulberry32(5))).toEqual([]);
    expect(buildClaims([], mulberry32(5))).toEqual([]);
    expect(buildClaims(makeCards(4), mulberry32(5), 2)).toEqual([]);
  });

  it('deals fast from a 300-card set', () => {
    const cards = Array.from({ length: 300 }, (_, i) => card(i + 1, `Term ${i + 1}`, `Definition ${i + 1} about topic ${i + 1} in detail`));
    const started = performance.now();
    const claims = buildClaims(cards, mulberry32(11));
    const elapsed = performance.now() - started;
    expect(claims).toHaveLength(16);
    expect(elapsed).toBeLessThan(1_500);
  });

  it('keeps unicode, accents, math and long text intact', () => {
    const long = `${'A very long definition that keeps going with detail. '.repeat(12).trim()} The end.`;
    const cards = [
      card(1, 'café', 'A coffee house in $x^2 + 1$ notation'),
      card(2, 'naïve', 'Showing innocent trust, like `code`'),
      card(3, 'π', 'The circle constant'),
      card(4, '日本語', long)
    ];
    const claims: TrueFalseClaim[] = buildClaims(cards, mulberry32(2));
    expect(claims).toHaveLength(4);
    expect(new Set(claims.map((c) => c.correctDefinition))).toEqual(new Set(cards.map((c) => c.definition)));
    expect(claims.some((c) => c.correctDefinition.startsWith('A very long definition'))).toBe(true);
    expect(definitionWords('A café, a CAFÉ! $x^2$ naïve')).toEqual(new Set(['café', 'x', '2', 'naïve']));
  });

  it('scores right judgements with streak and speed bonuses, always integer', () => {
    const base = { remainingMs: 0, timeMs: TRUEFALSE_TIME_MS, calm: true };
    expect(trueFalsePoints({ ...base, correct: true, streak: 1 })).toBe(100);
    expect(trueFalsePoints({ ...base, correct: true, streak: 2 })).toBe(110);
    expect(trueFalsePoints({ ...base, correct: true, streak: 6 })).toBe(150);
    expect(trueFalsePoints({ ...base, correct: true, streak: 25 })).toBe(150);
    expect(trueFalsePoints({ correct: true, streak: 1, remainingMs: TRUEFALSE_TIME_MS, timeMs: TRUEFALSE_TIME_MS, calm: false })).toBe(150);
    expect(trueFalsePoints({ correct: true, streak: 1, remainingMs: TRUEFALSE_TIME_MS / 2, timeMs: TRUEFALSE_TIME_MS, calm: false })).toBe(125);
    expect(trueFalsePoints({ correct: false, streak: 9, remainingMs: TRUEFALSE_TIME_MS, timeMs: TRUEFALSE_TIME_MS, calm: false })).toBe(0);
    for (let streak = 1; streak <= 8; streak += 1) {
      const points = trueFalsePoints({ correct: true, streak, remainingMs: 1234, timeMs: TRUEFALSE_TIME_MS, calm: false });
      expect(Number.isInteger(points)).toBe(true);
      expect(points).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('true or false game', () => {
  it('needs at least four cards with different terms and definitions', () => {
    render(<TrueFalse cards={makeCards(3)} best={null} revealMs={20} stampMs={20} />);
    expect(screen.getByText(/needs at least four cards/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start round' })).toBeNull();
    cleanup();
    const shared = makeCards(6).map((c, i) => ({ ...c, definition: `Only ${Math.min(i, 2)} of three` }));
    render(<TrueFalse cards={shared} best={null} revealMs={20} stampMs={20} />);
    expect(screen.getByText(/needs at least four cards/)).toBeTruthy();
    cleanup();
    render(<TrueFalse cards={[]} best={null} revealMs={20} stampMs={20} />);
    expect(screen.getByText(/needs at least four cards/)).toBeTruthy();
  });

  it('a right judgement scores, records no miss, and moves on', async () => {
    const onAnswered = vi.fn();
    render(<TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(3)} timeMs={60_000} revealMs={20} stampMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    expect(screen.getByText(/Claim 1 \/ 5/)).toBeTruthy();
    expect(screen.queryByText(/VALID/)).toBeNull();
    judgeCorrectly();
    expect(await screen.findByText(/Right — that pairing is (true|false)\. \+\d+ points\./)).toBeTruthy();
    expect(document.querySelector('.tf-stamp')).toBeTruthy();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(Number(document.querySelector('.game-score')?.textContent)).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByText(/Claim 2 \/ 5/)).toBeTruthy());
  });

  it('a wrong judgement records the term card once and shows the right pairing', async () => {
    const onAnswered = vi.fn();
    render(<TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(3)} timeMs={60_000} revealMs={20} stampMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const { card: asked, isTrue } = shownClaim();
    judgeWrongly();
    expect(await screen.findByText(/Not quite — that pairing is (true|false)\./)).toBeTruthy();
    expect(document.querySelector('.tf-stamp')?.textContent).toBe(isTrue ? 'VALID' : 'INVALID');
    const actual = await screen.findByText(/Actually:/);
    expect(actual.textContent).toContain(asked.term);
    expect(actual.textContent).toContain(asked.definition);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(asked.id, 'missed');
    // Double-presses after the judgement record nothing more.
    fireEvent.keyDown(document.querySelector('.tf-claim')!, { key: 't' });
    fireEvent.click(judgeButton(isTrue));
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('keys T and F and the arrow keys judge true and false', async () => {
    const onAnswered = vi.fn();
    render(<TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(4)} timeMs={60_000} revealMs={20} stampMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const first = shownClaim();
    fireEvent.keyDown(judgeButton(!first.isTrue), { key: 'ArrowRight' });
    expect(await screen.findByText(first.isTrue ? /Right —/ : /Not quite —/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Claim 2 \/ 5/)).toBeTruthy());
    const second = shownClaim();
    fireEvent.keyDown(document.querySelector('.tf-claim')!, { key: second.isTrue ? 'T' : 'f' });
    expect(await screen.findByText(/Right —/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Claim 3 \/ 5/)).toBeTruthy());
    const third = shownClaim();
    fireEvent.keyDown(document.querySelector('.tf-claim')!, { key: 'ArrowLeft' });
    expect(await screen.findByText(third.isTrue ? /Not quite —/ : /Right —/)).toBeTruthy();
  });

  it('does not grade the next claim from a held answer key after automatic advance', async () => {
    const onAnswered = vi.fn();
    render(<TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(4)} timeMs={60_000} revealMs={20} stampMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const claim = () => document.querySelector('.tf-claim')!;
    const first = shownClaim();
    const answer = first.isTrue ? 't' : 'f';
    fireEvent.keyDown(claim(), { key: answer });
    expect(screen.getByText(/Right —/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Claim 2 \/ 5/)).toBeTruthy());
    fireEvent.keyDown(claim(), { key: answer, repeat: true });
    expect(screen.queryByText(/Right —|Not quite —/)).toBeNull();
    expect(onAnswered).not.toHaveBeenCalled();
    const second = shownClaim();
    fireEvent.keyDown(claim(), { key: second.isTrue ? 't' : 'f' });
    expect(screen.getByText(/Right —/)).toBeTruthy();
  });

  it('does not grade the current claim when a browser or OS shortcut is pressed', async () => {
    const onAnswered = vi.fn();
    render(<TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(4)} timeMs={60_000} revealMs={20} stampMs={20} onAnswered={onAnswered} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const claim = document.querySelector('.tf-claim')!;
    for (const shortcut of [
      { key: 't', ctrlKey: true },
      { key: 'f', metaKey: true },
      { key: 'ArrowLeft', altKey: true },
      { key: 'ArrowRight', metaKey: true },
    ]) {
      const native = fireEvent.keyDown(claim, shortcut);
      expect(screen.queryByText(/Right —|Not quite —/)).toBeNull();
      expect(native).toBe(true);
      expect(onAnswered).not.toHaveBeenCalled();
      expect(screen.getByText(/Claim 1 \/ 5/)).toBeTruthy();
    }
    const first = shownClaim();
    fireEvent.keyDown(claim, { key: first.isTrue ? 'T' : 'F' });
    expect(await screen.findByText(/Right —/)).toBeTruthy();
  });

  it('swiping the claim right judges true, left judges false, a short drag does neither', async () => {
    render(<TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(6)} timeMs={60_000} revealMs={20} stampMs={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const claimEl = () => document.querySelector('.tf-claim')!;
    const swipe = (from: number, to: number) => {
      fireEvent.pointerDown(claimEl(), { pointerId: 7, clientX: from });
      fireEvent.pointerMove(claimEl(), { pointerId: 7, clientX: to });
      fireEvent.pointerUp(claimEl(), { pointerId: 7, clientX: to });
    };
    swipe(100, 130);
    expect(screen.getByText(/Claim 1 \/ 5/)).toBeTruthy();
    expect(screen.queryByText(/Right —|Not quite —/)).toBeNull();
    const first = shownClaim();
    swipe(100, 260);
    expect(await screen.findByText(first.isTrue ? /Right —/ : /Not quite —/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/Claim 2 \/ 5/)).toBeTruthy());
    const second = shownClaim();
    swipe(260, 100);
    expect(await screen.findByText(second.isTrue ? /Not quite —/ : /Right —/)).toBeTruthy();
  });

  it('running out of time is a miss for the term card', async () => {
    const frames = fakeFrames();
    const onAnswered = vi.fn();
    render(
      <TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(5)} now={frames.now} timeMs={1000} revealMs={20} stampMs={20} onAnswered={onAnswered} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const { card: asked } = shownClaim();
    frames.set(999);
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    frames.set(1001);
    frames.pump();
    expect(await screen.findByText(/Time's up — that pairing is/)).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(asked.id, 'missed');
  });

  it('counts a correct click after the deadline as a miss even before the next paint', () => {
    const frames = fakeFrames();
    const onAnswered = vi.fn();
    render(
      <TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(5)} now={frames.now} timeMs={1000} onAnswered={onAnswered} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const shown = shownClaim();
    frames.set(1001);
    fireEvent.click(screen.getByRole('button', { name: shown.isTrue ? 'True' : 'False' }));
    expect(screen.getByText(/Time's up — that pairing is/)).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledWith(shown.card.id, 'missed');
  });

  it('pauses the claim clock while the tab is hidden', async () => {
    const frames = fakeFrames();
    const onAnswered = vi.fn();
    render(
      <TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(5)} now={frames.now} timeMs={1000} revealMs={20} stampMs={20} onAnswered={onAnswered} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    frames.set(400);
    frames.pump();
    setVisibility('hidden');
    expect(screen.getByText(/Paused while the tab is hidden/)).toBeTruthy();
    frames.set(99_999);
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    setVisibility('visible');
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    expect(screen.queryByText(/Time's up/)).toBeNull();
    frames.set(99_999 + 601);
    frames.pump();
    expect(await screen.findByText(/Time's up —/)).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('toggling calm mode mid-claim banks elapsed time instead of timing out', async () => {
    const frames = fakeFrames();
    const onAnswered = vi.fn();
    render(
      <TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(5)} now={frames.now} timeMs={1000} revealMs={20} stampMs={20} onAnswered={onAnswered} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    frames.set(400);
    frames.pump();
    fireEvent.click(screen.getByRole('button', { name: 'Timer: on' }));
    frames.set(99_999);
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Timer: off' }));
    frames.pump();
    expect(onAnswered).not.toHaveBeenCalled();
    frames.set(99_999 + 601);
    frames.pump();
    expect(await screen.findByText(/Time's up —/)).toBeTruthy();
    expect(onAnswered).toHaveBeenCalledTimes(1);
  });

  it('calm mode has no timer or stamp animation pressure and waits for Next', async () => {
    const onAnswered = vi.fn();
    render(
      <TrueFalse cards={CARDS} best={null} random={mulberry32(8)} reducedMotion revealMs={20} stampMs={20} onAnswered={onAnswered} />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByText(/No timer/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    judgeCorrectly();
    expect(await screen.findByRole('button', { name: 'Next' })).toBeTruthy();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(screen.getByText(/Claim 1 \/ 5/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText(/Claim 2 \/ 5/)).toBeTruthy();
    // Switching calm mode off in the bar brings the timer back.
    fireEvent.click(screen.getByRole('button', { name: 'Timer: off' }));
    expect(screen.getByRole('progressbar')).toBeTruthy();
  });

  it('finishing reports the round once, shows misses with right pairings, and plays again', async () => {
    const cards = makeCards(4);
    const onAnswered = vi.fn();
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    render(
      <TrueFalse
        cards={cards}
        best={null}
        random={mulberry32(12)}
        reducedMotion
        revealMs={20}
        stampMs={20}
        onAnswered={onAnswered}
        onFinish={onFinish}
        onRoundDone={onRoundDone}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const firstAsked = shownClaim(cards).card;
    judgeWrongly(cards);
    fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    for (let i = 0; i < 3; i += 1) {
      judgeCorrectly(cards);
      fireEvent.click(await screen.findByRole('button', { name: 'Next' }));
    }
    expect(await screen.findByRole('button', { name: 'Play again' })).toBeTruthy();
    expect(screen.getByText(/3 of 4 right \(75%\) · best streak 3/)).toBeTruthy();
    expect(screen.getByText(/Worth another look/)).toBeTruthy();
    expect(document.querySelector('.tf-missed-list')?.textContent).toContain(firstAsked.term);
    expect(document.querySelector('.tf-missed-list')?.textContent).toContain(firstAsked.definition);
    expect(onAnswered).toHaveBeenCalledTimes(1);
    expect(onAnswered).toHaveBeenCalledWith(firstAsked.id, 'missed');
    expect(onRoundDone).toHaveBeenCalledTimes(1);
    expect(onRoundDone).toHaveBeenCalledWith({ correct: 3, total: 4, missed: [firstAsked.id] });
    expect(onFinish).toHaveBeenCalledTimes(1);
    const score = onFinish.mock.calls[0]![0] as number;
    expect(Number.isInteger(score)).toBe(true);
    expect(score).toBe(330);
    fireEvent.click(screen.getByRole('button', { name: 'Play again' }));
    expect(await screen.findByText(/Claim 1 \/ 4/)).toBeTruthy();
  }, 15_000);

  it('clamps very long definitions with a way to read them all', async () => {
    const long = `${'A detailed definition that continues with more and more detail. '.repeat(10).trim()} Finally the end.`;
    const cards = WORDS.slice(0, 4).map((term, i) => card(i + 1, term, `${long} (variant ${i + 1})`));
    render(<TrueFalse cards={cards} best={null} random={mulberry32(9)} reducedMotion revealMs={20} stampMs={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    const shown = document.querySelector('.tf-definition')?.textContent ?? '';
    expect(shown.length).toBeGreaterThan(220);
    expect(shown).toContain('Finally the end.');
    const more = screen.getAllByRole('button', { name: 'Show more' });
    expect(more.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(more[0]!);
    expect(screen.getByRole('button', { name: 'Show less' })).toBeTruthy();
    expect(more[0]!.getAttribute('aria-expanded')).toBe('true');
  });

  it('shows math and code card text without crashing', async () => {
    const cards = [
      card(1, 'café', 'The value is $x^2 + 1$'),
      card(2, 'naïve', 'Run `npm test` first'),
      card(3, 'π', 'About 3.14159'),
      card(4, 'osmium', 'A dense metal element')
    ];
    render(<TrueFalse cards={cards} best={null} random={mulberry32(2)} reducedMotion revealMs={20} stampMs={20} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    expect(document.querySelector('.tf-term')?.textContent).toBeTruthy();
    expect(document.querySelector('.tf-definition')?.textContent).toBeTruthy();
    judgeCorrectly(cards);
    expect(await screen.findByText(/Right —|Not quite —/)).toBeTruthy();
  });

  it('exit returns to the intro without finishing the round', async () => {
    const onFinish = vi.fn();
    const onRoundDone = vi.fn();
    render(<TrueFalse reducedMotion={false} cards={CARDS} best={null} random={mulberry32(4)} timeMs={60_000} revealMs={20} stampMs={20} onFinish={onFinish} onRoundDone={onRoundDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start round' }));
    fireEvent.click(screen.getByRole('button', { name: 'Exit' }));
    expect(await screen.findByRole('button', { name: 'Start round' })).toBeTruthy();
    expect(onFinish).not.toHaveBeenCalled();
    expect(onRoundDone).not.toHaveBeenCalled();
  });
});

/* ── Wave-3 regression tests (written against the fixed behaviour) ────── */

describe('true-or-false case-variant definitions (F4 regression)', () => {
  /** Case-, whitespace- and punctuation-insensitive definition comparison. */
  const foldDefinition = (text: string): string =>
    text
      .normalize('NFC')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .replace(/\s+/gu, ' ');

  it('never shows a card its own definition on a false claim, whatever the case, spacing or punctuation (seeds 0–200)', () => {
    const cards = [
      card(1, 'France', 'Capital is Paris'),
      card(2, 'Italy', 'capital is paris'),
      card(3, 'Spain', 'Capital  is   Madrid'),
      card(4, 'Germany', 'Capital is Berlin.'),
      card(5, 'Portugal', 'Capital is Lisbon'),
      card(6, 'Austria', 'capital is paris!')
    ];
    for (let seed = 0; seed <= 200; seed += 1) {
      const claims = buildClaims(cards, mulberry32(seed));
      expect(claims.length, `seed ${seed}`).toBeGreaterThanOrEqual(4);
      for (const claim of claims) {
        if (foldDefinition(claim.shownDefinition) === foldDefinition(claim.correctDefinition)) {
          expect(claim.isTrue, `seed ${seed}: ${claim.term} shown its own definition variant`).toBe(true);
        }
      }
    }
  });
});

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ASSEMBLE_MIN_CARDS,
  ASSEMBLE_ROUND,
  ASSEMBLE_ROUND_MS,
  assembleEligible,
  assemblePoints,
  buildAssembleRound,
  isCorrectAssembly,
  usableAssembleCards,
  wrongPiecePositions,
  type AssembleRoundCard,
  type AssembleTile,
  type AssembleToken
} from '../assemble';
import { fromField, moveFocus, useCalmMode, type GameProps } from '../gameShared';
import Md from './Md';
import { gameHidden, useTickWhenVisible } from './useVisibleInterval';
import { GameStart, RulesButton } from './GameRules';
import '../styles/assemble.css';

type Props = GameProps & {
  /** How long correct/missed feedback stays before the next card. */
  feedbackMs?: number;
  /** Start in calm mode (no clock, no shake). Defaults to the system setting. */
  reducedMotion?: boolean;
  /** Round clock outside calm mode. */
  roundMs?: number;
};

type Resolved = 'correct' | 'missed' | null;
type Final = { score: number; correct: number; total: number; missedIds: string[]; record: boolean };

const SPOKEN_OPS: Record<string, string> = {
  '->': 'arrow', '=>': 'implies', '<=>': 'equivalence', '<->': 'equilibrium arrow',
  '+': 'plus', '-': 'minus', '=': 'equals', '^': 'caret', '_': 'underscore',
  '(': 'left parenthesis', ')': 'right parenthesis', '[': 'left bracket', ']': 'right bracket',
  '{': 'left brace', '}': 'right brace', '*': 'times', '/': 'divided by',
  '<': 'less than', '>': 'greater than', ';': 'semicolon', ':': 'colon', '.': 'dot',
  ',': 'comma', '%': 'percent', '|': 'bar', "'": 'prime', '·': 'dot', '×': 'times', '÷': 'divided by'
};

/** A piece spoken plainly for its accessible name ("6 subscript", "plus"). */
function spokenPiece(token: AssembleToken): string {
  if (token.sub) return `${token.text} subscript`;
  if (token.sup) return `${token.text} superscript`;
  return SPOKEN_OPS[token.text] ?? token.text;
}

/** A piece as drawn: chemical counts sit as subscripts, exponents raised. */
function TileFace({ token }: { token: AssembleToken }) {
  if (token.sub) return <sub>{token.text}</sub>;
  if (token.sup) return <sup>{token.text}</sup>;
  return <>{token.text}</>;
}

/** The term as written, for the reveal cue after a miss (paired $…$
 *  maths wrappers and markup wrappers removed; a lone $ stays, as it
 *  stayed on the tiles). */
const revealText = (term: string): string =>
  term
    .trim()
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\$([^$\n]+)\$/g, '$1')
    .replace(/`/g, '')
    .replace(/^\*\*(.+)\*\*$/s, '$1')
    .replace(/^__(.+)__$/s, '$1')
    .trim();

const isDocumentHidden = gameHidden;

/**
 * Assemble: read the definition, then snap the term's pieces into the
 * answer rail in order — tap or drag bench pieces in, tap a placed piece
 * to send it back. Pairs are on the client by design (SEC-1: game mode,
 * like Match): the definition is shown, the term exists only as its
 * shuffled pieces, and the rail is never labelled with the answer.
 */
export default function Assemble({
  cards,
  best,
  onAnswered,
  onFinish,
  onRoundDone,
  onExit,
  random = Math.random,
  now = Date.now,
  feedbackMs = 1100,
  reducedMotion,
  roundMs = ASSEMBLE_ROUND_MS
}: Props) {
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [deck, setDeck] = useState<AssembleRoundCard[]>([]);
  const [index, setIndex] = useState(0);
  const [placed, setPlaced] = useState<string[]>([]);
  const [attempts, setAttempts] = useState(0);
  const [locked, setLocked] = useState(false);
  const [resolved, setResolved] = useState<Resolved>(null);
  const [wrongPos, setWrongPos] = useState<number[]>([]);
  const [cue, setCue] = useState('');
  const [score, setScore] = useState(0);
  const [final, setFinal] = useState<Final | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [remainingMs, setRemainingMs] = useState(roundMs);
  const [hidden, setHidden] = useState(isDocumentHidden);
  const [drag, setDrag] = useState<{ uid: string; x: number; y: number } | null>(null);
  const [calm, toggleCalm] = useCalmMode(reducedMotion);

  const tally = useRef({ score: 0, correct: 0, correctIds: [] as string[], missedIds: [] as string[] });
  const finishedRef = useRef(false);
  const missedRecordedRef = useRef(false);
  const feedbackButtonRef = useRef<HTMLButtonElement>(null);
  const benchRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<{ uid?: string; index?: number } | null>(null);
  const dragRef = useRef<{ uid: string; startX: number; startY: number; moved: boolean; from: 'bench' | 'rail' } | null>(null);
  const suppressClick = useRef(false);
  const suppressClickTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const nowRef = useRef(now);
  nowRef.current = now;
  const clockNow = (): number => nowRef.current();
  /** Round-clock time banked before the current running segment. */
  const clockAccum = useRef(0);
  const segmentStart = useRef<number | null>(null);
  const cardClockStart = useRef(0);
  const indexRef = useRef(index);
  indexRef.current = index;
  const bestRef = useRef(best);
  bestRef.current = best;

  const totalElapsed = (): number =>
    clockAccum.current + (segmentStart.current !== null ? Math.max(0, clockNow() - segmentStart.current) : 0);

  const usableCount = useMemo(() => usableAssembleCards(cards).length, [cards]);
  const current = deck[index];
  const tileByUid = useMemo(() => new Map((current?.tiles ?? []).map((tile) => [tile.uid, tile])), [current]);
  const placedTiles = placed.map((uid) => tileByUid.get(uid)).filter((t): t is AssembleTile => Boolean(t));
  const benchTiles = (current?.tiles ?? []).filter((tile) => !placed.includes(tile.uid));

  const clearClickSuppression = (): void => {
    suppressClick.current = false;
    if (suppressClickTimer.current !== undefined) clearTimeout(suppressClickTimer.current);
    suppressClickTimer.current = undefined;
  };
  useEffect(() => clearClickSuppression, []);

  /** The drag's own click comes directly after pointer-up; absent that, do not suppress the learner's next click. */
  const releaseClickSuppression = (): void => {
    if (suppressClickTimer.current !== undefined) clearTimeout(suppressClickTimer.current);
    suppressClickTimer.current = setTimeout(() => {
      suppressClick.current = false;
      suppressClickTimer.current = undefined;
    }, 0);
  };

  const consumeSuppressedClick = (): boolean => {
    if (!suppressClick.current) return false;
    clearClickSuppression();
    return true;
  };

  /* The tab going hidden pauses the clock (banked time stays banked). */
  useEffect(() => {
    const onVisibility = () => setHidden(isDocumentHidden());
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  const clockRunning = phase === 'playing' && !calm && !hidden;
  useEffect(() => {
    if (clockRunning) {
      if (segmentStart.current === null) segmentStart.current = clockNow();
    } else if (segmentStart.current !== null) {
      clockAccum.current += Math.max(0, clockNow() - segmentStart.current);
      segmentStart.current = null;
    }
    setRemainingMs(Math.max(0, roundMs - totalElapsed()));
    // totalElapsed reads refs only; re-running on clock edges is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clockRunning, roundMs]);

  const recordMissOnce = (cardId: string): void => {
    if (missedRecordedRef.current) return;
    missedRecordedRef.current = true;
    if (!tally.current.missedIds.includes(cardId)) tally.current.missedIds.push(cardId);
    onAnswered?.(cardId, 'missed');
  };

  const finishRound = (timedOut: boolean): void => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const t = tally.current;
    if (timedOut) {
      const shown = deck[indexRef.current];
      if (shown && !t.correctIds.includes(shown.card.id)) recordMissOnce(shown.card.id);
    }
    // Only cards actually attempted count: the ones answered right plus
    // the ones attempted and missed (the shown card included on timeout).
    // Cards the clock never reached are neither correct nor missed,
    // instead of inflating the miss list with unseen cards.
    const missedIds = [...t.missedIds];
    const attempted = t.correctIds.length + missedIds.length;
    setFinal({ score: t.score, correct: t.correct, total: attempted, missedIds, record: t.score > (bestRef.current ?? -1) });
    setLocked(false);
    setResolved(null);
    setPhase('done');
    onFinish?.(Math.max(0, Math.round(t.score)));
    onRoundDone?.({ correct: t.correct, total: attempted, missed: [...missedIds] });
  };
  const finishRoundRef = useRef(finishRound);
  finishRoundRef.current = finishRound;

  /* Round-clock ticks (visible tab only); expiry finishes the round. */
  useTickWhenVisible(phase === 'playing' && !calm && !hidden, 200, () => {
    const remaining = roundMs - totalElapsed();
    setRemainingMs(Math.max(0, remaining));
    if (remaining <= 0) finishRoundRef.current(true);
  });

  const advance = (): void => {
    if (index + 1 >= deck.length) {
      finishRound(false);
      return;
    }
    missedRecordedRef.current = false;
    cardClockStart.current = totalElapsed();
    pendingFocus.current = null;
    setIndex(index + 1);
    setPlaced([]);
    setAttempts(0);
    setWrongPos([]);
    setResolved(null);
    setLocked(false);
    setCue('');
    setExpanded(false);
    setDrag(null);
  };

  const continueFeedback = (): void => {
    if (phase !== 'playing' || !locked || finishedRef.current) return;
    if (resolved) {
      advance();
      return;
    }
    pendingFocus.current = { index: 0 };
    setPlaced([]);
    setWrongPos([]);
    setLocked(false);
    setCue('');
  };
  const continueFeedbackRef = useRef(continueFeedback);
  continueFeedbackRef.current = continueFeedback;

  useEffect(() => {
    if (phase !== 'playing' || !locked || calm) return;
    const timer = setTimeout(
      () => continueFeedbackRef.current(),
      resolved ? feedbackMs : Math.max(1, Math.round(feedbackMs * 0.6))
    );
    return () => clearTimeout(timer);
  }, [phase, locked, resolved, calm, feedbackMs, index]);

  useEffect(() => {
    if (phase === 'playing' && locked && calm) feedbackButtonRef.current?.focus();
  }, [phase, locked, calm]);

  const start = (): void => {
    if (!assembleEligible(cards)) return;
    const dealt = buildAssembleRound(cards, random, ASSEMBLE_ROUND);
    if (dealt.length < ASSEMBLE_MIN_CARDS) return;
    tally.current = { score: 0, correct: 0, correctIds: [], missedIds: [] };
    finishedRef.current = false;
    missedRecordedRef.current = false;
    clockAccum.current = 0;
    segmentStart.current = calm ? null : clockNow();
    cardClockStart.current = 0;
    pendingFocus.current = null;
    dragRef.current = null;
    clearClickSuppression();
    setDeck(dealt);
    setIndex(0);
    setPlaced([]);
    setAttempts(0);
    setWrongPos([]);
    setResolved(null);
    setLocked(false);
    setCue('');
    setScore(0);
    setFinal(null);
    setExpanded(false);
    setDrag(null);
    setRemainingMs(roundMs);
    setPhase('playing');
  };

  const exit = (): void => {
    clearClickSuppression();
    dragRef.current = null;
    setDrag(null);
    setFinal(null);
    setPlaced([]);
    setResolved(null);
    setLocked(false);
    setCue('');
    setPhase('ready');
    onExit?.();
  };

  const placeTile = (uid: string): void => {
    if (phase !== 'playing' || locked || !current) return;
    if (placed.includes(uid) || placed.length >= current.answer.length) return;
    const benchIndex = benchTiles.findIndex((tile) => tile.uid === uid);
    if (benchIndex < 0) return;
    pendingFocus.current = { index: benchIndex };
    setPlaced([...placed, uid]);
  };

  const removePlacedTile = (uid: string): void => {
    if (phase !== 'playing' || locked) return;
    if (!placed.includes(uid)) return;
    pendingFocus.current = { uid };
    setPlaced(placed.filter((placedUid) => placedUid !== uid));
  };

  const removeLastPlaced = (): void => {
    if (phase !== 'playing' || locked || placed.length === 0) return;
    pendingFocus.current = { uid: placed[placed.length - 1] };
    setPlaced(placed.slice(0, -1));
  };

  const revealMissed = (): void => {
    if (!current) return;
    recordMissOnce(current.card.id);
    setAttempts(2);
    setResolved('missed');
    setWrongPos([]);
    setPlaced(
      current.tiles
        .filter((tile) => tile.answerIndex !== null)
        .sort((a, b) => (a.answerIndex ?? 0) - (b.answerIndex ?? 0))
        .map((tile) => tile.uid)
    );
    setLocked(true);
    setCue(`The answer was: ${revealText(current.card.term)}`);
  };

  const check = (): void => {
    if (phase !== 'playing' || locked || !current) return;
    if (placed.length !== current.answer.length) return;
    const texts = placedTiles.map((tile) => tile.text);
    if (isCorrectAssembly(texts, current.answer)) {
      const points = assemblePoints(attempts === 0, totalElapsed() - cardClockStart.current, calm);
      tally.current.score += points;
      tally.current.correct += 1;
      tally.current.correctIds.push(current.card.id);
      setScore(tally.current.score);
      setResolved('correct');
      setLocked(true);
      setCue(`Assembled! +${points} points.`);
      return;
    }
    if (attempts === 0) {
      setAttempts(1);
      setWrongPos(wrongPiecePositions(texts, current.answer));
      setLocked(true);
      setCue(
        calm
          ? 'Not quite — the highlighted pieces are out of place. Have another try.'
          : 'Not quite — the shaking pieces are out of place. Have another try.'
      );
      return;
    }
    revealMissed();
  };

  const showAnswer = (): void => {
    if (phase !== 'playing' || locked || !current) return;
    revealMissed();
  };

  /* Focus lands on the first bench piece of each new card. */
  useEffect(() => {
    if (phase !== 'playing') return;
    benchRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
  }, [phase, index]);

  /* After a piece moves, focus follows it: the next bench piece when one
   * is placed, the returned piece when one comes back. */
  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending || phase !== 'playing') return;
    if (locked) return;
    pendingFocus.current = null;
    const benchButtons = Array.from(benchRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []);
    const railButtons = Array.from(railRef.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []);
    let target: HTMLButtonElement | undefined;
    // A uid can now be in either area: returned pieces are on the bench, while
    // a drag-reordered piece stays on the rail and must keep focus there.
    if (pending.uid) target = benchButtons.find((button) => button.dataset.uid === pending.uid) ?? railButtons.find((button) => button.dataset.uid === pending.uid);
    if (!target && benchButtons.length > 0) {
      const at = Math.min(pending.index ?? 0, benchButtons.length - 1);
      target = benchButtons[Math.max(0, at)];
    }
    if (!target) target = railButtons[0];
    target?.focus();
  }, [placed, index, locked, phase]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (fromField(event) || phase !== 'playing') return;
    if (event.key === 'Backspace') {
      if (locked || placed.length === 0) return;
      event.preventDefault();
      removeLastPlaced();
      return;
    }
    const targetEl = event.target as HTMLElement;
    const inBench = Boolean(benchRef.current?.contains(targetEl));
    const inRail = Boolean(railRef.current?.contains(targetEl));
    // Enter on a full rail (from a bench or rail piece) checks the assembly.
    if (event.key === 'Enter' && current && placed.length === current.answer.length && !locked && (inBench || inRail)) {
      event.preventDefault();
      check();
      return;
    }
    if (inBench) moveFocus(event, benchRef.current);
    else if (inRail) moveFocus(event, railRef.current);
  };

  /* Dragging a bench piece to the rail, or a placed piece to another slot or
   * back to the bench (pointer events, so touch works). A press that barely
   * moves is a tap and goes through the click. */
  const onTilePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, uid: string, from: 'bench' | 'rail' = 'bench'): void => {
    clearClickSuppression();
    if (phase !== 'playing' || locked || !current) return;
    if (from === 'bench' && (placed.includes(uid) || placed.length >= current.answer.length)) return;
    if (from === 'rail' && !placed.includes(uid)) return;
    dragRef.current = { uid, startX: event.clientX, startY: event.clientY, moved: false, from };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // No capture (some test DOMs): the move/up handlers still track.
    }
  };

  const onTilePointerMove = (event: ReactPointerEvent<HTMLButtonElement>, uid: string): void => {
    const dragState = dragRef.current;
    if (!dragState || dragState.uid !== uid) return;
    if (Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY) > 7) {
      dragState.moved = true;
      suppressClick.current = true;
      setDrag({ uid, x: event.clientX, y: event.clientY });
    }
  };

  const overElement = (element: HTMLElement | null, event: { clientX: number; clientY: number }): boolean => {
    const rect = element?.getBoundingClientRect();
    return Boolean(rect && event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom);
  };

  /** The placed slot under the pointer, for dropping a dragged piece there. */
  const placedSlotAt = (event: { clientX: number; clientY: number }): number | null => {
    const hit = document.elementFromPoint?.(event.clientX, event.clientY)?.closest?.('[data-slot]');
    const slot = hit ? Number(hit.getAttribute('data-slot')) : NaN;
    return Number.isInteger(slot) ? slot : null;
  };

  const reorderPlaced = (uid: string, to: number): void => {
    const from = placed.indexOf(uid);
    if (from < 0 || from === to) return;
    const next = [...placed];
    next.splice(from, 1);
    next.splice(to, 0, uid);
    pendingFocus.current = { uid };
    setPlaced(next);
  };

  const onTilePointerUp = (event: ReactPointerEvent<HTMLButtonElement>, uid: string): void => {
    const dragState = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!dragState || dragState.uid !== uid) return;
    const moved = dragState.moved || Math.hypot(event.clientX - dragState.startX, event.clientY - dragState.startY) > 7;
    if (!moved) {
      // If a successful touch drag removed its original button, Chromium
      // can omit the next tap's click even though both pointer events fire.
      if (event.pointerType === 'touch' && overElement(event.currentTarget, event)) {
        suppressClick.current = true;
        releaseClickSuppression();
        if (dragState.from === 'rail') removePlacedTile(uid);
        else placeTile(uid);
      }
      return;
    }
    suppressClick.current = true;
    releaseClickSuppression();
    if (dragState.from === 'rail') {
      if (overElement(benchRef.current, event)) {
        removePlacedTile(uid);
        return;
      }
      const slot = placedSlotAt(event);
      if (slot !== null) reorderPlaced(uid, slot);
      else if (overElement(railRef.current, event)) reorderPlaced(uid, placed.length - 1);
      return;
    }
    if (overElement(railRef.current, event)) placeTile(uid);
  };

  const onTilePointerCancel = (): void => {
    dragRef.current = null;
    clearClickSuppression();
    setDrag(null);
  };

  const onBenchTileClick = (uid: string): void => {
    if (consumeSuppressedClick()) return;
    placeTile(uid);
  };

  if (usableCount < ASSEMBLE_MIN_CARDS) {
    return (
      <section className="card sheet" aria-label="Assemble">
        <p className="meta">
          Assemble needs at least three cards with different terms and definitions. This set has {usableCount} usable{' '}
          {usableCount === 1 ? 'card' : 'cards'} — add a few more, or pick a different set.
        </p>
      </section>
    );
  }

  const calmToggle = (
    <button type="button" className="btn btn-outline" aria-pressed={calm} onClick={toggleCalm}>
      Calm mode{calm ? ': on' : ': off'}
    </button>
  );

  if (phase === 'ready') {
    return (
      <GameStart game="assemble" onStart={start} onExit={onExit} startLabel="Start round" best={best === null ? null : String(best)}>
        {calmToggle}
      </GameStart>
    );
  }

  if (phase === 'done' && final) {
    const missedCards = final.missedIds.map((id) => cards.find((card) => card.id === id)).filter((card) => Boolean(card));
    const accuracy = final.total > 0 ? Math.round((final.correct / final.total) * 100) : 0;
    return (
      <section className={`game-intro assemble-intro card sheet${calm ? ' is-calm' : ''}`} aria-label="Assemble">
        <p className="display-num" role="status">
          {final.score}
        </p>
        <h3 className="card-title">{final.record ? 'New best score.' : `Best: ${best ?? final.score}`}</h3>
        <p className="meta">
          {final.correct} of {final.total} assembled · {accuracy}% accuracy
          {final.total - final.correct > 0 && ' — the rest are in Review tomorrow.'}
        </p>
        {missedCards.length > 0 ? (
          <>
            <h4 className="assemble-missed-title">Cards to revisit</h4>
            <ul className="assemble-missed">
              {missedCards.map((card) => (
                <li key={card!.id}>
                  <strong>
                    <Md>{card!.term}</Md>
                  </strong>{' '}
                  → <Md>{card!.definition}</Md>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="meta">Every card assembled. A perfect round.</p>
        )}
        <div className="card-foot">
          <button type="button" className="btn btn-primary" onClick={start} autoFocus>
            Play again
          </button>
          {calmToggle}
          {onExit && (
            <button type="button" className="btn btn-outline" onClick={onExit}>
              Done
            </button>
          )}
        </div>
      </section>
    );
  }

  if (!current) {
    return (
      <section className="game-shell" aria-label="Assemble">
        <p className="meta">No card is on the bench just now.</p>
      </section>
    );
  }

  const railFull = placed.length === current.answer.length;
  const definitionLong = current.card.definition.length > 180;
  const timerFraction = roundMs > 0 ? Math.min(1, Math.max(0, remainingMs / roundMs)) : 0;
  const secondsLeft = Math.max(0, Math.ceil(remainingMs / 1000));
  const dragTile = drag ? tileByUid.get(drag.uid) : undefined;

  return (
    <section className={`game assemble${calm ? ' is-calm' : ''}`} aria-label="Assemble" onKeyDown={onKeyDown}>
      <div className="game-bar">
        <span className="display-num game-score" aria-label={`Score ${score}`}>
          {score}
        </span>
        <span className="meta">
          Card {index + 1} / {deck.length}
        </span>
        <span className="game-bar-actions">
          <RulesButton game="assemble" />
          <button type="button" className="btn btn-outline btn-sm" aria-pressed={calm} onClick={toggleCalm}>
            Calm mode{calm ? ': on' : ': off'}
          </button>
          <button type="button" className="btn btn-outline btn-sm" onClick={exit}>
            Exit
          </button>
        </span>
      </div>

      {!calm && (
        <>
          <div
            className="game-timer assemble-timer"
            role="progressbar"
            aria-label="Time left in this round"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(timerFraction * 100)}
          >
            <span className="game-timer-fill" style={{ width: `${timerFraction * 100}%` }} />
          </div>
          <p className="meta game-seconds" aria-hidden="true">
            {secondsLeft}s left · arrows move between pieces, <kbd>Enter</kbd> places, <kbd>Backspace</kbd> takes the last
            piece back
          </p>
        </>
      )}
      {calm && (
        <p className="meta game-seconds" aria-hidden="true">
          Calm mode: no clock. Arrows move between pieces, <kbd>Enter</kbd> places, <kbd>Backspace</kbd> takes the last
          piece back
        </p>
      )}

      <div className="assemble-prompt">
        <span className="assemble-prompt-label">Definition</span>
        <div className={`assemble-definition${definitionLong && !expanded ? ' is-clamped' : ''}`}>
          <Md>{current.card.definition}</Md>
        </div>
        {definitionLong && (
          <button type="button" className="btn btn-link btn-sm" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
            {expanded ? 'Show less' : 'Show full definition'}
          </button>
        )}
      </div>

      {cue && (
        <p className={`game-feedback${resolved === 'correct' ? ' is-correct' : resolved === 'missed' || attempts > 0 ? ' is-wrong' : ''}`} role="status">
          {cue}
        </p>
      )}

      <div
        ref={railRef}
        className={`assemble-rail${resolved === 'correct' ? ' is-correct' : ''}${resolved === 'missed' ? ' is-revealed' : ''}`}
        role="group"
        aria-label={`Answer rail, ${placed.length} of ${current.answer.length} pieces placed`}
      >
        {placedTiles.map((tile, slot) => (
          <button
            key={tile.uid}
            type="button"
            className={`assemble-rail-tile${wrongPos.includes(slot) ? ' is-wrong' : ''}`}
            data-uid={tile.uid}
            data-slot={slot}
            disabled={locked}
            aria-label={`Placed piece ${slot + 1}: ${spokenPiece(tile)}. Activate to return it to the bench, or drag to reorder.`}
            onClick={() => {
              if (consumeSuppressedClick()) return;
              removePlacedTile(tile.uid);
            }}
            onPointerDown={(event) => onTilePointerDown(event, tile.uid, 'rail')}
            onPointerMove={(event) => onTilePointerMove(event, tile.uid)}
            onPointerUp={(event) => onTilePointerUp(event, tile.uid)}
            onPointerCancel={onTilePointerCancel}
          >
            <span aria-hidden="true">
              <TileFace token={tile} />
            </span>
          </button>
        ))}
        {Array.from({ length: Math.max(0, current.answer.length - placed.length) }, (_, slot) => (
          <span key={`empty-${slot}`} className="assemble-slot" aria-hidden="true" />
        ))}
        {resolved === 'correct' && (
          <span className="assemble-rail-badge" aria-hidden="true">
            Assembled ✓
          </span>
        )}
      </div>

      <div ref={benchRef} className="assemble-bench" role="group" aria-label="Pieces">
        {benchTiles.map((tile) => (
          <button
            key={tile.uid}
            type="button"
            className="assemble-tile"
            data-uid={tile.uid}
            disabled={locked}
            aria-label={`Piece: ${spokenPiece(tile)}`}
            onClick={() => onBenchTileClick(tile.uid)}
            onPointerDown={(event) => onTilePointerDown(event, tile.uid)}
            onPointerMove={(event) => onTilePointerMove(event, tile.uid)}
            onPointerUp={(event) => onTilePointerUp(event, tile.uid)}
            onPointerCancel={onTilePointerCancel}
          >
            <span aria-hidden="true">
              <TileFace token={tile} />
            </span>
          </button>
        ))}
      </div>

      <div className="assemble-actions card-foot">
        <button
          type="button"
          className="btn btn-primary"
          disabled={locked || !railFull}
          aria-disabled={!railFull || undefined}
          onClick={check}
        >
          Check assembly
        </button>
        <button type="button" className="btn btn-outline" disabled={locked} onClick={showAnswer}>
          Show answer
        </button>
        {calm && locked && (
          <button type="button" ref={feedbackButtonRef} className="btn btn-primary" onClick={continueFeedback}>
            {resolved ? 'Next' : 'Try again'}
          </button>
        )}
      </div>

      {drag && dragTile && (
        <div className="assemble-drag-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden="true">
          <TileFace token={dragTile} />
        </div>
      )}
    </section>
  );
}

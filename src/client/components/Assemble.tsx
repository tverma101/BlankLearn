import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  ASSEMBLE_MIN_CARDS,
  ASSEMBLE_ROUND,
  ASSEMBLE_ROUND_MS,
  assembleEligible,
  assemblePoints,
  buildAssembleRound,
  normalizeTokenText,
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
/** How long a wrong try shows its wrong pieces before they go back to the bench. */
const WRONG_SHARE = 0.8;

const letterCount = (tokens: readonly AssembleToken[]): number => tokens.reduce((sum, token) => sum + Math.max(2, token.text.length), 0);

/** Piece size for a card: fewer, shorter pieces are drawn bigger. */
const pieceSize = (tokens: readonly AssembleToken[]): 'l' | 'm' | 's' => {
  const letters = letterCount(tokens);
  return tokens.length <= 5 && letters <= 14 ? 'l' : tokens.length <= 8 && letters <= 34 ? 'm' : 's';
};

/** The round at a glance: one segment per card, green right, red missed, amber now. */
function RoundMap({ count, results, at }: { count: number; results: readonly Resolved[]; at?: number }) {
  return (
    <span className="assemble-map" aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <i key={i} className={results[i] === 'correct' ? 'is-right' : results[i] === 'missed' ? 'is-missed' : i === at ? 'is-now' : undefined} />
      ))}
    </span>
  );
}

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
 * Assemble: read the definition, then put the term's pieces into the answer
 * slots in order — tap, type or drag them in, tap a placed piece to send it
 * back. The last piece checks the answer; after a wrong try the right pieces
 * stay put. On a computer the definition and the round stand on the left and
 * the pieces on the right; on a phone it is a game table (assemble.css). Pairs are on the client by design (SEC-1: game mode,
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
  /** The answer slots, left to right: the uid of the piece in each, or null. */
  const [slots, setSlots] = useState<Array<string | null>>([]);
  /** Pieces known to be right after a wrong try. */
  const [kept, setKept] = useState<readonly string[]>([]);
  const [hinted, setHinted] = useState(false);
  /** How each card went so far, for the round map. */
  const [results, setResults] = useState<readonly Resolved[]>([]);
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
  const placedCount = slots.filter((uid) => uid !== null).length;
  const benchTiles = (current?.tiles ?? []).filter((tile) => !slots.includes(tile.uid));
  let streak = 0;
  for (let i = results.length - 1; i >= 0 && results[i] === 'correct'; i -= 1) streak += 1;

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
      // The card the clock stopped on counts as missed in the round map too.
      setResults((before) => (before.length > indexRef.current ? before : [...before, 'missed']));
    }
    // Only cards actually attempted count: the ones answered right plus
    // the ones attempted and missed (the shown card included on timeout).
    // Cards the clock never reached are neither correct nor missed,
    // instead of inflating the miss list with unseen cards.
    const missedIds = [...t.missedIds];
    const attempted = t.correctIds.length + missedIds.length;
    setFinal({ score: t.score, correct: t.correct, total: attempted, missedIds, record: t.score > (bestRef.current ?? 0) });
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

  // Input and feedback timers can run before the next 200ms clock tick.
  // Expire on the actual round clock before changing cards or grading.
  const expireIfDue = (): boolean => {
    if (calm || totalElapsed() < roundMs) return false;
    finishRound(true);
    return true;
  };

  const advance = (): void => {
    if (index + 1 >= deck.length) {
      finishRound(false);
      return;
    }
    missedRecordedRef.current = false;
    cardClockStart.current = totalElapsed();
    deal(deck[index + 1]!);
    setIndex(index + 1);
  };

  /** Lay out a card's empty slots. */
  const deal = (entry: AssembleRoundCard): void => {
    pendingFocus.current = null;
    setSlots(entry.answer.map(() => null));
    setKept([]);
    setHinted(false);
    setAttempts(0);
    setWrongPos([]);
    setResolved(null);
    setLocked(false);
    setCue('');
    setExpanded(false);
    setDrag(null);
  };

  const continueFeedback = (): void => {
    if (phase !== 'playing' || !locked || finishedRef.current || expireIfDue()) return;
    if (resolved) {
      advance();
      return;
    }
    // After a wrong try only the wrong pieces go back; the message stays until the next move.
    pendingFocus.current = { index: 0 };
    setKept(slots.filter((uid, slot): uid is string => uid !== null && !wrongPos.includes(slot)));
    setSlots(slots.map((uid, slot) => (wrongPos.includes(slot) ? null : uid)));
    setWrongPos([]);
    setLocked(false);
  };
  const continueFeedbackRef = useRef(continueFeedback);
  continueFeedbackRef.current = continueFeedback;

  useEffect(() => {
    // Without the timer, a finished card waits for Next.
    if (phase !== 'playing' || !locked || (calm && resolved)) return;
    const timer = setTimeout(
      () => continueFeedbackRef.current(),
      resolved ? feedbackMs : Math.max(1, Math.round(feedbackMs * WRONG_SHARE))
    );
    return () => clearTimeout(timer);
  }, [phase, locked, resolved, calm, feedbackMs, index]);

  useEffect(() => {
    if (phase === 'playing' && resolved && calm) feedbackButtonRef.current?.focus();
  }, [phase, resolved, calm]);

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
    dragRef.current = null;
    clearClickSuppression();
    setDeck(dealt);
    setIndex(0);
    deal(dealt[0]!);
    setResults([]);
    setScore(0);
    setFinal(null);
    setRemainingMs(roundMs);
    setPhase('playing');
  };

  const exit = (): void => {
    clearClickSuppression();
    dragRef.current = null;
    setDrag(null);
    setFinal(null);
    setSlots([]);
    setResolved(null);
    setLocked(false);
    setCue('');
    setPhase('ready');
    onExit?.();
  };

  /** Put the slots on the board; a full board is checked straight away. */
  const commit = (next: Array<string | null>, usedHint = false): void => {
    if (expireIfDue()) return;
    setCue('');
    setSlots(next);
    if (!next.includes(null)) check(next, usedHint);
  };

  /** Place a bench piece in the slot asked for, or the first free one. */
  const placeTile = (uid: string, slot?: number | null): void => {
    if (phase !== 'playing' || locked || !current || slots.includes(uid)) return;
    const benchIndex = benchTiles.findIndex((tile) => tile.uid === uid);
    const at = slot != null && slots[slot] === null ? slot : slots.indexOf(null);
    if (benchIndex < 0 || at < 0) return;
    pendingFocus.current = { index: benchIndex };
    commit(slots.map((held, i) => (i === at ? uid : held)));
  };

  const removePlacedTile = (uid: string): void => {
    if (phase !== 'playing' || locked || !slots.includes(uid)) return;
    pendingFocus.current = { uid };
    setKept((before) => before.filter((held) => held !== uid));
    commit(slots.map((held) => (held === uid ? null : held)));
  };

  const removeLastPlaced = (): void => {
    const last = slots.filter((uid) => uid !== null).at(-1);
    if (last) removePlacedTile(last);
  };

  const settle = (result: 'correct' | 'missed'): void => {
    setResolved(result);
    setResults((before) => [...before, result]);
    setWrongPos([]);
    setLocked(true);
  };

  const revealMissed = (): void => {
    if (!current) return;
    recordMissOnce(current.card.id);
    settle('missed');
    setKept([]);
    setSlots(
      current.tiles
        .filter((tile) => tile.answerIndex !== null)
        .sort((a, b) => (a.answerIndex ?? 0) - (b.answerIndex ?? 0))
        .map((tile) => tile.uid)
    );
    setCue(`The answer was: ${revealText(current.card.term)}`);
  };

  const check = (full: ReadonlyArray<string | null>, usedHint = false): void => {
    if (!current) return;
    const wrong = wrongPiecePositions(full.map((uid) => tileByUid.get(uid ?? '')?.text ?? ''), current.answer);
    if (wrong.length === 0) {
      const points = assemblePoints(attempts === 0 && !hinted && !usedHint, totalElapsed() - cardClockStart.current, calm);
      tally.current.score += points;
      tally.current.correct += 1;
      tally.current.correctIds.push(current.card.id);
      setScore(tally.current.score);
      settle('correct');
      setCue(`Assembled! +${points} points.`);
      return;
    }
    if (attempts > 0) {
      revealMissed();
      return;
    }
    setAttempts(1);
    setWrongPos(wrong);
    setLocked(true);
    setCue(wrong.length < full.length ? 'Not quite. The green pieces are right; place the rest again.' : 'Not quite. Try another order.');
  };

  const showAnswer = (): void => {
    if (phase !== 'playing' || locked || !current || expireIfDue()) return;
    revealMissed();
  };

  /** One hint a card: the first slot that is empty or wrong gets its piece. The card is then worth a second try. */
  const giveHint = (): void => {
    if (phase !== 'playing' || locked || hinted || !current) return;
    const textAt = (uid: string | null) => normalizeTokenText(tileByUid.get(uid ?? '')?.text ?? '');
    const wants = current.answer.map((token) => normalizeTokenText(token.text));
    const at = wants.findIndex((text, slot) => textAt(slots[slot] ?? null) !== text);
    const piece = current.tiles
      .filter((tile) => normalizeTokenText(tile.text) === wants[at])
      // A piece already sitting in a right slot stays there.
      .filter((tile) => !slots.some((uid, slot) => uid === tile.uid && wants[slot] === wants[at]))
      .sort((a, b) => Number(slots.includes(a.uid)) - Number(slots.includes(b.uid)))[0];
    if (at < 0 || !piece) return;
    setHinted(true);
    setKept((before) => [...before, piece.uid]);
    pendingFocus.current = { index: 0 };
    commit(slots.map((uid, slot) => (slot === at ? piece.uid : uid === piece.uid ? null : uid)), true);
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
  }, [slots, index, locked, phase]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (fromField(event) || phase !== 'playing') return;
    if (event.key === 'Backspace') {
      if (locked || placedCount === 0) return;
      event.preventDefault();
      removeLastPlaced();
      return;
    }
    const targetEl = event.target as HTMLElement;
    if (benchRef.current?.contains(targetEl)) moveFocus(event, benchRef.current);
    else if (railRef.current?.contains(targetEl)) moveFocus(event, railRef.current);
    if (locked || event.key.length !== 1 || event.key === ' ' || event.metaKey || event.ctrlKey || event.altKey) return;
    // Typing a piece's first letter (or digit, or sign) places it.
    const typed = event.key;
    const piece = benchTiles.find((tile) => tile.text.startsWith(typed)) ?? benchTiles.find((tile) => tile.text.toLowerCase().startsWith(typed.toLowerCase()));
    if (!piece) return;
    event.preventDefault();
    event.stopPropagation();
    placeTile(piece.uid);
  };

  /* Dragging a bench piece to the rail, or a placed piece to another slot or
   * back to the bench (pointer events, so touch works). A press that barely
   * moves is a tap and goes through the click. */
  const onTilePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, uid: string, from: 'bench' | 'rail' = 'bench'): void => {
    clearClickSuppression();
    if (phase !== 'playing' || locked || !current) return;
    if (slots.includes(uid) !== (from === 'rail')) return;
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

  /** The slot under the pointer, for dropping a dragged piece there. */
  const slotAt = (event: { clientX: number; clientY: number }): number | null => {
    const hit = document.elementFromPoint?.(event.clientX, event.clientY)?.closest?.('[data-slot]');
    const slot = hit ? Number(hit.getAttribute('data-slot')) : NaN;
    return Number.isInteger(slot) ? slot : null;
  };

  /** Move a placed piece to another slot, changing places with whatever is there. */
  const movePlaced = (uid: string, to: number): void => {
    const from = slots.indexOf(uid);
    if (from < 0 || from === to) return;
    pendingFocus.current = { uid };
    // Green means "right here", so a moved piece is not green any more.
    setKept((before) => before.filter((held) => held !== uid && held !== slots[to]));
    setSlots(slots.map((held, slot) => (slot === to ? uid : slot === from ? (slots[to] ?? null) : held)));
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
      const slot = slotAt(event);
      if (slot !== null) movePlaced(uid, slot);
      else if (overElement(railRef.current, event)) movePlaced(uid, slots.length - 1);
      return;
    }
    if (overElement(railRef.current, event)) placeTile(uid, slotAt(event));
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
    <button type="button" className="btn btn-outline" aria-pressed={!calm} onClick={toggleCalm}>
      Timer: {calm ? 'off' : 'on'}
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
      <section className={`assemble is-done${calm ? ' is-calm' : ''}`} aria-label="Assemble">
        <div className="assemble-ask">
          <div className="assemble-prompt">
            <span className="assemble-prompt-label">{final.record ? 'New best score' : best ? `Best score: ${best}` : 'Score'}</span>
            <p className="display-num assemble-total" role="status">
              {final.score}
            </p>
            <p className="assemble-summary">
              {final.correct} of {final.total} assembled · {accuracy}% accuracy
            </p>
          </div>
          <RoundMap count={deck.length} results={results} />
        </div>
        <div className="assemble-work">
          <div className="assemble-board">
            {missedCards.length > 0 ? (
              <>
                <h3 className="assemble-missed-title">In Review tomorrow</h3>
                <ul className="assemble-missed">
                  {missedCards.map((card) => (
                    <li key={card!.id}>
                      <strong>
                        <Md>{card!.term}</Md>
                      </strong>
                      <Md>{card!.definition}</Md>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="assemble-perfect">Every term, built right.</p>
            )}
          </div>
          <div className="assemble-actions">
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

  const definitionLength = current.card.definition.length;
  const definitionLong = definitionLength > 280;
  const timerFraction = roundMs > 0 ? Math.min(1, Math.max(0, remainingMs / roundMs)) : 0;
  const secondsLeft = Math.max(0, Math.ceil(remainingMs / 1000));
  const dragTile = drag ? tileByUid.get(drag.uid) : undefined;

  return (
    <section
      className={`assemble${calm ? ' is-calm' : ''}`}
      data-size={pieceSize(current.tiles)}
      // A phone fits the pieces to one row from these.
      style={{ '--pieces': current.tiles.length, '--letters': letterCount(current.tiles) } as CSSProperties}
      aria-label="Assemble"
      onKeyDown={onKeyDown}
    >
      <div className="assemble-ask">
        <div className="assemble-prompt" key={current.card.id}>
          <span className="assemble-prompt-label">Build the term for</span>
          <div
            className={`assemble-definition${definitionLength <= 70 ? ' is-short' : definitionLength > 160 ? ' is-long' : ''}${definitionLong && !expanded ? ' is-clamped' : ''}`}
          >
            <Md>{current.card.definition}</Md>
          </div>
          {definitionLong && (
            <button type="button" className="btn btn-link btn-sm" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
              {expanded ? 'Show less' : 'Show full definition'}
            </button>
          )}
        </div>
        <div className="assemble-standing">
          <RoundMap count={deck.length} results={results} at={index} />
          <span className="assemble-count">
            Card {index + 1} / {deck.length}
          </span>
          {streak > 1 && (
            <span className="assemble-streak" key={streak}>
              {streak} in a row
            </span>
          )}
          <span className="display-num assemble-score" key={score} aria-label={`Score ${score}`}>
            {score}
          </span>
        </div>
      </div>

      <div className="assemble-work">
        <div className="assemble-tools">
          {!calm && (
            <span className="assemble-seconds" aria-hidden="true">
              {secondsLeft}s
            </span>
          )}
          <RulesButton game="assemble" />
          <button type="button" className="btn btn-outline btn-sm" aria-pressed={!calm} onClick={toggleCalm}>
            Timer: {calm ? 'off' : 'on'}
          </button>
          <button type="button" className="btn btn-outline btn-sm" onClick={exit}>
            Exit
          </button>
        </div>
        {!calm && (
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
        )}

        <div className="assemble-board">
          <div
            ref={railRef}
            className={`assemble-rail${resolved === 'correct' ? ' is-correct' : ''}${resolved === 'missed' ? ' is-revealed' : ''}`}
            role="group"
            aria-label={`Answer, ${placedCount} of ${slots.length} pieces placed`}
          >
            {slots.map((uid, slot) => {
              const tile = uid === null ? undefined : tileByUid.get(uid);
              if (!tile) return <span key={`empty-${slot}`} className="assemble-slot" data-slot={slot} aria-hidden="true" />;
              return (
                <button
                  key={tile.uid}
                  type="button"
                  className={`assemble-rail-tile${wrongPos.includes(slot) ? ' is-wrong' : wrongPos.length > 0 || kept.includes(tile.uid) ? ' is-right' : ''}`}
                  style={{ '--i': slot } as CSSProperties}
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
              );
            })}
          </div>

          <p className={`game-feedback${resolved === 'correct' ? ' is-correct' : resolved === 'missed' || attempts > 0 ? ' is-wrong' : ''}`} role="status">
            {cue}
          </p>

          <div ref={benchRef} className={`assemble-bench${resolved ? ' is-spent' : ''}`} role="group" aria-label="Pieces">
            {current.tiles.map((tile, i) =>
              slots.includes(tile.uid) ? (
                // The gap keeps the other pieces where they were.
                <span key={tile.uid} className="assemble-gap" aria-hidden="true">
                  <TileFace token={tile} />
                </span>
              ) : (
                <button
                  key={tile.uid}
                  type="button"
                  className={`assemble-tile${drag?.uid === tile.uid ? ' is-lifted' : ''}`}
                  style={{ '--i': i, '--tilt': `${((i * 7) % 5) - 2}deg` } as CSSProperties}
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
              )
            )}
          </div>
        </div>

        <div className="assemble-actions">
          {resolved ? (
            calm && (
              <button type="button" ref={feedbackButtonRef} className="btn btn-primary" onClick={continueFeedback}>
                Next
              </button>
            )
          ) : (
            <>
              <button type="button" className="btn btn-outline" disabled={locked || hinted} title={hinted ? 'One hint a card' : 'Place one right piece. The card is then worth 50.'} onClick={giveHint}>
                Hint
              </button>
              <button type="button" className="btn btn-outline" disabled={locked} onClick={showAnswer}>
                Show answer
              </button>
            </>
          )}
        </div>
        <p className="assemble-keys" aria-hidden="true">
          Type a piece&rsquo;s first letter to place it · <kbd>Backspace</kbd> takes one back
        </p>
      </div>

      {drag && dragTile && (
        <div className="assemble-drag-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden="true">
          <TileFace token={dragTile} />
        </div>
      )}
    </section>
  );
}

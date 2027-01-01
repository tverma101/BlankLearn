import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { distinctMemoryCards, gameEligible } from '../games';
import { fromField, keepDragsFromFlicking, useGameSettings, type GameProps, type GameSettings } from '../gameShared';
import GameOptions from './GameOptions';
import GameBreak from './GameBreak';
import Md from './Md';
import { gameHidden } from './useVisibleInterval';
import GameFrame, { GameDone, GameMessage, MissedList, type Pip } from './GameFrame';
import {
  TRUEFALSE_MIN_CARDS,
  TRUEFALSE_REVEAL_MS,
  TRUEFALSE_STAMP_MS,
  TRUEFALSE_SWIPE_PX,
  buildClaims,
  trueFalsePoints,
  type TrueFalseClaim
} from '../truefalse';
import '../styles/truefalse.css';

type Props = GameProps & {
  /** Start in calm mode (no timer). Defaults to the system setting. */
  reducedMotion?: boolean;
  /** Milliseconds per claim outside calm mode. */
  timeMs?: number;
  /** How long the correct pairing stays up in timed mode. */
  revealMs?: number;
  /** How long the verdict stays up when there is no pairing to reveal. */
  stampMs?: number;
};

type Resolved = { guess: boolean | null; correct: boolean; timedOut: boolean; points: number };
type MissedClaim = { cardId: string; term: string; correctDefinition: string };
type Final = { score: number; correct: number; total: number; bestStreak: number; record: boolean; missedClaims: MissedClaim[] };

/** Text longer than this is clamped on the claim's sheet, with a Show more button. */
const LONG_TERM = 90;
const LONG_DEFINITION = 220;

const scheduleFrame = (cb: FrameRequestCallback): number =>
  typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : window.setTimeout(() => cb(Date.now()), 50);
const cancelFrame = (id: number) =>
  typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : window.clearTimeout(id);

const cardSwipes = keepDragsFromFlicking('.tf-claim', { sideways: true });

/**
 * True or false: a term and a definition on a sheet of paper. Do they belong
 * together? The field turns green or red, and the sheet says why.
 * About half the claims are true; the false ones pair the term with the
 * most confusable other definition (truefalse.ts). A wrong judgement or a
 * time-out records the term's card as missed for spaced review; correct
 * judgements only score (recognition). Pairs are on the client by design
 * (SEC-1: game modes, like Match), but nothing reveals a claim's verdict
 * before it is judged.
 */
export default function TrueFalse({
  cards,
  best,
  onAnswered,
  onFinish,
  onRoundDone,
  onExit,
  random = Math.random,
  now = Date.now,
  reducedMotion,
  timeMs: timeMsProp,
  revealMs = TRUEFALSE_REVEAL_MS,
  stampMs = TRUEFALSE_STAMP_MS
}: Props) {
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [claims, setClaims] = useState<TrueFalseClaim[]>([]);
  const [index, setIndex] = useState(0);
  const [resolved, setResolved] = useState<Resolved | null>(null);
  /** How each claim went so far, for the bar. */
  const [results, setResults] = useState<readonly Pip[]>([]);
  const [score, setScore] = useState(0);
  const [streak, setStreak] = useState(0);
  /** Fraction of the claim's time left, 1 → 0. */
  const [fraction, setFraction] = useState(1);
  const [cue, setCue] = useState('');
  const [final, setFinal] = useState<Final | null>(null);
  const [hiddenPaused, setHiddenPaused] = useState(false);
  const [expandTerm, setExpandTerm] = useState(false);
  const [expandDefinition, setExpandDefinition] = useState(false);
  const [dragX, setDragX] = useState(0);
  const [settings, updateSettings] = useGameSettings(reducedMotion);
  const calm = !settings.timer;
  const timeMs = timeMsProp ?? settings.seconds * 1000;
  /** A break screen is up between stretches of the round; nothing is timed. */
  const [onBreak, setOnBreak] = useState(false);
  const onBreakRef = useRef(onBreak);
  onBreakRef.current = onBreak;
  const breaksRef = useRef(settings.breaks);
  breaksRef.current = settings.breaks;

  const tally = useRef({ score: 0, correct: 0, missed: [] as string[], missedSet: new Set<string>(), bestStreak: 0, missedClaims: [] as MissedClaim[] });
  const streakRef = useRef(0);
  const resolvedRef = useRef(false);
  const finishedRef = useRef(false);
  /** Milliseconds spent on this claim before the current running segment. */
  const elapsedRef = useRef(0);
  const segmentStartRef = useRef(0);
  const segmentActiveRef = useRef(false);
  /** The half-percent last shown; the countdown only re-renders when it changes. */
  const shownStep = useRef(200);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const calmRef = useRef(calm);
  calmRef.current = calm;
  const nowRef = useRef(now);
  nowRef.current = now;
  const bestRef = useRef(best);
  bestRef.current = best;
  const claimCardRef = useRef<HTMLElement>(null);
  const claimRef = useCallback((node: HTMLElement | null) => {
    claimCardRef.current = node;
    cardSwipes(node);
  }, []);
  const nextButtonRef = useRef<HTMLButtonElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number } | null>(null);

  const claim = claims[index];

  const advance = useCallback(() => {
    if (phaseRef.current !== 'playing') return;
    if (index + 1 >= claims.length) {
      if (finishedRef.current) return;
      finishedRef.current = true;
      const t = tally.current;
      setFinal({
        score: t.score,
        correct: t.correct,
        total: claims.length,
        bestStreak: t.bestStreak,
        record: t.score > (bestRef.current ?? 0),
        missedClaims: [...t.missedClaims]
      });
      setPhase('done');
      onFinish?.(t.score);
      onRoundDone?.({ correct: t.correct, total: claims.length, missed: [...t.missed] });
      return;
    }
    resolvedRef.current = false;
    elapsedRef.current = 0;
    segmentStartRef.current = nowRef.current();
    // Every fifth claim, a short break first (the clock starts when it ends).
    const takeBreak = breaksRef.current && (index + 1) % 5 === 0;
    segmentActiveRef.current = !calmRef.current && !takeBreak;
    if (takeBreak) setOnBreak(true);
    shownStep.current = 200;
    setFraction(1);
    setResolved(null);
    setCue('');
    setExpandTerm(false);
    setExpandDefinition(false);
    setDragX(0);
    dragRef.current = null;
    setIndex(index + 1);
  }, [claims, index, onFinish, onRoundDone]);

  const resolveGuess = useCallback(
    (guess: boolean | null) => {
      if (resolvedRef.current || phaseRef.current !== 'playing' || !claim) return;
      const remainingMs = calm
        ? timeMs
        : Math.max(0, timeMs - (elapsedRef.current + (segmentActiveRef.current ? now() - segmentStartRef.current : 0)));
      // A click or key press can arrive after the deadline but before the
      // next animation frame notices it. Grade against the clock, not paint.
      const timedOut = guess === null || (!calm && remainingMs === 0);
      resolvedRef.current = true;
      segmentActiveRef.current = false;
      if (timedOut) {
        guess = null;
        shownStep.current = 0;
        setFraction(0);
      }
      const correct = !timedOut && guess === claim.isTrue;
      let points = 0;
      if (correct) {
        streakRef.current += 1;
        tally.current.bestStreak = Math.max(tally.current.bestStreak, streakRef.current);
        tally.current.correct += 1;
        points = trueFalsePoints({ correct, streak: streakRef.current, remainingMs, timeMs, calm });
        tally.current.score += points;
      } else {
        streakRef.current = 0;
        if (!tally.current.missedSet.has(claim.cardId)) {
          tally.current.missedSet.add(claim.cardId);
          tally.current.missed.push(claim.cardId);
          tally.current.missedClaims.push({ cardId: claim.cardId, term: claim.term, correctDefinition: claim.correctDefinition });
          onAnswered?.(claim.cardId, 'missed');
        }
      }
      setScore(tally.current.score);
      setStreak(streakRef.current);
      const truth = claim.isTrue ? 'true' : 'false';
      setCue(correct ? `Right, it's ${truth}. +${points}` : timedOut ? `Time's up. It's ${truth}.` : `No, it's ${truth}.`);
      setResults((before) => [...before, correct ? 'done' : 'missed']);
      setResolved({ guess, correct, timedOut, points });
    },
    [claim, calm, now, onAnswered, timeMs]
  );
  const resolveRef = useRef(resolveGuess);
  resolveRef.current = resolveGuess;

  const judge = useCallback(
    (guess: boolean) => {
      if (phaseRef.current !== 'playing' || resolvedRef.current || hiddenPaused) return;
      resolveRef.current(guess);
    },
    [hiddenPaused]
  );

  const start = useCallback(() => {
    const dealt = buildClaims(cards, random, settings.roundSize);
    if (dealt.length < TRUEFALSE_MIN_CARDS) return;
    tally.current = { score: 0, correct: 0, missed: [], missedSet: new Set(), bestStreak: 0, missedClaims: [] };
    streakRef.current = 0;
    resolvedRef.current = false;
    finishedRef.current = false;
    elapsedRef.current = 0;
    segmentStartRef.current = now();
    segmentActiveRef.current = !calmRef.current;
    shownStep.current = 200;
    dragRef.current = null;
    setClaims(dealt);
    setIndex(0);
    setResults([]);
    setScore(0);
    setStreak(0);
    setFraction(1);
    setCue('');
    setFinal(null);
    setResolved(null);
    setHiddenPaused(false);
    setExpandTerm(false);
    setExpandDefinition(false);
    setDragX(0);
    setOnBreak(false);
    setPhase('playing');
  }, [cards, random, now, settings.roundSize]);

  const endBreak = () => {
    segmentStartRef.current = nowRef.current();
    elapsedRef.current = 0;
    segmentActiveRef.current = !calmRef.current;
    setOnBreak(false);
  };

  /* Turning the timer off banks the time spent on this claim, so turning
     it back on resumes the clock instead of timing out at once. */
  const changeSettings = (patch: Partial<GameSettings>) => {
    if (patch.timer === undefined || patch.timer === settings.timer) {
      updateSettings(patch);
      return;
    }
    const t = nowRef.current();
    if (phaseRef.current === 'playing' && !resolvedRef.current) {
      if (!calmRef.current && segmentActiveRef.current) {
        elapsedRef.current += t - segmentStartRef.current;
        segmentActiveRef.current = false;
      } else if (calmRef.current) {
        segmentStartRef.current = t;
        segmentActiveRef.current = true;
      }
    }
    updateSettings(patch);
  };

  const exit = () => {
    resolvedRef.current = false;
    segmentActiveRef.current = false;
    dragRef.current = null;
    setDragX(0);
    setResolved(null);
    setFinal(null);
    setPhase('ready');
    onExit?.();
  };

  /* The claim timer: requestAnimationFrame outside calm mode, paused while
     the tab is hidden so time away never counts against the learner. */
  useEffect(() => {
    if (phase !== 'playing' || calm || resolved || hiddenPaused || onBreak) return;
    let raf = 0;
    let live = true;
    const tick = () => {
      if (!live) return;
      const spent = elapsedRef.current + (now() - segmentStartRef.current);
      const remaining = timeMs - spent;
      if (remaining <= 0) {
        resolveRef.current(null);
        return;
      }
      // Whole half-percents only: finer steps re-render for
      // motion nobody can see.
      const step = Math.round((remaining / timeMs) * 200);
      if (step !== shownStep.current) {
        shownStep.current = step;
        setFraction(step / 200);
      }
      raf = scheduleFrame(tick);
    };
    raf = scheduleFrame(tick);
    return () => {
      live = false;
      cancelFrame(raf);
    };
  }, [phase, calm, resolved, hiddenPaused, onBreak, index, now, timeMs]);

  /* Pause every clock while the tab is hidden; on return, resume the claim
     timer from where it stopped. The reveal timer below simply does not
     run while hidden, so it restarts its delay on return. */
  useEffect(() => {
    const onVisibility = () => {
      if (gameHidden()) {
        if (phaseRef.current === 'playing' && !resolvedRef.current && segmentActiveRef.current) {
          elapsedRef.current += nowRef.current() - segmentStartRef.current;
          segmentActiveRef.current = false;
        }
        setHiddenPaused(true);
        return;
      }
      if (phaseRef.current === 'playing' && !resolvedRef.current && !calmRef.current && !onBreakRef.current) {
        segmentStartRef.current = nowRef.current();
        segmentActiveRef.current = true;
      }
      setHiddenPaused(false);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  /* Timed mode: the verdict alone flashes by; a false claim (or any wrong
     judgement) keeps the correct pairing up for the reveal delay. Calm
     mode waits for Next instead. */
  const needsReveal = Boolean(resolved && claim && (!claim.isTrue || !resolved.correct));
  useEffect(() => {
    if (phase !== 'playing' || !resolved || calm || hiddenPaused) return;
    const timer = setTimeout(advance, needsReveal ? revealMs : stampMs);
    return () => clearTimeout(timer);
  }, [phase, resolved, calm, hiddenPaused, advance, needsReveal, revealMs, stampMs]);

  /* New claim: focus the card so its term is announced. In calm mode after
     an answer: focus Next so Enter or Space moves on. */
  useEffect(() => {
    if (phase !== 'playing' || onBreak) return;
    if (resolved) {
      if (calm) nextButtonRef.current?.focus();
      return;
    }
    if (!hiddenPaused) claimCardRef.current?.focus();
  }, [phase, index, resolved, calm, hiddenPaused, onBreak]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (fromField(event) || event.ctrlKey || event.metaKey || event.altKey || phase !== 'playing' || hiddenPaused || resolved || onBreak) return;
    const key = event.key.toLowerCase();
    if (key === 'arrowright' || key === 't') {
      event.preventDefault();
      // A held answer key can outlast automatic advance to the next claim.
      if (!event.repeat) judge(true);
    } else if (key === 'arrowleft' || key === 'f') {
      event.preventDefault();
      if (!event.repeat) judge(false);
    }
  };

  /* Swipe the claim card: right judges true, left judges false. The
     True/False buttons are the tap alternative; a short drag just settles
     back. Presses that start on a button (Show more) never drag. */
  const onPointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (resolved || hiddenPaused) return;
    if ((event.target as HTMLElement).closest('button')) return;
    // Capture the pointer so a release outside the card still ends the drag
    // instead of leaving it stuck tilted (#356).
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A pointer the browser no longer knows: the drag still works inside the card.
    }
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX };
    setDragX(0);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = Math.max(-160, Math.min(160, event.clientX - drag.startX));
    setDragX(dx);
  };
  const endDrag = (event: ReactPointerEvent<HTMLElement>, judgeIt: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const dx = event.clientX - drag.startX;
    setDragX(0);
    if (!judgeIt) return;
    if (dx >= TRUEFALSE_SWIPE_PX) judge(true);
    else if (dx <= -TRUEFALSE_SWIPE_PX) judge(false);
  };

  const usable = distinctMemoryCards(cards).length;
  if (!gameEligible(cards) || usable < TRUEFALSE_MIN_CARDS) {
    return (
      <GameMessage game="truefalse" onBack={onExit}>
        <p>True or false needs at least four cards with different terms and definitions.</p>
      </GameMessage>
    );
  }

  const options = <GameOptions settings={settings} onChange={changeSettings} unit="claim" playing={phase === 'playing'} />;

  if (phase === 'ready') {
    return (
      <GameFrame
        game="truefalse"
        onBack={onExit}
        options={options}
        ready={{
          how: 'Does the definition belong to the term?',
          numbers: [[Math.min(settings.roundSize, usable), 'claims'], best === null ? null : [best, 'your best']],
          cards,
          onStart: start
        }}
      />
    );
  }

  if (phase === 'done' && final) {
    const missed = final.total - final.correct;
    return (
      <GameFrame game="truefalse" onBack={onExit ?? exit} options={options}>
        <GameDone
          big={final.score}
          title={final.record ? 'New best score.' : `Best: ${best ?? final.score}`}
          marks={claims.map((_, i): Pip => results[i] ?? 'missed')}
          note={`${final.correct} of ${final.total} right · best streak ${final.bestStreak}${missed ? ' · missed cards are in Review tomorrow' : ''}`}
          onAgain={start}
          onExit={onExit}
        >
          {final.missedClaims.length > 0 && (
            <MissedList
              title="Worth another look"
              items={final.missedClaims.map((m) => ({ id: m.cardId, term: <Md>{m.term}</Md>, definition: <Md>{m.correctDefinition}</Md> }))}
            />
          )}
        </GameDone>
      </GameFrame>
    );
  }

  const seconds = Math.max(0, Math.ceil((fraction * timeMs) / 1000));
  const termLong = (claim?.term.length ?? 0) > LONG_TERM;
  const definitionLong = (claim?.shownDefinition.length ?? 0) > LONG_DEFINITION;
  const dragStyle = dragX ? { transform: `translateX(${dragX}px) rotate(${dragX / 40}deg)` } : undefined;
  /** The term a false claim borrowed its definition from. */
  const borrowed = claim?.wrongCardId ? cards.find((card) => card.id === claim.wrongCardId)?.term : undefined;

  return (
    <GameFrame
      game="truefalse"
      className={`tf-game${calm ? ' is-calm' : ''}`}
      tone={resolved && !onBreak ? (resolved.correct ? 'right' : 'wrong') : null}
      onBack={exit}
      options={options}
      pips={claims.map((_, i): Pip => results[i] ?? (i === index ? 'now' : 'todo'))}
      count={`${index + 1} of ${claims.length}`}
      note={streak > 1 ? `${streak} in a row` : null}
      score={score}
      clock={calm || onBreak ? null : `${seconds}s`}
      timeLeft={calm || onBreak ? null : { part: fraction, label: 'Time left for this claim' }}
      onKeyDown={onKeyDown}
    >
      {onBreak ? (
        <GameBreak answered={index} total={claims.length} correct={tally.current.correct} streak={streak} onContinue={endBreak} random={random} />
      ) : (
        <>
          <article
            ref={claimRef}
            tabIndex={-1}
            className={`tf-claim is-${index % 2 ? 'odd' : 'even'}${dragX ? ' is-dragging' : ''}`}
            style={dragStyle}
            aria-label={`Claim ${index + 1} of ${claims.length}`}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={(event) => endDrag(event, true)}
            onPointerCancel={(event) => endDrag(event, false)}
          >
            <h3 className={`tf-term${(claim?.term.length ?? 0) > 28 ? ' is-long' : ''}${termLong && !expandTerm ? ' is-clamped' : ''}`}>
              <Md>{claim?.term ?? ''}</Md>
            </h3>
            {termLong && (
              <button type="button" className="btn btn-link tf-expand" aria-expanded={expandTerm} onClick={() => setExpandTerm((v) => !v)}>
                {expandTerm ? 'Show less' : 'Show more'}
              </button>
            )}
            <div className={`tf-definition${definitionLong && !expandDefinition ? ' is-clamped' : ''}`}>
              <Md>{claim?.shownDefinition ?? ''}</Md>
            </div>
            {definitionLong && (
              <button type="button" className="btn btn-link tf-expand" aria-expanded={expandDefinition} onClick={() => setExpandDefinition((v) => !v)}>
                {expandDefinition ? 'Show less' : 'Show more'}
              </button>
            )}
            {resolved && claim && (
              <div className="tf-verdict">
                <p className={`game-feedback is-${resolved.correct ? 'correct' : 'wrong'}`} role="status">
                  {cue}
                </p>
                {!claim.isTrue && (
                  <p className="tf-actual">
                    {borrowed && (
                      <>
                        That one is <Md>{borrowed}</Md>.{' '}
                      </>
                    )}
                    <strong>
                      <Md>{claim.term}</Md>
                    </strong>
                    : <Md>{claim.correctDefinition}</Md>
                  </p>
                )}
              </div>
            )}
          </article>
          {resolved && calm ? (
            <div className="tf-actions">
              <button type="button" ref={nextButtonRef} className="play-main tf-next" onClick={advance}>
                Next
              </button>
            </div>
          ) : (
            <div className="tf-actions" role="group" aria-label="Judge this claim">
              {[false, true].map((guess) => (
                <button
                  key={String(guess)}
                  type="button"
                  className={`tf-btn${resolved && resolved.guess === guess ? ' is-picked' : ''}`}
                  aria-label={guess ? 'True' : 'False'}
                  disabled={Boolean(resolved) || hiddenPaused}
                  onClick={() => judge(guess)}
                >
                  <svg className="tf-mark" viewBox="0 0 22 22" aria-hidden="true">
                    <path d={guess ? 'M3 12l5 5L19 5' : 'M4 4l14 14M18 4L4 18'} />
                  </svg>
                  {guess ? 'True' : 'False'}
                  <kbd aria-hidden="true">{guess ? 'T' : 'F'}</kbd>
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </GameFrame>
  );
}

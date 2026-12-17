import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { StudyCard } from '../../core/facts';
import type { ReviewOutcome } from '../../core/review';
import { ARCADE_ROUND, ARCADE_TIME_MS, arcadePoints, buildQuestions, gameEligible, type GameQuestion } from '../games';
import { fromField, moveFocus, useCalmMode } from '../gameShared';
import Md from './Md';

type Props = {
  cards: readonly StudyCard[];
  /** Best score for this set, shown on the intro and done screens. */
  best: number | null;
  /** Called once per miss (wrong pick or time out), for spaced review. Correct picks score points but do not move review boxes: recognition in a game. */
  onAnswered?: (cardId: string, outcome: ReviewOutcome) => void;
  /** Called once when a round finishes, with the final score. */
  onFinish?: (score: number) => void;
  /** Called once when a round finishes, for the progress history. */
  onRoundDone?: (round: { correct: number; total: number; missed: string[] }) => void;
  /** Injected for tests; defaults to Math.random and Date.now. */
  random?: () => number;
  now?: () => number;
  /** Start in calm mode (no countdown or falling prompt). Defaults to the system setting. */
  reducedMotion?: boolean;
  /** Milliseconds per question. */
  timeMs?: number;
  /** How long the right/wrong feedback stays before the next question. */
  feedbackMs?: number;
};

type Resolved = { kind: 'correct' | 'wrong' | 'timeout'; chosenId: string | null };

const scheduleFrame = (cb: FrameRequestCallback): number =>
  typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : window.setTimeout(() => cb(Date.now()), 50);
const cancelFrame = (id: number) =>
  typeof cancelAnimationFrame === 'function' ? cancelAnimationFrame(id) : window.clearTimeout(id);

/**
 * Arcade: a term falls toward the answers. Pick its definition before it
 * lands. Pairs are on the client by design (SEC-1: game mode, like Match);
 * a miss — a wrong pick or running out of time — goes to spaced review the
 * same way in every mode.
 */
export default function Arcade({
  cards,
  best,
  onAnswered,
  onFinish,
  onRoundDone,
  random = Math.random,
  now = Date.now,
  reducedMotion,
  timeMs = ARCADE_TIME_MS,
  feedbackMs = 800
}: Props) {
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [questions, setQuestions] = useState<GameQuestion[]>([]);
  const [index, setIndex] = useState(0);
  const [resolved, setResolved] = useState<Resolved | null>(null);
  const [paused, setPaused] = useState(false);
  const [score, setScore] = useState(0);
  const [streak, setStreak] = useState(0);
  /** Fraction of the current question's time left, 1 → 0. */
  const [fraction, setFraction] = useState(1);
  const [cue, setCue] = useState('');
  const [final, setFinal] = useState<{ score: number; correct: number; total: number; record: boolean } | null>(null);
  const [calm, toggleCalm] = useCalmMode(reducedMotion);

  const tally = useRef({ score: 0, correct: 0, missed: [] as string[] });
  const resolvedRef = useRef(false);
  /** Milliseconds spent on this question before the current running segment. */
  const elapsedRef = useRef(0);
  /** The half-percent last shown; the countdown only re-renders when it changes. */
  const shownStep = useRef(200);
  const segmentStartRef = useRef(0);
  const bestRef = useRef(best);
  bestRef.current = best;
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  /** The current pause came from the tab being hidden, so showing the tab again resumes it. */
  const autoPausedRef = useRef(false);
  const optionsRef = useRef<HTMLDivElement>(null);
  const nextButtonRef = useRef<HTMLButtonElement>(null);

  const question = questions[index];

  const advance = useCallback(() => {
    if (index + 1 >= questions.length) {
      const t = tally.current;
      setFinal({ score: t.score, correct: t.correct, total: questions.length, record: t.score > (bestRef.current ?? -1) });
      setPhase('done');
      onFinish?.(t.score);
      onRoundDone?.({ correct: t.correct, total: questions.length, missed: [...t.missed] });
      return;
    }
    resolvedRef.current = false;
    elapsedRef.current = 0;
    segmentStartRef.current = now();
    shownStep.current = 200;
    setFraction(1);
    setResolved(null);
    setIndex(index + 1);
  }, [index, questions, now, onFinish, onRoundDone]);

  const resolve = useCallback(
    (kind: Resolved['kind'], chosenId: string | null) => {
      if (resolvedRef.current || !question) return;
      resolvedRef.current = true;
      const remaining = calm ? 0 : Math.max(0, timeMs - (elapsedRef.current + (now() - segmentStartRef.current)));
      const correct = kind === 'correct';
      const points = arcadePoints(correct, remaining, timeMs);
      tally.current.score += points;
      if (correct) {
        tally.current.correct += 1;
        setStreak((s) => s + 1);
      } else {
        tally.current.missed.push(question.cardId);
        setStreak(0);
        onAnswered?.(question.cardId, 'missed');
      }
      setScore(tally.current.score);
      const answer = question.options.find((o) => o.cardId === question.cardId)?.text ?? '';
      setCue(
        correct
          ? `Right. +${points} points.`
          : kind === 'timeout'
            ? `Time's up. The answer was: ${answer}`
            : `Not that one. The answer was: ${answer}`
      );
      setResolved({ kind, chosenId });
    },
    [question, timeMs, now, onAnswered, calm]
  );
  const resolveRef = useRef(resolve);
  resolveRef.current = resolve;

  const start = useCallback(() => {
    const dealt = buildQuestions(cards, random, ARCADE_ROUND);
    if (dealt.length < 4) return;
    tally.current = { score: 0, correct: 0, missed: [] };
    resolvedRef.current = false;
    elapsedRef.current = 0;
    segmentStartRef.current = now();
    setQuestions(dealt);
    setIndex(0);
    setScore(0);
    setStreak(0);
    shownStep.current = 200;
    setFraction(1);
    setCue('');
    setFinal(null);
    setResolved(null);
    setPaused(false);
    autoPausedRef.current = false;
    setPhase('playing');
  }, [cards, random, now]);

  const exit = () => {
    resolvedRef.current = false;
    setResolved(null);
    autoPausedRef.current = false;
    setPaused(false);
    setFinal(null);
    setPhase('ready');
  };

  const handleToggleCalm = () => {
    if (phase === 'playing' && !paused && !resolved) {
      if (calm) segmentStartRef.current = now();
      else elapsedRef.current += Math.max(0, now() - segmentStartRef.current);
    }
    toggleCalm();
  };

  const togglePause = () => {
    if (resolved) return;
    if (!calm) {
      if (!paused) elapsedRef.current += Math.max(0, now() - segmentStartRef.current);
      else segmentStartRef.current = now();
    }
    // A manual resume takes over from any hidden-tab pause.
    autoPausedRef.current = false;
    setPaused((p) => !p);
  };

  /* The countdown: requestAnimationFrame while the question is live. */
  useEffect(() => {
    if (phase !== 'playing' || paused || resolved || calm) return;
    let raf = 0;
    let live = true;
    const tick = () => {
      if (!live) return;
      const remaining = timeMs - (elapsedRef.current + (now() - segmentStartRef.current));
      if (remaining <= 0) {
        shownStep.current = 0;
        setFraction(0);
        resolveRef.current('timeout', null);
        return;
      }
      // The bar and aria-valuenow read whole percents, and the falling
      // prompt moves slowly enough that half-percent steps (every ~50ms
      // at the default 10s) look continuous. A state update per frame
      // re-rendered the whole game 60 times a second for motion finer
      // than anyone can see; update at half-percent steps instead.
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
  }, [phase, paused, resolved, index, now, timeMs, calm]);

  /*
   * A hidden tab runs no animation frames, so the wall clock keeps the time
   * but the learner sees none of it: fold the elapsed time and pause when
   * the tab hides, and resume from that moment when it is shown again (a
   * manual pause is left alone). Without this, the first frame back would
   * time the question out instantly and record a miss never seen.
   */
  useEffect(() => {
    if (phase !== 'playing' || calm) return;
    const onVisibility = () => {
      const hidden = document.hidden === true || document.visibilityState === 'hidden';
      if (hidden) {
        // Pause during feedback too: the feedback timer must not start the
        // next question's clock while the tab is hidden (#355).
        if (pausedRef.current || autoPausedRef.current) return;
        elapsedRef.current += now() - segmentStartRef.current;
        segmentStartRef.current = now();
        autoPausedRef.current = true;
        setPaused(true);
      } else if (autoPausedRef.current) {
        autoPausedRef.current = false;
        segmentStartRef.current = now();
        setPaused(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [phase, now, calm]);

  /* Brief feedback, then the next question. */
  useEffect(() => {
    if (phase !== 'playing' || !resolved || paused || calm) return;
    const timer = setTimeout(advance, feedbackMs);
    return () => clearTimeout(timer);
  }, [phase, resolved, advance, feedbackMs, paused, calm]);

  /* Keep keyboard focus on the answers when a new question lands. */
  useEffect(() => {
    if (phase !== 'playing' || paused) return;
    if (!resolved) optionsRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
    else if (calm) nextButtonRef.current?.focus();
  }, [phase, index, resolved, paused, calm]);

  const pick = (optionIndex: number) => {
    if (phase !== 'playing' || paused || resolved || !question) return;
    const option = question.options[optionIndex];
    if (!option) return;
    resolve(option.cardId === question.cardId ? 'correct' : 'wrong', option.cardId);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (fromField(event) || phase !== 'playing') return;
    // P and 1-4 mean the same anywhere in the game, including from the game
    // bar buttons (Pause, Calm, Exit): a learner who tabbed there to pause
    // or switch calm mode still expects the number keys to answer.
    if (event.key === 'p' || event.key === 'P') {
      togglePause();
      return;
    }
    const targets = optionsRef.current?.contains(event.target as Node);
    moveFocus(event, targets ? optionsRef.current : null);
    if (resolved || paused) return;
    const pickIndex = ['1', '2', '3', '4'].indexOf(event.key);
    if (pickIndex >= 0) pick(pickIndex);
  };

  if (!gameEligible(cards)) {
    return (
      <section className="card sheet" aria-label="Arcade">
        <p className="meta">Arcade needs at least four cards with different terms and definitions.</p>
      </section>
    );
  }

  if (phase === 'ready' || phase === 'done') {
    return (
      <section className={`game-intro card sheet${calm ? ' is-calm' : ''}`} aria-label="Arcade">
        {final ? (
          <>
            <p className="display-num" role="status">
              {final.score}
            </p>
            <h3 className="card-title">
              {final.record ? 'New best score.' : `Best: ${best ?? final.score}`}
            </h3>
            <p className="meta">
              {final.correct} of {final.total} right{final.total - final.correct > 0 && ` · ${final.total - final.correct} missed — they are in Review tomorrow.`}
            </p>
          </>
        ) : (
          <>
            <h3 className="card-title">
              How to play
            </h3>
            <p className="meta">
              {calm
                ? 'Pick the matching definition at your own pace. Wrong picks go to Review.'
                : 'A term drops toward four answers — pick its definition before it lands. Faster answers score more. A wrong pick or a timeout sends the card to Review.'}
              {best !== null && <> Best: {best}.</>}
            </p>
          </>
        )}
        <div className="card-foot">
          <button type="button" className="btn btn-primary" onClick={start} autoFocus={Boolean(final)}>
            {final ? 'Play again' : 'Start round'}
          </button>
          <button type="button" className="btn btn-outline" aria-pressed={calm} onClick={handleToggleCalm}>
            Calm mode{calm ? ': on' : ': off'}
          </button>
        </div>
      </section>
    );
  }

  const fall = calm || paused ? (paused ? 1 - fraction : 0) : 1 - fraction;
  const seconds = Math.max(0, Math.ceil((fraction * timeMs) / 1000));

  return (
    <section className={`game arcade${calm ? ' is-calm' : ''}`} aria-label="Arcade" onKeyDown={onKeyDown}>
      <div className="game-bar">
        <span className="display-num game-score" aria-label={`Score ${score}`}>
          {score}
        </span>
        <span className="meta">
          Question {index + 1} / {questions.length}
          {streak > 1 && ` · streak ${streak}`}
        </span>
        <span className="game-bar-actions">
          <button type="button" className="btn btn-outline btn-sm" aria-pressed={paused} disabled={paused || Boolean(resolved)} onClick={togglePause}>
            Pause
          </button>
          <button type="button" className="btn btn-outline btn-sm" aria-pressed={calm} onClick={handleToggleCalm}>
            Calm mode{calm ? ': on' : ': off'}
          </button>
          <button type="button" className="btn btn-outline btn-sm" onClick={exit}>
            Exit
          </button>
        </span>
      </div>
      {!calm && (
        <div className="game-timer" role="progressbar" aria-label="Time left for this question" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
          <span className="game-timer-fill" style={{ width: `${fraction * 100}%` }} />
        </div>
      )}
      <p className="meta game-seconds" aria-hidden="true">
        {calm ? 'Calm mode: no clock' : `${seconds}s`} · keys <kbd>1</kbd>–<kbd>4</kbd> answer, <kbd>P</kbd> pauses
      </p>
      <div className="arcade-zone" aria-hidden="true">
        <div
          className="arcade-fall"
          style={{ top: `${(calm ? 0 : fall) * 100}%`, transform: `translateY(${-(calm ? 0 : fall) * 100}%)` }}
        >
          <span className="arcade-prompt">
            <Md>{question?.prompt ?? ''}</Md>
          </span>
        </div>
      </div>
      {/* The prompt again for assistive tech: the falling copy is decorative. */}
      <p className="game-prompt-text">
        Which definition matches <strong><Md>{question?.prompt ?? ''}</Md></strong>?
      </p>
      {resolved && (
        <p className={`game-feedback is-${resolved.kind}`} role="status">
          {cue}
        </p>
      )}
      {paused ? (
        <div className="game-paused card sheet">
          <h3 className="card-title">Paused</h3>
          <p className="meta">{!calm && 'The timer is stopped. '}Nothing is recorded while you are away.</p>
          <div className="card-foot">
            <button type="button" className="btn btn-primary" onClick={togglePause} autoFocus>
              Resume
            </button>
            <button type="button" className="btn btn-outline" onClick={exit}>
              Exit game
            </button>
          </div>
        </div>
      ) : (
        <div className="game-options" ref={optionsRef}>
          {question?.options.map((option, i) => {
            const isAnswer = option.cardId === question.cardId;
            const className = [
              'game-option',
              resolved && isAnswer ? 'is-correct' : '',
              resolved && resolved.chosenId === option.cardId && !isAnswer ? 'is-wrong' : ''
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <button
                key={option.cardId}
                type="button"
                className={className}
                disabled={Boolean(resolved)}
                aria-label={`Answer ${i + 1}: ${option.text.replace(/[*_`$]/g, '')}`}
                onClick={() => pick(i)}
              >
                <span className="game-option-key" aria-hidden="true">
                  {i + 1}
                </span>
                <Md>{option.text}</Md>
              </button>
            );
          })}
        </div>
      )}
      {calm && resolved && !paused && (
        <div className="card-foot">
          <button type="button" ref={nextButtonRef} className="btn btn-primary" onClick={advance}>Next</button>
        </div>
      )}
    </section>
  );
}

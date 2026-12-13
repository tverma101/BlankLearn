import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { StudyCard } from '../../core/facts';
import type { GameProps } from '../gameShared';
import { useCalmMode } from '../gameShared';
import {
  HELIX_TIME_MS,
  blankGroups,
  dealHelix,
  gradeHelixAnswer,
  helixEligible,
  isAcceptedGrade,
  letterPatternText,
  maxHintsFor,
  mutationPairForTerm,
  pairForTerm,
  pointsForAnswer,
  streakMultiplier,
  withRepairQueued
} from '../helix';
import Md from './Md';
import '../styles/helix.css';

type Props = GameProps & {
  /** Start in calm mode (no clock, still strand). Defaults to the system setting. */
  reducedMotion?: boolean;
  /** Milliseconds on the replication clock outside calm mode. */
  roundMs?: number;
};

/** One rung of the strand: a matched pair, a mutation, or a mutation repaired on its return. */
type HelixRung = { cardId: string; left: string; right: string; status: 'match' | 'mutation' | 'repaired' };

type Final = {
  score: number;
  correctFirst: number;
  total: number;
  repaired: number;
  unrepaired: string[];
  longest: number;
  record: boolean;
};

/**
 * Card text as plain live-region text (as Memory names its tiles):
 * whole-term Markdown/math wrappers (**bold**, `code`, $…$) come off,
 * but characters inside the term stay, so snake_case and 2*3 are spelled
 * back exactly as written.
 */
const plainText = (text: string) => {
  let out = text.trim();
  for (let i = 0; i < 3; i += 1) {
    const next = out
      .replace(/^\*\*(.+)\*\*$/s, '$1')
      .replace(/^__(.+)__$/s, '$1')
      .replace(/^\*(.+)\*$/s, '$1')
      .replace(/^`(.+)`$/s, '$1')
      .replace(/^\$(.+)\$$/s, '$1');
    if (next === out) break;
    out = next;
  }
  return out.replace(/\s+/g, ' ').trim();
};

const ROW_H = 30;
const TOP = 28;
const CX = 84;
const AMP = 38;
const WIDTH = 168;

/** Backbone x positions for rung `i`: two sine waves half a turn apart. */
const rungXs = (i: number) => {
  const wave = AMP * Math.sin(i * 0.65);
  return { x1: CX + wave, x2: CX - wave };
};

/**
 * The strand as SVG: backbone curves with one rung per answered card. The
 * wrapper slowly turns in CSS (a rotateY sway) outside calm mode, so the
 * ladder reads as a rotating double helix without hiding the letters.
 */
function HelixStrand({ rungs, spinning, labelled, justAdded }: { rungs: HelixRung[]; spinning: boolean; labelled?: boolean; justAdded?: string | null }) {
  const rows = Math.max(1, rungs.length);
  const height = TOP * 2 + rows * ROW_H;
  const mutations = rungs.filter((r) => r.status === 'mutation').length;
  const backbone = (side: 1 | 2) =>
    Array.from({ length: rows }, (_, i) => {
      const { x1, x2 } = rungXs(i);
      return `${side === 1 ? x1 : x2},${TOP + i * ROW_H}`;
    }).join(' ');
  return (
    <div className={`helix-spin${spinning ? '' : ' is-static'}`} aria-hidden={labelled ? undefined : true}>
      <svg
        className="helix-svg"
        viewBox={`0 0 ${WIDTH} ${height}`}
        role={labelled ? 'img' : undefined}
        aria-label={labelled ? `Finished DNA strand: ${rungs.length} base pairs, ${mutations} unrepaired mutation${mutations === 1 ? '' : 's'}` : undefined}
        focusable="false"
      >
        <polyline className="helix-backbone" points={backbone(1)} />
        <polyline className="helix-backbone" points={backbone(2)} />
        {rungs.map((rung, i) => {
          const { x1, x2 } = rungXs(i);
          const y = TOP + i * ROW_H;
          return (
            <g key={rung.cardId} className={`helix-rung is-${rung.status}${rung.cardId === justAdded ? ' is-new' : ''}`}>
              <line className="helix-rung-line" x1={x1} y1={y} x2={x2} y2={y} />
              <circle className={`helix-base helix-base-${rung.left.toLowerCase()}`} cx={x1} cy={y} r={11} />
              <circle className={`helix-base helix-base-${rung.right.toLowerCase()}`} cx={x2} cy={y} r={11} />
              <text className="helix-base-letter" x={x1} y={y} dy="4">
                {rung.left}
              </text>
              <text className="helix-base-letter" x={x2} y={y} dy="4">
                {rung.right}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * Helix: you are replicating a DNA strand. Each card shows its definition;
 * type the term and press Enter. A right answer zips a matched base pair
 * (A–T or G–C) onto the strand and grows the polymerase streak; a miss
 * leaves a mismatched mutation rung and the card returns once, later in the
 * round, for half points when repaired. Typed recall, so correct answers
 * (first try or repaired) are reported to spaced review; each card reports
 * 'missed' at most once. Pairs are on the client by design (SEC-1: game
 * modes), and no unanswered term reaches an accessible name: the blank
 * pattern stays aria-hidden with a lengths-only summary for readers.
 */
export default function Helix({ cards, best, onAnswered, onFinish, onRoundDone, random = Math.random, now = Date.now, reducedMotion, roundMs = HELIX_TIME_MS }: Props) {
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [dealt, setDealt] = useState<StudyCard[]>([]);
  const [queue, setQueue] = useState<string[]>([]);
  const [revealedId, setRevealedId] = useState<string | null>(null);
  const [rungs, setRungs] = useState<HelixRung[]>([]);
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [hintsByCard, setHintsByCard] = useState<Record<string, number>>({});
  const [typed, setTyped] = useState('');
  const [score, setScore] = useState(0);
  const [streak, setStreak] = useState(0);
  const [cue, setCue] = useState<{ text: string; kind: 'correct' | 'wrong' } | null>(null);
  const [remainingMs, setRemainingMs] = useState(roundMs);
  const [final, setFinal] = useState<Final | null>(null);
  const [calm, toggleCalm] = useCalmMode(reducedMotion);

  const tally = useRef({ score: 0, streak: 0, longest: 0, correctFirst: new Set<string>(), missed: new Set<string>(), repaired: new Set<string>(), reportedCorrect: new Set<string>() });
  const finished = useRef(false);
  const dealtRef = useRef<StudyCard[]>([]);
  const bestRef = useRef(best);
  bestRef.current = best;
  const callbacks = useRef({ onAnswered, onFinish, onRoundDone });
  callbacks.current = { onAnswered, onFinish, onRoundDone };
  const inputRef = useRef<HTMLInputElement>(null);

  /* The replication clock: accumulated segments over the injected `now`, so
     time away (hidden tab, calm mode) never counts against the learner. */
  const accumulated = useRef(0);
  const segmentStart = useRef<number | null>(null);

  const foldSegment = useCallback(() => {
    if (segmentStart.current === null) return;
    accumulated.current += Math.max(0, now() - segmentStart.current);
    segmentStart.current = null;
  }, [now]);

  const finishRound = useCallback(() => {
    if (finished.current) return;
    finished.current = true;
    segmentStart.current = null;
    const t = tally.current;
    const missed = [...t.missed];
    const unrepaired = missed.filter((id) => !t.repaired.has(id));
    const total = dealtRef.current.length;
    const finalScore = Math.max(0, Math.round(t.score));
    setFinal({
      score: finalScore,
      correctFirst: t.correctFirst.size,
      total,
      repaired: t.repaired.size,
      unrepaired,
      longest: t.longest,
      record: finalScore > (bestRef.current ?? -1)
    });
    setRevealedId(null);
    setPhase('done');
    callbacks.current.onFinish?.(finalScore);
    callbacks.current.onRoundDone?.({ correct: t.correctFirst.size, total, missed });
  }, []);
  const finishRef = useRef(finishRound);
  finishRef.current = finishRound;

  const tick = useCallback(() => {
    if (segmentStart.current === null) return;
    const remaining = roundMs - (accumulated.current + Math.max(0, now() - segmentStart.current));
    setRemainingMs(Math.max(0, remaining));
    if (remaining <= 0) finishRef.current();
  }, [now, roundMs]);

  useEffect(() => {
    if (phase !== 'playing' || calm) return;
    const id = window.setInterval(tick, 100);
    tick();
    return () => window.clearInterval(id);
  }, [phase, calm, tick]);

  /* Pausing on calm and on a hidden tab folds the live segment, so neither
     counts against the clock; returning starts a fresh segment. */
  useEffect(() => {
    if (phase !== 'playing') return;
    if (calm) {
      foldSegment();
      return;
    }
    if (segmentStart.current === null && document.visibilityState !== 'hidden') segmentStart.current = now();
  }, [phase, calm, foldSegment, now]);
  useEffect(() => {
    if (phase !== 'playing') return;
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        foldSegment();
      } else if (!calm && segmentStart.current === null) {
        segmentStart.current = now();
        tick();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [phase, calm, foldSegment, now, tick]);
  useEffect(
    () => () => {
      segmentStart.current = null;
    },
    []
  );

  const byId = new Map(dealt.map((card) => [card.id, card]));
  const currentId = revealedId ?? queue[0];
  const currentCard = currentId ? byId.get(currentId) : undefined;
  const isRepair = Boolean(currentCard && rungs.some((r) => r.cardId === currentCard.id && r.status === 'mutation'));
  const hintsUsed = currentCard ? (hintsByCard[currentCard.id] ?? 0) : 0;
  const hintsMax = currentCard ? maxHintsFor(currentCard.term) : 0;

  /* Keep the typing field focused between cards (and back after a reveal). */
  useEffect(() => {
    if (phase === 'playing' && !revealedId) inputRef.current?.focus();
  }, [phase, revealedId, queue]);

  const start = useCallback(() => {
    const dealtCards = dealHelix(cards, random);
    if (dealtCards.length < 3) return;
    tally.current = { score: 0, streak: 0, longest: 0, correctFirst: new Set(), missed: new Set(), repaired: new Set(), reportedCorrect: new Set() };
    finished.current = false;
    dealtRef.current = dealtCards;
    accumulated.current = 0;
    segmentStart.current = null;
    setDealt(dealtCards);
    setQueue(dealtCards.map((c) => c.id));
    setRevealedId(null);
    setRungs([]);
    setJustAdded(null);
    setHintsByCard({});
    setTyped('');
    setScore(0);
    setStreak(0);
    setCue(null);
    setRemainingMs(roundMs);
    setFinal(null);
    setPhase('playing');
  }, [cards, random, roundMs]);

  const exit = () => {
    finished.current = false;
    segmentStart.current = null;
    setPhase('ready');
    setRevealedId(null);
    setQueue([]);
    setRungs([]);
    setTyped('');
    setCue(null);
    setFinal(null);
  };

  const acceptAnswer = (card: StudyCard, close: boolean) => {
    const t = tally.current;
    const firstTry = !t.missed.has(card.id);
    const hints = hintsByCard[card.id] ?? 0;
    t.streak += 1;
    t.longest = Math.max(t.longest, t.streak);
    const points = pointsForAnswer(firstTry, hints, t.streak);
    t.score += points;
    if (firstTry) t.correctFirst.add(card.id);
    else t.repaired.add(card.id);
    if (!t.reportedCorrect.has(card.id)) {
      t.reportedCorrect.add(card.id);
      callbacks.current.onAnswered?.(card.id, 'correct');
    }
    setScore(t.score);
    setStreak(t.streak);
    const pair = pairForTerm(card.term);
    if (firstTry) {
      setRungs((prev) => [...prev, { cardId: card.id, ...pair, status: 'match' as const }]);
    } else {
      setRungs((prev) => prev.map((r) => (r.cardId === card.id ? { ...r, ...pair, status: 'repaired' as const } : r)));
    }
    setJustAdded(card.id);
    setCue({
      text: close ? `Close enough — check the spelling: ${plainText(card.term)}. +${points} points.` : `Correct! +${points} points. A base pair zips onto the strand.`,
      kind: 'correct'
    });
    const tail = queue.slice(1);
    setQueue(tail);
    setTyped('');
    if (tail.length === 0) finishRound();
  };

  const missAnswer = (card: StudyCard, skipped: boolean) => {
    const t = tally.current;
    const firstTry = !t.missed.has(card.id);
    t.streak = 0;
    setStreak(0);
    let nextQueue: string[];
    if (firstTry) {
      t.missed.add(card.id);
      callbacks.current.onAnswered?.(card.id, 'missed');
      const pair = mutationPairForTerm(card.term);
      setRungs((prev) => [...prev, { cardId: card.id, ...pair, status: 'mutation' as const }]);
      setJustAdded(card.id);
      nextQueue = withRepairQueued(queue.slice(1), card.id);
    } else {
      nextQueue = queue.slice(1);
    }
    setQueue(nextQueue);
    setRevealedId(card.id);
    setTyped('');
    setCue({
      text: skipped ? `The answer was: ${plainText(card.term)}.` : `Not quite: the answer was ${plainText(card.term)}.`,
      kind: 'wrong'
    });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (phase !== 'playing' || revealedId || !currentCard) return;
    if (typed.trim() === '') return;
    const grade = gradeHelixAnswer(currentCard.term, typed);
    if (isAcceptedGrade(grade)) acceptAnswer(currentCard, grade.outcome === 'close');
    else missAnswer(currentCard, false);
  };

  const takeHint = () => {
    if (phase !== 'playing' || revealedId || !currentCard) return;
    const used = hintsByCard[currentCard.id] ?? 0;
    if (used >= maxHintsFor(currentCard.term)) return;
    setHintsByCard((prev) => ({ ...prev, [currentCard.id]: used + 1 }));
    setCue({ text: 'Hint used. Points for this card are halved.', kind: 'correct' });
    inputRef.current?.focus();
  };

  const continueAfterReveal = () => {
    setRevealedId(null);
    if (queue.length === 0) finishRound();
  };

  if (!helixEligible(cards)) {
    return (
      <section className="card sheet" aria-label="Helix">
        <p className="meta">Helix needs at least three cards with different terms and definitions.</p>
      </section>
    );
  }

  if (phase === 'ready' || phase === 'done') {
    const unrepairedCards = final ? final.unrepaired.map((id) => byId.get(id)).filter((c): c is StudyCard => Boolean(c)) : [];
    const accuracy = final && final.total > 0 ? Math.round((final.correctFirst / final.total) * 100) : 0;
    return (
      <section className={`game-intro card sheet helix-intro${calm ? ' is-calm' : ''}`} aria-labelledby="helix-heading">
        {final ? (
          <>
            <p className="display-num" role="status">
              {final.score}
            </p>
            <h3 id="helix-heading" className="card-title">
              {final.record ? 'New best score.' : `Best: ${best ?? final.score}`}
            </h3>
            <p className="meta">
              {accuracy}% right first try · longest streak {final.longest} · {final.repaired} mutation{final.repaired === 1 ? '' : 's'} repaired
              {final.unrepaired.length > 0 && ` · ${final.unrepaired.length} still mutated — they are in Review tomorrow.`}
            </p>
            <HelixStrand rungs={rungs} spinning={false} labelled />
            {unrepairedCards.length > 0 && (
              <div className="helix-missed">
                <span className="field-label">Missed — still mutated</span>
                <ul>
                  {unrepairedCards.map((card) => (
                    <li key={card.id}>
                      <strong>
                        <Md>{card.term}</Md>
                      </strong>{' '}
                      → <Md>{card.definition}</Md>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        ) : (
          <>
            <h3 id="helix-heading" className="card-title">
              Helix
            </h3>
            <p className="meta">
              You are replicating a DNA strand. Read each definition, type the term, and press Enter — every right answer zips a new base pair
              onto the strand. A miss leaves a mutation and the card returns once, later in the round, for half points when you repair it.
              A streak of three speeds the polymerase up. Outside calm mode the replication fork gives you 60 seconds.
              {best !== null && <> Best: {best}.</>}
            </p>
          </>
        )}
        <div className="card-foot">
          <button type="button" className="btn btn-primary" onClick={start} autoFocus={Boolean(final)}>
            {final ? 'Play again' : 'Start round'}
          </button>
          <button type="button" className="btn btn-outline" aria-pressed={calm} onClick={toggleCalm}>
            Calm mode{calm ? ': on' : ': off'}
          </button>
        </div>
      </section>
    );
  }

  const secondsLeft = Math.max(0, Math.ceil(remainingMs / 1000));
  const forkPercent = roundMs > 0 ? Math.min(100, Math.max(0, (remainingMs / roundMs) * 100)) : 0;
  const multiplier = streakMultiplier(streak);

  return (
    <section className={`game helix-game${calm ? ' is-calm' : ''}`} aria-label="Helix">
      <div className="game-bar">
        <span className="display-num game-score" aria-label={`Score ${score}`}>
          {score}
        </span>
        <span className="meta">
          Strand {rungs.length} / {dealt.length} pairs{streak > 1 && ` · streak ${streak}`}
          {multiplier > 1 && ` · polymerase ×${multiplier}`}
          {isRepair && ' · repair attempt'}
        </span>
        <span className="game-bar-actions">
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
            className="helix-fork"
            role="progressbar"
            aria-label="Time left in round"
            aria-valuemin={0}
            aria-valuemax={Math.round(roundMs / 1000)}
            aria-valuenow={secondsLeft}
            aria-valuetext={`${secondsLeft} seconds left`}
          >
            <span className="helix-fork-fill" style={{ width: `${forkPercent}%` }} />
            <span className="helix-fork-tip" aria-hidden="true" style={{ left: `${forkPercent}%` }}>
              ⋀
            </span>
          </div>
          <p className="meta helix-fork-text" aria-hidden="true">
            Replication fork · {secondsLeft}s left
          </p>
        </>
      )}

      <div className="helix-stage">
        <div className="helix-visual">
          <HelixStrand rungs={rungs} spinning={!calm} justAdded={justAdded} />
          <p className="meta helix-visual-note" aria-hidden="true">
            {rungs.some((r) => r.status === 'mutation') ? 'Red rung: a mutation to repair.' : 'Every right answer adds a base pair.'}
          </p>
        </div>

        <div className="helix-main">
          <span className="field-label">Definition</span>
          <div className="helix-definition">{currentCard ? <Md>{currentCard.definition}</Md> : null}</div>

          {currentCard && !revealedId && (
            <>
              <span className="sr-only">
                Answer length {letterPatternText(currentCard.term)}. {hintsUsed > 0 && `${hintsUsed} hint${hintsUsed === 1 ? '' : 's'} used. `}
                {isRepair ? 'Repair attempt: type the term again.' : 'Type the term.'}
              </span>
              <div className="helix-blanks" aria-hidden="true">
                {blankGroups(currentCard.term, hintsUsed).map((group, gi) => (
                  <span key={gi} className="helix-blank-group">
                    {group.map((slot, si) => (
                      <span key={si} className={`helix-blank${slot === '_' ? '' : ' is-revealed'}`}>
                        {slot}
                      </span>
                    ))}
                  </span>
                ))}
                <span className="helix-blank-pattern">{letterPatternText(currentCard.term)}</span>
              </div>
            </>
          )}

          {cue && (
            <p className={`game-feedback helix-cue is-${cue.kind}`} role="status" aria-live="polite">
              {cue.text}
            </p>
          )}

          {revealedId && currentCard ? (
            <div className="helix-reveal card sheet">
              <p className="helix-reveal-text">
                The term is:{' '}
                <strong>
                  <Md>{currentCard.term}</Md>
                </strong>
              </p>
              <p className="meta">{isRepair ? 'This mutation stays in the strand.' : 'It will come back once later in the round.'}</p>
              <div className="card-foot">
                <button type="button" className="btn btn-primary" onClick={continueAfterReveal} autoFocus>
                  Continue
                </button>
              </div>
            </div>
          ) : (
            <form className="helix-form" onSubmit={submit}>
              <label className="sr-only" htmlFor="helix-term-input">
                Type the term
              </label>
              <input
                id="helix-term-input"
                ref={inputRef}
                className="text-input helix-input"
                type="text"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
                placeholder="Type the term, then press Enter"
                aria-label="Type the term"
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="go"
              />
              <span className="helix-form-actions">
                <button type="submit" className="btn btn-primary">
                  Check
                </button>
                <button type="button" className="btn btn-outline" disabled={hintsUsed >= hintsMax} onClick={takeHint}>
                  Hint{hintsUsed > 0 ? ` (${hintsUsed})` : ''}
                </button>
                <button type="button" className="btn btn-outline" onClick={() => currentCard && missAnswer(currentCard, true)}>
                  Show me
                </button>
              </span>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}


import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { StudyCard } from '../../core/facts';
import type { ReviewOutcome } from '../../core/review';
import {
  BLOCKS_ROUND,
  BOARD_COLS,
  BOARD_ROWS,
  LINE_SCORES,
  buildQuestions,
  dropPiece,
  emptyBoard,
  filledCells,
  gameEligible,
  landingRow,
  nextPiece,
  type Board,
  type GameQuestion,
  type Piece
} from '../games';
import { fromField, moveFocus, useCalmMode } from '../gameShared';
import Md from './Md';

type Props = {
  cards: readonly StudyCard[];
  /** Best score for this set, shown on the intro and done screens. */
  best: number | null;
  /** Called once per miss, for spaced review. Correct answers earn pieces and points but do not move review boxes: recognition in a game. */
  onAnswered?: (cardId: string, outcome: ReviewOutcome) => void;
  /** Called once when a game finishes, with the final score. */
  onFinish?: (score: number) => void;
  /** Called once when a game finishes, for the progress history. */
  onRoundDone?: (round: { correct: number; total: number; missed: string[] }) => void;
  /** Injected for tests; defaults to Math.random. */
  random?: () => number;
  /** Start in calm mode (no drop animation). Defaults to the system setting. */
  reducedMotion?: boolean;
  /** How long the wrong-answer feedback stays before the next question. */
  feedbackMs?: number;
};

/** Points for a right answer, before any line bonuses. */
const ANSWER_POINTS = 10;

type Sub = 'asking' | 'placing' | 'feedback';

/**
 * Blocks: a right answer earns a piece; choose a column and drop it. Full
 * rows clear and score. There is no per-question timer — the puzzle is the
 * placement — so a miss is a wrong pick, and it feeds Review like every
 * other mode. Pairs are on the client by design (SEC-1: game mode).
 */
export default function Blocks({
  cards,
  best,
  onAnswered,
  onFinish,
  onRoundDone,
  random = Math.random,
  reducedMotion,
  feedbackMs = 800
}: Props) {
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [questions, setQuestions] = useState<GameQuestion[]>([]);
  const [index, setIndex] = useState(0);
  const [sub, setSub] = useState<Sub>('asking');
  const [board, setBoard] = useState<Board>(() => emptyBoard());
  const [earned, setEarned] = useState<Piece | null>(null);
  const [ghostCol, setGhostCol] = useState(3);
  const [paused, setPaused] = useState(false);
  const [score, setScore] = useState(0);
  const [lines, setLines] = useState(0);
  const [cue, setCue] = useState('');
  const [wrongId, setWrongId] = useState<string | null>(null);
  const [justPlaced, setJustPlaced] = useState<ReadonlySet<string>>(new Set());
  const [final, setFinal] = useState<{ score: number; correct: number; total: number; lines: number; record: boolean; toppedOut: boolean } | null>(null);
  const [calm, toggleCalm] = useCalmMode(reducedMotion);

  const tally = useRef({ score: 0, correct: 0, missed: [] as string[], lines: 0, answered: 0 });
  const bestRef = useRef(best);
  bestRef.current = best;
  const optionsRef = useRef<HTMLDivElement>(null);
  const columnsRef = useRef<HTMLDivElement>(null);

  const question = questions[index];

  const finish = useCallback(
    (toppedOut: boolean) => {
      const t = tally.current;
      setFinal({ score: t.score, correct: t.correct, total: t.answered, lines: t.lines, record: t.score > (bestRef.current ?? -1), toppedOut });
      setPhase('done');
      onFinish?.(t.score);
      onRoundDone?.({ correct: t.correct, total: t.answered, missed: [...t.missed] });
    },
    [onFinish, onRoundDone]
  );

  const nextButtonRef = useRef<HTMLButtonElement>(null);
  const nextQuestion = useCallback(() => {
    if (index + 1 >= questions.length) {
      finish(false);
      return;
    }
    if (sub === 'feedback') setCue('');
    setWrongId(null);
    setEarned(null);
    setSub('asking');
    setIndex(index + 1);
  }, [index, questions.length, finish, sub]);

  const start = useCallback(() => {
    const dealt = buildQuestions(cards, random, BLOCKS_ROUND);
    if (dealt.length < 4) return;
    tally.current = { score: 0, correct: 0, missed: [], lines: 0, answered: 0 };
    setQuestions(dealt);
    setIndex(0);
    setBoard(emptyBoard());
    setEarned(null);
    setGhostCol(3);
    setScore(0);
    setLines(0);
    setCue('');
    setWrongId(null);
    setJustPlaced(new Set());
    setFinal(null);
    setSub('asking');
    setPaused(false);
    setPhase('playing');
  }, [cards, random]);

  const exit = () => {
    setPaused(false);
    setFinal(null);
    setPhase('ready');
  };

  const answer = (optionIndex: number) => {
    if (phase !== 'playing' || paused || sub !== 'asking' || !question) return;
    const option = question.options[optionIndex];
    if (!option) return;
    tally.current.answered += 1;
    if (option.cardId === question.cardId) {
      tally.current.correct += 1;
      tally.current.score += ANSWER_POINTS;
      setScore(tally.current.score);
      const pieceShape = nextPiece(random);
      setEarned(pieceShape);
      setJustPlaced(new Set());
      setGhostCol(Math.min(3, BOARD_COLS - pieceShape.width));
      setCue('Right — a piece is yours. Choose a column to drop it in.');
      setSub('placing');
      return;
    }
    tally.current.missed.push(question.cardId);
    onAnswered?.(question.cardId, 'missed');
    setWrongId(option.cardId);
    setCue(`Not that one. The answer was: ${question.options.find((o) => o.cardId === question.cardId)?.text ?? ''}`);
    setSub('feedback');
  };

  const drop = (col: number) => {
    if (phase !== 'playing' || paused || sub !== 'placing' || !earned) return;
    const result = dropPiece(board, earned, col);
    if (!result.placed) {
      setCue(`No room for that piece in column ${col + 1} — the game is over.`);
      finish(true);
      return;
    }
    tally.current.lines += result.cleared;
    tally.current.score += LINE_SCORES[Math.min(result.cleared, LINE_SCORES.length - 1)] ?? 0;
    setBoard(result.board);
    setLines(tally.current.lines);
    setScore(tally.current.score);
    setJustPlaced(new Set(result.placedCells.map(([x, y]) => `${x},${y}`)));
    setCue(result.cleared > 0 ? `Line${result.cleared > 1 ? 's' : ''} cleared. +${LINE_SCORES[Math.min(result.cleared, LINE_SCORES.length - 1)]} points.` : 'Piece placed.');
    setEarned(null);
    nextQuestion();
  };

  /* Wrong-answer feedback, then the next question. */
  useEffect(() => {
    if (phase !== 'playing' || sub !== 'feedback' || paused || calm) return;
    const timer = setTimeout(nextQuestion, feedbackMs);
    return () => clearTimeout(timer);
  }, [phase, sub, paused, nextQuestion, feedbackMs, calm]);

  /* Focus follows the phase: answers, then the drop columns. */
  useEffect(() => {
    if (phase !== 'playing' || paused) return;
    if (sub === 'feedback' && calm) nextButtonRef.current?.focus();
    if (sub === 'asking') optionsRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
    if (sub === 'placing') columnsRef.current?.querySelector<HTMLButtonElement>(`button[data-col="${ghostCol}"]`)?.focus();
    // Arrow presses move focus within the column group themselves; ghostCol is
    // absent here so aiming cannot steal focus from the game-bar controls.
  }, [phase, sub, paused, index, calm]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (fromField(event) || phase !== 'playing' || paused) return;
    // As in Arcade, P and 1-4 work from anywhere in the game, game bar included.
    if (event.key === 'p' || event.key === 'P') {
      setPaused(true);
      return;
    }
    if (sub === 'placing') {
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const maxCol = earned ? BOARD_COLS - earned.width : BOARD_COLS - 1;
        const next = Math.max(0, Math.min(maxCol, ghostCol + (event.key === 'ArrowRight' ? 1 : -1)));
        setGhostCol(next);
        // When the key came from the column group, focus travels with the aim.
        // Outside it (for example on Pause), aiming does not steal focus.
        if (columnsRef.current?.contains(document.activeElement)) {
          columnsRef.current.querySelector<HTMLButtonElement>(`button[data-col="${next}"]`)?.focus();
        }
        return;
      }
      if (event.key === 'Enter') {
        const columnTarget = (event.target as HTMLElement)?.closest<HTMLElement>('.blocks-column-btn');
        const inColumns = Boolean(columnTarget && columnsRef.current?.contains(columnTarget));
        if (inColumns || !(event.target as HTMLElement)?.closest('button')) {
          event.preventDefault();
          const focusedCol = inColumns ? Number(columnTarget?.dataset.col) : NaN;
          const aim = earned ? Math.min(ghostCol, BOARD_COLS - earned.width) : ghostCol;
          drop(Number.isInteger(focusedCol) ? focusedCol : aim);
          return;
        }
      }
      moveFocus(event, columnsRef.current);
      return;
    }
    moveFocus(event, optionsRef.current);
    if (sub !== 'asking') return;
    const pickIndex = ['1', '2', '3', '4'].indexOf(event.key);
    if (pickIndex >= 0) answer(pickIndex);
  };

  if (!gameEligible(cards)) {
    return (
      <section className="card sheet" aria-label="Blocks">
        <p className="meta">Blocks needs at least four cards with different terms and definitions.</p>
      </section>
    );
  }

  if (phase === 'ready' || phase === 'done') {
    return (
      <section className={`game-intro card sheet${calm ? ' is-calm' : ''}`} aria-label="Blocks">
        {final ? (
          <>
            <p className="display-num" role="status">
              {final.score}
            </p>
            <h3 className="card-title">
              {final.record ? 'New best score.' : `Best: ${best ?? final.score}`}
            </h3>
            <p className="meta">
              {final.correct} of {final.total} right · {final.lines} line{final.lines === 1 ? '' : 's'} cleared
              {final.total - final.correct > 0 && ` · ${final.total - final.correct} missed — they are in Review tomorrow.`}
              {final.toppedOut ? ' · the piece could not fit where you dropped it.' : ''}
            </p>
          </>
        ) : (
          <>
            <h3 className="card-title">
              How to play
            </h3>
            <p className="meta">
              Answer a card right to earn a piece, then choose a column to drop it in. Fill a row to clear it and score. A wrong answer earns nothing and sends the card to Review.
              {best !== null && <> Best: {best}.</>}
            </p>
          </>
        )}
        <div className="card-foot">
          <button type="button" className="btn btn-primary" onClick={start} autoFocus={Boolean(final)}>
            {final ? 'Play again' : 'Start game'}
          </button>
          <button type="button" className="btn btn-outline" aria-pressed={calm} onClick={toggleCalm}>
            Calm mode{calm ? ': on' : ': off'}
          </button>
        </div>
      </section>
    );
  }

  const aimCol = earned ? Math.min(ghostCol, BOARD_COLS - earned.width) : ghostCol;
  const ghostRow = earned && sub === 'placing' ? landingRow(board, earned, aimCol) : -1;
  const ghostCells = new Set(
    earned && ghostRow >= 0 ? earned.cells.map(([x, y]) => `${aimCol + x},${ghostRow + y}`) : []
  );

  return (
    <section className={`game blocks${calm ? ' is-calm' : ''}`} aria-label="Blocks" onKeyDown={onKeyDown}>
      <div className="game-bar">
        <span className="display-num game-score" aria-label={`Score ${score}`}>
          {score}
        </span>
        <span className="meta">
          Card {index + 1} / {questions.length} · {lines} line{lines === 1 ? '' : 's'}
        </span>
        <span className="game-bar-actions">
          <button type="button" className="btn btn-outline btn-sm" aria-pressed={paused} onClick={() => setPaused(true)} disabled={paused}>
            Pause
          </button>
          <button type="button" className="btn btn-outline btn-sm" aria-pressed={calm} onClick={toggleCalm}>
            Calm mode{calm ? ': on' : ': off'}
          </button>
          <button type="button" className="btn btn-outline btn-sm" onClick={exit}>
            Exit
          </button>
        </span>
      </div>

      <p className="game-prompt-text">
        Which definition matches <strong><Md>{question?.prompt ?? ''}</Md></strong>?
      </p>
      <p className="meta game-seconds" aria-hidden="true">
        keys <kbd>1</kbd>–<kbd>4</kbd> answer · <kbd>←</kbd><kbd>→</kbd> aim the piece, <kbd>Enter</kbd> drops it, <kbd>P</kbd> pauses
      </p>
      {cue && (
        <p className={`game-feedback${sub === 'feedback' ? ' is-wrong' : ''}`} role="status">
          {cue}
        </p>
      )}

      {paused ? (
        <div className="game-paused card sheet">
          <h3 className="card-title">Paused</h3>
          <p className="meta">Nothing changes while you are away, and nothing more is recorded.</p>
          <div className="card-foot">
            <button type="button" className="btn btn-primary" onClick={() => setPaused(false)} autoFocus>
              Resume
            </button>
            <button type="button" className="btn btn-outline" onClick={exit}>
              Exit game
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="blocks-stage">
            <div
              className="blocks-board"
              role="img"
              aria-label={`Block board, ${filledCells(board)} of ${BOARD_COLS * BOARD_ROWS} cells filled. ${lines} lines cleared.`}
            >
              {board.map((row, y) =>
                row.map((cell, x) => {
                  const key = `${x},${y}`;
                  return (
                    <span
                      key={key}
                      className={[
                        'blocks-cell',
                        cell !== null ? `tone-${cell}` : '',
                        ghostCells.has(key) ? 'is-ghost' : '',
                        justPlaced.has(key) ? 'is-just-placed' : ''
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-hidden="true"
                    />
                  );
                })
              )}
            </div>
            {sub === 'placing' && earned && (
              <div className="blocks-next">
                <span className="field-label">Piece earned</span>
                <span className="blocks-piece-preview" style={{ gridTemplateColumns: `repeat(${earned.width}, 18px)` }} role="img" aria-label="Piece you earned">
                  {Array.from({ length: earned.height }, (_, y) =>
                    Array.from({ length: earned.width }, (_, x) => (
                      <span key={`${x},${y}`} className={`blocks-cell blocks-mini${earned.cells.some(([cx, cy]) => cx === x && cy === y) ? `tone-${earned.tone}` : ''}`} aria-hidden="true" />
                    ))
                  )}
                </span>
                <span className="meta">Choose a column.</span>
              </div>
            )}
          </div>

          {sub === 'placing' ? (
            <div className="blocks-columns" ref={columnsRef} role="group" aria-label="Drop columns">
              {Array.from({ length: BOARD_COLS }, (_, col) => (
                <button
                  key={col}
                  type="button"
                  className={`blocks-column-btn${col === aimCol ? ' is-aimed' : ''}`}
                  data-col={col}
                  aria-label={`Drop piece in column ${col + 1}`}
                  aria-pressed={col === aimCol}
                  onClick={() => drop(col)}
                >
                  {col + 1}
                </button>
              ))}
            </div>
          ) : (
            <div className="game-options" ref={optionsRef}>
              {question?.options.map((option, i) => {
                const isAnswer = option.cardId === question.cardId;
                const className = [
                  'game-option',
                  sub === 'feedback' && isAnswer ? 'is-correct' : '',
                  sub === 'feedback' && wrongId === option.cardId ? 'is-wrong' : ''
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <button
                    key={option.cardId}
                    type="button"
                    className={className}
                    disabled={sub === 'feedback'}
                    aria-label={`Answer ${i + 1}: ${option.text.replace(/[*_`$]/g, '')}`}
                    onClick={() => answer(i)}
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
          {calm && sub === 'feedback' && (
            <div className="card-foot">
              <button type="button" ref={nextButtonRef} className="btn btn-primary" onClick={nextQuestion}>Next</button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

import { useRef, type Ref } from 'react';
import { useBurst } from '../motion';
import { LETTERS } from '../quizShuffle';
import type { Quiz, QuizQuestion } from '../quizzes';
import RichText from './RichText';

export type MissedQuestion = {
  /** Its number in the saved quiz. */
  qi: number;
  q: QuizQuestion;
  /** The order its choices were shown in. */
  perm: readonly number[];
  /** The place picked, in that order; undefined when it was left out. */
  picked: number | undefined;
};

type Props = {
  headingRef: Ref<HTMLHeadingElement>;
  correct: number;
  total: number;
  /** The whole quiz, not a retry of the missed ones. */
  full: boolean;
  best: Quiz['best'];
  missed: readonly MissedQuestion[];
  onRetryMissed: () => void;
  onRetryAll: () => void;
  onDone: () => void;
};

/** A finished sitting: the score and what to do next, then each miss with every choice it had. */
export default function QuizResults({ headingRef, correct, total, full, best, missed, onRetryMissed, onRetryAll, onDone }: Props) {
  const beaten = full && best !== null && best.correct / best.total > correct / total;
  const perfect = missed.length === 0;
  const box = useRef<HTMLDivElement>(null);
  useBurst(perfect, box, '.quiz-score', 18);
  // The fewer there are, the larger they are set: together they fill the window.
  const size = missed.length > 4 ? '' : missed.length > 2 ? ' is-some' : ' is-few';
  return (
    <div className={`quiz-results play-done${size}`} ref={box}>
      {/* With misses to show, the score and buttons share one line above them. */}
      <div className={perfect ? 'quiz-hello' : 'quiz-result-head'}>
        <h3 className="quiz-score play-title" tabIndex={-1} ref={headingRef} role="status">
          <span className="sr-only">You got </span>
          {correct} of {total}
          <span className="sr-only"> ({total ? Math.round((correct / total) * 100) : 0}%)</span>
        </h3>
        {perfect && <p className="play-how">Everything right. Nice work.</p>}
        {beaten && (
          <p className="play-how">
            Best so far: {best.correct} of {best.total}
          </p>
        )}
        {!full && <p className="play-how is-small">Missed questions only — this score was not saved; answers still update spaced review.</p>}
        <div className="quiz-hello-actions">
          {!perfect && (
            <button type="button" className="btn quiz-ready" onClick={onRetryMissed}>
              Retry {missed.length} missed
            </button>
          )}
          <button type="button" className={`btn ${perfect ? 'quiz-ready' : 'quiz-settings-button'}`} onClick={onRetryAll}>
            Retry all
          </button>
          <button type="button" className="btn quiz-settings-button" onClick={onDone}>
            Done
          </button>
        </div>
      </div>
      {!perfect && (
        <div className="play-sheet">
          <h4 className="sr-only">What you missed</h4>
          <ul className="quiz-missed">
            {missed.map(({ qi, q, perm, picked }) => (
              <li key={qi}>
                <div className="quiz-missed-prompt">
                  <RichText>{q.prompt}</RichText>
                </div>
                {picked === undefined && <p className="meta">You didn’t answer this one.</p>}
                <ol className="quiz-missed-choices">
                  {perm.map((orig, p) => {
                    const right = orig === q.answer;
                    const yours = p === picked;
                    return (
                      <li key={p} className={right ? 'is-right' : yours ? 'is-wrong' : undefined}>
                        <span className="quiz-missed-key" aria-hidden="true">
                          {LETTERS[p]}
                        </span>
                        <span className="quiz-choice-text">
                          <RichText inline>{q.choices[orig] as string}</RichText>
                        </span>
                        {(right || yours) && <span className="quiz-choice-mark">{right ? '✓ Right answer' : '✕ Your answer'}</span>}
                      </li>
                    );
                  })}
                </ol>
                {q.why && (
                  <div className="quiz-missed-why">
                    <RichText>{q.why}</RichText>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

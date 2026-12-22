import { forwardRef } from 'react';
import type { GradeResponse } from '../../core/types';

type ScorePanelProps = {
  grade: GradeResponse;
  retryingCount: number;
  onRetryIncorrect: () => void;
};

/** The checked blanks in one row: the mark, what is left to get right, and trying those again. */
const ScorePanel = forwardRef<HTMLElement, ScorePanelProps>(function ScorePanel({ grade, retryingCount, onRetryIncorrect }, ref) {
  const { correct, incorrect, unanswered, total, ratio } = grade.score;
  const missed = incorrect + unanswered;
  const left = [incorrect > 0 && `${incorrect} wrong`, unanswered > 0 && `${unanswered} empty`].filter(Boolean).join(' · ');

  return (
    <section ref={ref} tabIndex={-1} className="score-panel" aria-labelledby="score-heading">
      <p className="score-percent" aria-hidden="true">
        {Math.round(ratio * 100)}%
      </p>
      <div className="score-text">
        <h2 id="score-heading">
          {correct} of {total} correct
        </h2>
        {retryingCount > 0 ? <p role="status">Type the missed ones again.</p> : <p>{left || 'Every blank right.'}</p>}
      </div>
      {missed > 0 && retryingCount === 0 && (
        <button type="button" className="btn play-main" onClick={onRetryIncorrect}>
          Retry {missed} <span className="score-word">missed</span>
        </button>
      )}
    </section>
  );
});

export default ScorePanel;

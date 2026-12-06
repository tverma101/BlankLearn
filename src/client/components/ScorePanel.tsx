import { forwardRef } from 'react';
import type { GradeResponse } from '../../core/types';

export function scoreMessage(ratio: number, correct: number, total: number): string {
  if (total === 0) return 'No blanks were graded yet.';
  if (ratio >= 1) return 'Perfect recall — every blank right.';
  if (ratio >= 0.8) return 'Strong work. Review the few misses below.';
  if (ratio >= 0.5) return 'Good progress. Retry the incorrect blanks to lock them in.';
  if (correct === 0) return 'A tough round — study the expected answers, then retry the incorrect blanks.';
  return 'Keep going. Retry the incorrect blanks while the answers are fresh.';
}

type ScorePanelProps = {
  grade: GradeResponse;
  retryingCount: number;
  onRetryIncorrect: () => void;
  onRetryAll: () => void;
};

const ScorePanel = forwardRef<HTMLElement, ScorePanelProps>(function ScorePanel(
  { grade, retryingCount, onRetryIncorrect, onRetryAll },
  ref
) {
  const { correct, incorrect, unanswered, total, ratio } = grade.score;
  const percent = Math.round(ratio * 100);
  const missed = incorrect + unanswered;

  return (
    <section ref={ref} tabIndex={-1} className="score-panel" aria-labelledby="score-heading">
      <div className="score-main">
        <p className="score-percent" aria-hidden="true">
          {percent}
          <span>%</span>
        </p>
        <div>
          <h2 id="score-heading">
            {correct} of {total} correct
          </h2>
          <p className="score-message">{scoreMessage(ratio, correct, total)}</p>
          <p className="score-counts">
            <span className="count correct">{correct} correct</span>
            <span className="count incorrect">{incorrect} incorrect</span>
            <span className="count unanswered">{unanswered} unanswered</span>
          </p>
          {retryingCount > 0 && (
            <p className="score-retry-note" role="status">
              Retrying {retryingCount} missed {retryingCount === 1 ? 'blank' : 'blanks'} — correct answers are locked in.
            </p>
          )}
        </div>
      </div>
      <div
        className="score-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={correct}
        aria-label={`Score: ${correct} of ${total} correct`}
      >
        <div className="score-bar-fill" style={{ width: `${Math.min(100, Math.max(0, ratio * 100))}%` }} />
      </div>
      {(missed > 0 || retryingCount > 0) && (
        <div className="score-actions">
          {missed > 0 && retryingCount === 0 && (
            <button type="button" className="btn btn-primary" onClick={onRetryIncorrect}>
              Retry incorrect ({missed})
            </button>
          )}
          <button type="button" className="btn btn-ghost-light" onClick={onRetryAll}>
            Reset answers
          </button>
        </div>
      )}
    </section>
  );
});

export default ScorePanel;

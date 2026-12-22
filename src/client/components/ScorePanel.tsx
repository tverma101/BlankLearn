import { forwardRef } from 'react';
import type { GradeResponse } from '../../core/types';

/** The checked blanks in the bar under them: the mark, and what is left to get right. */
const ScorePanel = forwardRef<HTMLElement, { grade: GradeResponse; retrying: boolean }>(function ScorePanel({ grade, retrying }, ref) {
  const { correct, incorrect, unanswered, total, ratio } = grade.score;
  const left = [incorrect > 0 && `${incorrect} wrong`, unanswered > 0 && `${unanswered} empty`].filter(Boolean).join(' · ');

  return (
    <section ref={ref} tabIndex={-1} className="score-panel" aria-labelledby="score-heading">
      <h2 id="score-heading" className="sr-only">
        {correct} of {total} correct
      </h2>
      <span className="score-percent" aria-hidden="true">
        {Math.round(ratio * 100)}%
      </span>
      {retrying ? <span role="status">Type the missed ones again.</span> : <span>{left || 'Every blank right.'}</span>}
    </section>
  );
});

export default ScorePanel;

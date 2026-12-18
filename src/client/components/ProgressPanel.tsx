import { useState } from 'react';
import type { StudyCard } from '../../core/facts';
import { planExam } from '../../core/exam-plan';
import type { FsrsState } from '../../core/fsrs';
import { DEFAULT_EXAM_CAPACITY, MAX_EXAM_CAPACITY, PAST_EXAM_DATE_MESSAGE, activeExamDate, examDay, todayInputValue, type ExamSettings } from '../exam';
import { formatDay, summarize } from '../progress';
import type { AttemptMode, SetProgress } from '../studyStore';
import Md from './Md';

type Props = {
  progress: SetProgress;
  cards: readonly StudyCard[];
  day: number;
  onReview?: () => void;
  /** Effective set/folder exam settings. Null in the change clears one field. */
  exam?: ExamSettings & { inheritedFrom?: string };
  onExamChange?: (change: { examDate?: string | null; examCapacity?: number | null }) => void;
};

const MODE_LABEL: Record<AttemptMode, string> = { notes: 'Blanks', learn: 'Learn', test: 'Test', review: 'Review', recall: 'Recall', arcade: 'Arcade', blocks: 'Blocks', bonds: 'Bond Lab', crossword: 'Crossword', helix: 'Helix', truefalse: 'True or false', assemble: 'Assemble' };

/** PRD-4: what is due, what is memorized (top review box), recent accuracy and the cards missed most. All derived from stored attempts. */
export default function ProgressPanel({ progress, cards, day, onReview, exam, onExamChange }: Props) {
  const s = summarize(progress, cards, day);
  const pct = cards.length ? Math.round((s.mastered / cards.length) * 100) : 0;
  const examCapacity = exam?.examCapacity ?? DEFAULT_EXAM_CAPACITY;
  const targetDay = examDay(exam?.examDate);
  const states: FsrsState[] = cards.map(
    (card) =>
      progress.review[card.id]?.fsrs ?? {
        stability: 0,
        difficulty: 0,
        due: day,
        lastReview: null,
        reviews: 0,
        lapses: 0
      }
  );
  // While the capacity field is being edited it shows the typed text, not the
  // saved value: clearing it drops this set's own capacity (so the folder's
  // applies), and snapping straight back to that number would append the next
  // keystroke to it instead of starting a new number.
  const [examDateError, setExamDateError] = useState(false);
  const [capacityEditing, setCapacityEditing] = useState(false);
  const [capacityText, setCapacityText] = useState('');
  const plan = targetDay === null ? null : planExam(states, { today: day, examDay: targetDay, dailyCapacity: examCapacity });
  const average = plan ? Math.ceil(plan.averageReviewsPerDay * 10) / 10 : 0;

  return (
    <section className="progress-panel" aria-labelledby="progress-heading">
      <div className="pickup-headrow">
        <h3 id="progress-heading" className="pickup-head">
          Progress
        </h3>
        {onReview && s.due > 0 && (
          <button type="button" className="btn btn-link" onClick={onReview}>
            Review {s.due} due
          </button>
        )}
      </div>
      <div className="rule" aria-hidden="true" />
      <dl className="progress-stats">
        <div>
          <dt>Due today</dt>
          <dd>{s.due}</dd>
        </div>
        <div>
          <dt>Memorized</dt>
          <dd>
            {s.mastered} <span className="meta">/ {cards.length}</span>
          </dd>
        </div>
        <div>
          <dt>Studied</dt>
          <dd>
            {s.tracked} <span className="meta">/ {cards.length}</span>
          </dd>
        </div>
        <div>
          <dt>Next review</dt>
          <dd>{s.due > 0 ? 'now' : s.nextDue === null ? '—' : formatDay(s.nextDue, day)}</dd>
        </div>
      </dl>
      <div
        className="meter"
        role="progressbar"
        aria-label="Cards memorized"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <div className="meter-fill" style={{ width: `${pct}%` }} />
      </div>

      {onExamChange && (
        <div className="exam-plan">
          <div className="exam-controls">
            <label>
              Exam date
              <input
                className="text-input"
                type="date"
                min={todayInputValue()}
                value={exam?.examDate ?? ''}
                aria-invalid={examDateError || undefined}
                onChange={(event) => {
                  const value = event.target.value;
                  const invalid = !!value && !activeExamDate(value);
                  setExamDateError(invalid);
                  if (!invalid) onExamChange({ examDate: value || null });
                }}
              />
            </label>
            <label>
              Reviews/day
              <input
                className="text-input"
                type="number"
                min={1}
                max={MAX_EXAM_CAPACITY}
                value={capacityEditing ? capacityText : examCapacity}
                onFocus={() => {
                  setCapacityEditing(true);
                  setCapacityText(String(examCapacity));
                }}
                onBlur={() => setCapacityEditing(false)}
                onChange={(event) => {
                  setCapacityText(event.target.value);
                  // Emptying the field drops this set's own capacity so the folder's applies again.
                  if (event.target.value === '') return onExamChange({ examCapacity: null });
                  const capacity = Number(event.target.value);
                  if (Number.isInteger(capacity) && capacity >= 1 && capacity <= MAX_EXAM_CAPACITY) {
                    onExamChange({ examCapacity: capacity });
                  }
                }}
              />
            </label>
          </div>
          {examDateError && <p className="field-error" role="alert">{PAST_EXAM_DATE_MESSAGE}</p>}
          {exam?.inheritedFrom && <p className="meta">Exam date inherited from {exam.inheritedFrom}; changing it here overrides it for this set.</p>}
          {exam?.examDate && plan && (
            <p className={plan.achievable ? 'meta exam-ok' : 'exam-warn'} role="status">
              {plan.days === 0
                ? plan.unscheduledReviews
                  ? `Exam day has arrived; ${plan.unscheduledReviews} reviews are already due.`
                  : 'Exam day has arrived; nothing is due.'
                : plan.reviews === 0
                  ? 'Nothing is scheduled before the exam.'
                  : `${average}/day average · peak ${plan.requiredDailyCapacity}/day · ${
                      plan.achievable ? `achievable at ${examCapacity}/day` : `not achievable at ${examCapacity}/day`
                    }`}
            </p>
          )}
        </div>
      )}

      {s.recent.length > 0 ? (
        <figure className="history">
          <figcaption className="field-label">Recent scores, oldest first</figcaption>
          <ol className="history-bars">
            {s.recent.map((r, i) => (
              <li key={`${r.at}-${i}`} title={`${MODE_LABEL[r.mode]} ${r.percent}% · ${new Date(r.at).toLocaleDateString()}`}>
                <span className="history-bar" style={{ ['--h' as string]: `${Math.max(4, r.percent)}%` }} aria-hidden="true" />
                <span className="sr-only">
                  {MODE_LABEL[r.mode]} {r.percent}%
                </span>
              </li>
            ))}
          </ol>
        </figure>
      ) : (
        <p className="meta">No graded sittings yet. Scores from blanks, learn, tests and review show up here.</p>
      )}

      {s.mostMissed.length > 0 && (
        <div className="missed-list">
          <p className="field-label">Missed most</p>
          <ul className="lead-list">
            {s.mostMissed.map(({ card, count }) => (
              <li key={card.id} className="lead">
                <span className="lead-title">
                  <Md>{card.term}</Md>
                </span>
                <span className="lead-dots" aria-hidden="true" />
                <span className="meta">
                  {count} {count === 1 ? 'miss' : 'misses'}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

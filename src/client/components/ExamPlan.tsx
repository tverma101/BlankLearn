import { useEffect, useState } from 'react';
import type { StudyCard } from '../../core/facts';
import { planExam } from '../../core/exam-plan';
import type { FsrsState } from '../../core/fsrs';
import { DEFAULT_EXAM_CAPACITY, MAX_EXAM_CAPACITY, PAST_EXAM_DATE_MESSAGE, activeExamDate, examDay, todayInputValue, type ExamSettings } from '../exam';
import type { SetProgress } from '../studyStore';

type Props = {
  id: string;
  progress: SetProgress;
  cards: readonly StudyCard[];
  day: number;
  /** Whether the date and pace are out to be changed; put away, only a plan that cannot be met shows. */
  open: boolean;
  /** Effective set/folder exam settings. Null in the change clears one field. */
  exam?: ExamSettings & { inheritedFrom?: string };
  onExamChange: (change: { examDate?: string | null; examCapacity?: number | null }) => void;
};

/** A set's exam date and daily pace, opened from the link beside what is being studied, with the plan they make. */
export default function ExamPlan({ id, progress, cards, day, open, exam, onExamChange }: Props) {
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
  useEffect(() => {
    if (!open) setExamDateError(false);
  }, [open]);
  const plan = targetDay === null ? null : planExam(states, { today: day, examDay: targetDay, dailyCapacity: examCapacity });
  const average = plan ? Math.ceil(plan.averageReviewsPerDay * 10) / 10 : 0;

  return (
    <>
      {open && (
        <div id={id} className="exam-plan" role="group" aria-label="Exam plan">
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
        </div>
      )}
      {/* A plan that cannot be met says so even with the form put away. */}
      {plan && (open || !plan.achievable) && (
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
    </>
  );
}

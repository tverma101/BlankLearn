import type { StudyCard } from '../../core/facts';
import { planExam } from '../../core/exam-plan';
import type { FsrsState } from '../../core/fsrs';
import { DEFAULT_EXAM_CAPACITY, examDay, type ExamSettings } from '../exam';
import type { SetProgress } from '../studyStore';
import ExamForm from './ExamForm';

type Props = {
  id: string;
  progress: SetProgress;
  cards: readonly StudyCard[];
  day: number;
  /** Whether the date and pace are out to be changed; put away, only a plan that cannot be met shows. */
  open: boolean;
  /** Effective set/folder exam settings. Null in the change clears one field. */
  exam?: ExamSettings & { inheritedFrom?: string; own?: boolean };
  onExamChange: (change: { examDate?: string | null; examCapacity?: number | null }) => void;
  onDone: () => void;
};

/** A set's exam date and daily pace, opened from the link beside what is being studied, with the plan they make. */
export default function ExamPlan({ id, progress, cards, day, open, exam, onExamChange, onDone }: Props) {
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
  const plan = targetDay === null ? null : planExam(states, { today: day, examDay: targetDay, dailyCapacity: examCapacity });

  return (
    <>
      {open && (
        <ExamForm id={id} label="Exam date" color="c-violet" examDate={exam?.examDate} examCapacity={exam?.examCapacity} inheritedFrom={exam?.inheritedFrom} own={exam?.own} onChange={onExamChange} onDone={onDone} />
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
              : plan.achievable
                ? `${examCapacity} a day is enough.`
                : `${examCapacity} a day is not enough. The busiest day needs ${plan.requiredDailyCapacity}.`}
        </p>
      )}
    </>
  );
}

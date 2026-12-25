import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useMediaQuery } from '../appShared';
import { DEFAULT_EXAM_CAPACITY, MAX_EXAM_CAPACITY, activeExamDate, examDay, todayInputValue, type ExamSettings } from '../exam';
import { NumberChoice } from './Choice';
import NavIcon from './NavIcon';
import '../styles/exam.css';

type Props = ExamSettings & {
  id: string;
  /** Names the calendar: "Exam date". */
  label: string;
  /** The c-* colour of what the exam is for. */
  color: string;
  /** The folder whose date this set follows. */
  inheritedFrom?: string;
  /** The date was set here, so it can be removed here. */
  own?: boolean;
  onChange: (change: { examDate?: string | null; examCapacity?: number | null }) => void;
  /** A day was picked, the exam removed or the sheet closed, so the form can be put away. */
  onDone: () => void;
  /** What the plan comes to, said under the form. */
  children?: ReactNode;
};

const PACES = [10, 20, 30, 50];
/** Weeks on show, and how many the arrows move by: one week stays, to keep your place. */
const WEEKS = 5;
const STEP = 4;

const dateOf = (value: string) => new Date(`${value}T00:00`);
const plusDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const say = (date: Date, options: Intl.DateTimeFormatOptions) => date.toLocaleDateString(undefined, options);

/** The day a week starts on where the learner is, 0 for Sunday, which is also the answer when the browser cannot say. */
function firstWeekday(): number {
  try {
    const locale = new Intl.Locale(new Intl.DateTimeFormat().resolvedOptions().locale) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
    return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 7) % 7;
  } catch {
    return 0;
  }
}

/**
 * An exam's day and pace: how long is left, a calendar that starts this week, and how many reviews to do a day.
 * On a phone it is a sheet over the page, so nothing on the page moves.
 */
export default function ExamForm({ id, label, color, examDate, examCapacity = DEFAULT_EXAM_CAPACITY, inheritedFrom, own, onChange, onDone, children }: Props) {
  const today = todayInputValue();
  const active = activeExamDate(examDate, today);
  const now = dateOf(today);
  const start = plusDays(now, -((now.getDay() - firstWeekday() + 7) % 7));
  const daysFromStart = (value: string) => (examDay(value) ?? 0) - (examDay(todayInputValue(start)) ?? 0);
  const pageOf = (value: string) => {
    const week = Math.floor(daysFromStart(value) / 7);
    return week < WEEKS ? 0 : Math.floor(week / STEP);
  };
  const [page, setPage] = useState(() => (active ? pageOf(active) : 0));
  /** The one day Tab stops at; the arrow keys move it. */
  const [cursor, setCursor] = useState(active ?? today);
  const moved = useRef(false);
  const grid = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    grid.current?.querySelector<HTMLElement>(`[data-day="${cursor}"]`)?.focus();
  }, [cursor]);

  const phone = useMediaQuery('(max-width: 640px)');
  const sheet = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    if (!phone || !sheet.current || sheet.current.open) return;
    sheet.current.showModal();
    grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true });
  }, [phone]);
  const done = () => {
    // While the sheet is open the page behind cannot take the focus.
    sheet.current?.close();
    onDone();
  };

  const first = plusDays(start, page * STEP * 7);
  const days = Array.from({ length: WEEKS * 7 }, (_, i) => plusDays(first, i));
  const last = days[days.length - 1]!;
  const values = days.map((day) => todayInputValue(day));
  const stop = values.includes(cursor) ? cursor : values.find((value) => value >= today);
  const left = active ? examDay(active)! - examDay(today)! : null;
  const sameYear = first.getFullYear() === last.getFullYear();
  const months =
    sameYear && first.getMonth() === last.getMonth()
      ? say(first, { month: 'long', year: 'numeric' })
      : `${say(first, sameYear ? { month: 'short' } : { month: 'short', year: 'numeric' })} – ${say(last, { month: 'short', year: 'numeric' })}`;

  const onKeyDown = (event: KeyboardEvent) => {
    const from = (event.target as HTMLElement).dataset.day;
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7, PageUp: -28, PageDown: 28 }[event.key];
    if (!from || by === undefined) return;
    event.preventDefault();
    const wanted = todayInputValue(plusDays(dateOf(from), by));
    const next = wanted < today ? today : wanted;
    if (next === from) return;
    moved.current = true;
    if (!values.includes(next)) setPage(pageOf(next));
    setCursor(next);
  };

  const name = label === 'Exam date' ? 'Exam plan' : 'Folder exam plan';
  const form = (
    <div id={id} className={`exam-form ${color}`} role="group" aria-label={name}>
      <div className="exam-left" aria-live="polite">
        {active ? (
          <p>
            {left === 0 ? (
              <strong className="is-word">Today</strong>
            ) : (
              <>
                <strong>{left}</strong> {left === 1 ? 'day left' : 'days left'}
              </>
            )}
          </p>
        ) : (
          <p>
            <strong className="is-word">{examDate ? 'Exam passed' : 'Pick your exam day'}</strong>
          </p>
        )}
        <div className="exam-when">
          {examDate && <p>{say(dateOf(examDate), { weekday: 'short', month: 'short', day: 'numeric' })}</p>}
          {inheritedFrom && <p>From {inheritedFrom}</p>}
          {own && (
            <button
              type="button"
              onClick={() => {
                onChange({ examDate: null, examCapacity: null });
                done();
              }}
            >
              Remove exam
            </button>
          )}
        </div>
      </div>
      <div className="exam-pick">
        <div className="exam-months">
          <button type="button" aria-label="Earlier weeks" disabled={page === 0} onClick={() => setPage(page - 1)}>
            <NavIcon name="arrow" />
          </button>
          <span aria-live="polite">{months}</span>
          <button type="button" aria-label="Later weeks" onClick={() => setPage(page + 1)}>
            <NavIcon name="arrow" />
          </button>
        </div>
        <div ref={grid} className="exam-days" role="group" aria-label={label} onKeyDown={onKeyDown}>
          {days.slice(0, 7).map((day) => (
            <span key={day.getDay()} aria-hidden="true">
              {say(day, { weekday: 'narrow' })}
            </span>
          ))}
          {days.map((day, i) => {
            const value = values[i]!;
            const kind = `${value === active ? ' is-exam' : active && value >= today && value < active ? ' is-before' : ''}${value === today ? ' is-today' : ''}`;
            return (
              <button
                key={value}
                type="button"
                className={`exam-day${kind}`}
                data-day={value}
                tabIndex={value === stop ? 0 : -1}
                disabled={value < today}
                aria-label={say(day, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
                aria-pressed={value === active}
                aria-current={value === today ? 'date' : undefined}
                onClick={() => {
                  onChange({ examDate: value });
                  done();
                }}
              >
                {day.getDate()}
              </button>
            );
          })}
        </div>
        <div className="exam-pace">
          <span aria-hidden="true">Reviews a day</span>
          <NumberChoice name={`${id}-pace`} label="Reviews a day" value={examCapacity} presets={PACES} min={1} max={MAX_EXAM_CAPACITY} onChange={(pace) => onChange({ examCapacity: pace })} />
        </div>
      </div>
    </div>
  );
  if (!phone)
    return (
      <>
        {form}
        {children}
      </>
    );
  return (
    <dialog
      ref={sheet}
      className="exam-sheet"
      aria-label={name}
      onClick={(event) => event.target === event.currentTarget && done()}
      onCancel={(event) => {
        event.preventDefault();
        done();
      }}
      onKeyDown={(event) => {
        // The page behind has its own use for Escape.
        if (event.key === 'Escape') event.stopPropagation();
      }}
    >
      <div className="exam-sheet-body">
        {form}
        {children}
        <button type="button" className={`exam-close ${color}`} aria-label="Close" onClick={done}>
          ×
        </button>
      </div>
    </dialog>
  );
}

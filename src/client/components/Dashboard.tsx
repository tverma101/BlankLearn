import { useMemo, useState } from 'react';
import { snapshotSet, summarizeActivity } from '../activity';
import { REPO_URL, STAR_ASK_AFTER_DAYS, markStarAskDone, starAskDone } from '../starAsk';
import { loadProgress } from '../studyStore';
import type { Attempt } from '../studyStore';
import { quizSittings, type Quiz } from '../quizzes';
import EmptyState from './EmptyState';
import PixelBar from './PixelBar';
import '../styles/tiles.css';
import '../styles/progress.css';

export type DashboardSet = { id: string; title: string };

type Props = {
  sets: readonly DashboardSet[];
  day: number;
  dailyGoal: number;
  /** Due missed quiz questions (#281), counted in "Due now" alongside cards. */
  quizDue?: number;
  /** Quizzes, so their finished sittings count as activity (#359). */
  quizzes?: readonly Quiz[];
  onStudySet: (id: string) => void;
  onReview: () => void;
  onNewSet: () => void;
  onSettings: () => void;
};

const WEEKDAY = (day: number) =>
  new Date(day * 86_400_000).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

/** Study tracking across every set: today's goal, the streak over four weeks, what is due, this week's accuracy, and each set's standing. */
export default function Dashboard({ sets, day, dailyGoal, quizDue = 0, quizzes = [], onStudySet, onReview, onNewSet, onSettings }: Props) {
  // Read once per render of this screen; storage is the source of truth.
  const progress = useMemo(() => sets.map((s) => [s, loadProgress(s.id)] as const), [sets]);
  // Finished quiz sittings count as activity too: a learner with only quizzes
  // has done real work, and each sitting is counted once.
  const quizActivity = useMemo(() => {
    const out: Attempt[] = [];
    for (const quiz of quizzes) {
      for (const score of quizSittings(quiz)) {
        out.push({ at: score.at, mode: 'test', correct: score.correct, total: score.total, missed: [] });
      }
    }
    return out;
  }, [quizzes]);
  const activity = summarizeActivity(
    [...progress.flatMap(([, p]) => p.attempts), ...quizActivity],
    day
  );
  const rows = progress.map(([s, p]) => snapshotSet(s.id, s.title, p, day));
  const totalDue = rows.reduce((n, r) => n + r.due, 0) + quizDue;
  const sorted = [...rows].sort((a, b) => b.due - a.due || (b.lastStudied ?? 0) - (a.lastStudied ?? 0));
  // Asked once, only after real use, and never again whichever way the learner answers.
  const [starAsked, setStarAsked] = useState(starAskDone);
  const closeStarAsk = () => {
    markStarAskDone();
    setStarAsked(true);
  };

  return (
    <section className="dashboard" aria-labelledby="dashboard-heading">
      <h2 id="dashboard-heading" className="page-title">
        Progress
      </h2>

      {sets.length === 0 && quizActivity.length === 0 ? (
        <EmptyState
          icon="dashboard"
          title="Nothing to track yet"
          actions={
            <button type="button" className="btn btn-primary" onClick={onNewSet}>
              Make a set
            </button>
          }
        >
          Your streak and each set's progress show up here once you start studying.
        </EmptyState>
      ) : (
        <>
          <dl className="prog-tiles">
            <div className="prog-tile c-lime">
              <dt>Today</dt>
              <dd className="prog-big">
                {activity.todayAnswers}
                {dailyGoal > 0 && <small>/{dailyGoal}</small>}
              </dd>
              {dailyGoal > 0 && (
                <dd className="prog-squares">
                  <div
                    role="progressbar"
                    aria-label="Daily goal"
                    aria-valuemin={0}
                    aria-valuemax={dailyGoal}
                    aria-valuenow={Math.min(activity.todayAnswers, dailyGoal)}
                  >
                    <PixelBar part={activity.todayAnswers / dailyGoal} />
                  </div>
                </dd>
              )}
              <dd className="prog-act">
                <button type="button" onClick={onSettings}>
                  {dailyGoal > 0 ? 'Change goal' : 'Set a goal'}
                </button>
              </dd>
            </div>
            <div className="prog-tile c-violet">
              <dt>Streak</dt>
              <dd className="prog-big">
                {activity.streak}
                <small>{activity.streak === 1 ? 'day' : 'days'}</small>
              </dd>
              <dd className="prog-weeks">
                <span className="sr-only">Studied on {activity.activeDays} of the last 28 days</span>
                <span aria-hidden="true">
                  {activity.days.map((d) => (
                    <i
                      key={d.day}
                      className={`${d.sittings ? 'is-lit' : ''}${d.day === day ? ' is-today' : ''}`}
                      title={`${WEEKDAY(d.day)}: ${d.answers} ${d.answers === 1 ? 'answer' : 'answers'}`}
                    />
                  ))}
                </span>
              </dd>
            </div>
            <div className="prog-tile c-coral">
              <dt>Due</dt>
              <dd className="prog-big">{totalDue}</dd>
              <dd className="prog-act">
                {totalDue > 0 ? (
                  <button type="button" className="is-main" onClick={onReview}>
                    Review
                  </button>
                ) : (
                  'All caught up'
                )}
              </dd>
            </div>
            <div className="prog-tile c-sky">
              <dt>Right this week</dt>
              <dd className="prog-big">
                {activity.weekAccuracy === null ? (
                  '–'
                ) : (
                  <>
                    {activity.weekAccuracy}
                    <small>%</small>
                  </>
                )}
              </dd>
              {activity.weekAccuracy !== null && (
                <dd className="prog-squares">
                  <PixelBar part={activity.weekAccuracy / 100} />
                </dd>
              )}
              <dd className="prog-act">{activity.weekAnswers === 1 ? '1 answer' : `${activity.weekAnswers} answers`}</dd>
            </div>
          </dl>

          {rows.length > 0 && (
            <section aria-labelledby="sets-heading">
              <h3 id="sets-heading" className="prog-sets-title">
                Memorized
              </h3>
              <ul className="prog-sets">
                {sorted.map((r) => (
                  <li key={r.id}>
                    <button type="button" className="c-mint" onClick={() => onStudySet(r.id)}>
                      <span className="prog-set-name">{r.title}</span>
                      {r.due > 0 && <span className="prog-set-due">{r.due} due</span>}
                      {r.cards ? (
                        <>
                          <PixelBar part={r.memorized / r.cards} />
                          <span className="prog-set-count">
                            {r.memorized} of {r.cards}
                          </span>
                        </>
                      ) : (
                        <span className="prog-set-count is-new">Not studied yet</span>
                      )}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {!starAsked && activity.activeDays >= STAR_ASK_AFTER_DAYS && (
            <aside className="notice star-ask" aria-label="Support BlankLearn">
              <span>
                Finding BlankLearn useful? It's free and open source, and a star on GitHub helps other students find it.{' '}
                <a href={REPO_URL} target="_blank" rel="noreferrer noopener" onClick={closeStarAsk}>
                  Star on GitHub
                </a>
              </span>
              <button type="button" className="notice-dismiss" onClick={closeStarAsk} aria-label="No thanks, don't ask again">
                ×
              </button>
            </aside>
          )}
        </>
      )}
    </section>
  );
}

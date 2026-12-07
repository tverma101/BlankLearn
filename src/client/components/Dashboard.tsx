import { useMemo } from 'react';
import { snapshotSet, suggestNext, summarizeActivity, type DayActivity } from '../activity';
import { loadProgress } from '../studyStore';
import EmptyState from './EmptyState';
import HoverCard, { SetPeek } from './HoverCard';
import ProgressRing from './ProgressRing';
import type { Mode } from './StudySet';

export type DashboardSet = { id: string; title: string };

type Props = {
  sets: readonly DashboardSet[];
  day: number;
  dailyGoal: number;
  onOpenSet: (id: string) => void;
  onOpenMode: (id: string, mode: Mode) => void;
  onReview: () => void;
  onNewSet: () => void;
  onSettings: () => void;
};

const WEEKDAY = (day: number) =>
  new Date(day * 86_400_000).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });

function level(day: DayActivity, goal: number): 0 | 1 | 2 | 3 | 4 {
  if (!day.sittings) return 0;
  const share = day.answers / goal;
  return share >= 1 ? 4 : share >= 0.5 ? 3 : share >= 0.2 ? 2 : 1;
}

function ago(at: number | null, now = Date.now()): string {
  if (at === null) return '—';
  const days = Math.floor((now - at) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days}d ago`;
}

/** Study tracking across every set: today's goal, streak, a four-week calendar, what to do next and each set's standing. */
export default function Dashboard({ sets, day, dailyGoal, onOpenSet, onOpenMode, onReview, onNewSet, onSettings }: Props) {
  // Read once per render of this screen; storage is the source of truth.
  const progress = useMemo(() => sets.map((s) => [s, loadProgress(s.id)] as const), [sets]);
  const activity = summarizeActivity(
    progress.flatMap(([, p]) => p.attempts),
    day
  );
  const rows = progress.map(([s, p]) => snapshotSet(s.id, s.title, p, day));
  const totalDue = rows.reduce((n, r) => n + r.due, 0);
  const memorized = rows.reduce((n, r) => n + r.memorized, 0);
  const totalCards = rows.reduce((n, r) => n + (r.cards ?? 0), 0);
  const goalPct = Math.min(100, Math.round((activity.todayAnswers / dailyGoal) * 100));
  const suggestions = suggestNext(rows, totalDue);
  const sorted = [...rows].sort((a, b) => b.due - a.due || (b.lastStudied ?? 0) - (a.lastStudied ?? 0));

  return (
    <section className="dashboard" aria-labelledby="dashboard-heading">
      <div className="page-head-row">
        <h2 id="dashboard-heading" className="page-title">
          dashboard
        </h2>
        <div className="page-tools">
          {totalDue > 0 && (
            <button type="button" className="btn btn-link is-strong" onClick={onReview}>
              Review {totalDue} due
            </button>
          )}
          <button type="button" className="btn btn-link" onClick={onNewSet}>
            New set
          </button>
        </div>
      </div>

      {sets.length === 0 ? (
        <EmptyState
          icon="dashboard"
          title="Nothing to track yet"
          actions={
            <button type="button" className="btn btn-primary" onClick={onNewSet}>
              Make a set
            </button>
          }
        >
          Your daily goal, streak and each set's progress show up here once you start studying.
        </EmptyState>
      ) : (
        <>
          <dl className="progress-stats dash-stats">
            <div>
              <dt>today</dt>
              <dd>
                {activity.todayAnswers} <span className="meta">/ {dailyGoal}</span>
              </dd>
            </div>
            <div>
              <dt>streak</dt>
              <dd>
                {activity.streak} <span className="meta">{activity.streak === 1 ? 'day' : 'days'}</span>
              </dd>
            </div>
            <div>
              <dt>due now</dt>
              <dd>{totalDue}</dd>
            </div>
            <div>
              <dt>memorized</dt>
              <dd>
                {memorized} <span className="meta">/ {totalCards}</span>
              </dd>
            </div>
            <div>
              <dt>7-day accuracy</dt>
              <dd>{activity.weekAccuracy === null ? '—' : `${activity.weekAccuracy}%`}</dd>
            </div>
          </dl>
          <div
            className="meter"
            role="progressbar"
            aria-label="Daily goal"
            aria-valuemin={0}
            aria-valuemax={dailyGoal}
            aria-valuenow={Math.min(activity.todayAnswers, dailyGoal)}
          >
            <div className={`meter-fill${goalPct >= 100 ? ' is-done' : ''}`} style={{ width: `${goalPct}%` }} />
          </div>
          <p className="meta dash-goal">
            {goalPct >= 100 ? 'Daily goal met. ' : `${dailyGoal - activity.todayAnswers} more checked answers to meet today's goal. `}
            <button type="button" className="btn btn-link" onClick={onSettings}>
              Change goal
            </button>
          </p>

          <div className="dash-grid">
            <figure className="dash-block">
              <figcaption className="pickup-headrow">
                <span className="pickup-head">last 4 weeks</span>
                <span className="meta">
                  {activity.activeDays} study {activity.activeDays === 1 ? 'day' : 'days'} · best streak {activity.bestStreak}
                </span>
              </figcaption>
              <div className="rule" aria-hidden="true" />
              <ol className="heat" aria-label={`Studied on ${activity.activeDays} of the last 28 days`}>
                {activity.days.map((d) => (
                  <li
                    key={d.day}
                    className={`heat-cell l${level(d, dailyGoal)}${d.day === day ? ' is-today' : ''}`}
                    title={`${WEEKDAY(d.day)}: ${d.answers} ${d.answers === 1 ? 'answer' : 'answers'}`}
                  >
                    <span className="sr-only">
                      {WEEKDAY(d.day)}: {d.answers} answers
                    </span>
                  </li>
                ))}
              </ol>
              <p className="meta heat-legend" aria-hidden="true">
                less <span className="heat-cell l1" /> <span className="heat-cell l2" /> <span className="heat-cell l3" />{' '}
                <span className="heat-cell l4" /> goal
              </p>
            </figure>

            <section className="dash-block" aria-labelledby="next-heading">
              <h3 id="next-heading" className="pickup-head">
                up next
              </h3>
              <div className="rule" aria-hidden="true" />
              {suggestions.length === 0 ? (
                <p className="meta">All caught up. Nothing due and no weak sets.</p>
              ) : (
                <ul className="lead-list">
                  {suggestions.map((s) => (
                    <li key={s.text}>
                      <button
                        type="button"
                        className="lead"
                        onClick={() => (s.kind === 'review' ? onReview() : s.kind === 'new' ? onNewSet() : s.setId && onOpenSet(s.setId))}
                      >
                        <span className="lead-title">{s.text}</span>
                        <span className="lead-dots" aria-hidden="true" />
                        <span className="lead-go" aria-hidden="true">
                          go
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {rows.length > 0 && (
            <section className="dash-block" aria-labelledby="sets-heading">
              <h3 id="sets-heading" className="pickup-head">
                sets
              </h3>
              <div className="rule" aria-hidden="true" />
              <div className="table-scroll">
                <table className="dash-table">
                  <thead>
                    <tr>
                      <th scope="col">set</th>
                      <th scope="col">memorized</th>
                      <th scope="col">due</th>
                      <th scope="col">recent</th>
                      <th scope="col">studied</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.map((r) => (
                      <tr key={r.id}>
                        <th scope="row">
                          <HoverCard
                            card={
                              <SetPeek
                                title={r.title}
                                cards={r.cards}
                                mastered={r.memorized}
                                facts={[
                                  r.due ? `${r.due} due` : 'nothing due',
                                  r.testBest === null ? null : `test best ${r.testBest}%`,
                                  r.lastStudied === null ? null : `studied ${ago(r.lastStudied)}`
                                ].filter((f): f is string => Boolean(f))}
                                onMode={(mode) => onOpenMode(r.id, mode)}
                              />
                            }
                          >
                            <button type="button" className="crumb-link dash-set" onClick={() => onOpenSet(r.id)}>
                              {r.title}
                            </button>
                          </HoverCard>
                        </th>
                        <td>
                          {r.cards === null ? (
                            '—'
                          ) : (
                            <span className="ring-cell">
                              <ProgressRing value={r.memorized} max={r.cards} />
                              {r.memorized}/{r.cards}
                            </span>
                          )}
                        </td>
                        <td className={r.due ? 'is-due' : undefined}>{r.due}</td>
                        <td>{r.recentAccuracy === null ? '—' : `${r.recentAccuracy}%`}</td>
                        <td>{ago(r.lastStudied)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
        </>
      )}
    </section>
  );
}

import type { CSSProperties } from 'react';
import { routeHash } from '../../route';
import type { StatsSpec } from '../../visuals/specs';
import { activity, forecast, mastery, shortDate, weekday, type StatsSource } from '../../visuals/stats';
import type { VisualHost } from './context';

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

type Resolved = { ok: true; sources: StatsSource[]; setTitle: string | null; today: number } | { ok: false; message: string };

/** The sets a block is about, or why it can't be shown here. */
export function resolveStats(spec: StatsSpec, host: VisualHost): Resolved {
  const data = host.data;
  if (!data) return { ok: false, message: 'Progress charts show in Ask AI, next to your saved progress.' };
  const sets = data.sets();
  const chosen = spec.setId ? sets.filter((s) => s.id === spec.setId) : sets;
  if (spec.setId && !chosen.length) return { ok: false, message: 'That set isn’t in your library any more.' };
  return {
    ok: true,
    sources: chosen.map((s) => ({ id: s.id, title: s.title, progress: data.progress(s.id) })),
    setTitle: spec.setId ? (chosen[0]?.title ?? null) : null,
    today: data.today()
  };
}

const VIEW_TITLE: Record<StatsSpec['view'], (days: number) => string> = {
  forecast: (days) => `Due over the next ${days} days`,
  mastery: () => 'How well you know the cards',
  activity: (days) => `Study over the last ${days} days`
};

/** The header for a progress view: which sets, and what it shows. */
export function statsHeading(spec: StatsSpec, setTitle: string | null): { scope: string; heading: string } {
  return { scope: setTitle ?? 'All sets', heading: VIEW_TITLE[spec.view](spec.days) };
}

function DataTable({ head, rows }: { head: string[]; rows: Array<Array<string | number>> }) {
  return (
    <div className="vis-table-wrap">
      <table className="vis-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (j === 0 ? <th key={j} scope="row">{cell}</th> : <td key={j}>{cell}</td>))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Empty({ children }: { children: string }) {
  return <p className="vis-empty">{children}</p>;
}

function ForecastView({ sources, today, days, setId, showData }: { sources: StatsSource[]; today: number; days: number; setId: string | null; showData: boolean }) {
  const f = forecast(sources, today, days);
  if (!f.total) return <Empty>Nothing is scheduled yet. Cards join spaced review once you answer them in any study mode.</Empty>;
  const max = Math.max(...f.days.map((d) => d.count), 1);
  const every = days > 16 ? 2 : 1;
  return (
    <>
      <p className="vis-summary">
        <strong>{plural(f.dueNow, 'card')} due now</strong>
        {f.overdue > 0 && <span> ({f.overdue} overdue)</span>}
        {f.busiest && f.busiest.day !== today && (
          <span>
            {' '}
            · busiest {weekday(f.busiest.day)} with {f.busiest.count}
          </span>
        )}
        <span> · {plural(f.total, 'review')} in {days} days</span>
      </p>
      {showData ? (
        <DataTable head={['Day', 'Due']} rows={f.days.map((d) => [d.day === today ? `Today (${shortDate(d.day)})` : shortDate(d.day), d.count])} />
      ) : (
        <div className="vis-bars" style={{ '--n': days } as CSSProperties} aria-hidden="true">
          {f.days.map((d, i) => (
            <div key={d.day} className="vis-col" title={`${shortDate(d.day)}: ${plural(d.count, 'card')} due`}>
              <span className="vis-count">{d.count || ''}</span>
              <span className="vis-track">
                <span className={`vis-bar${i === 0 ? ' is-today' : ''}${d.count ? '' : ' is-zero'}`} style={{ height: `${d.count ? Math.max(4, (d.count / max) * 100) : 0}%` }} />
              </span>
              <span className="vis-day">{i === 0 ? 'now' : i % every === 0 ? weekday(d.day).slice(0, 2) : ''}</span>
            </div>
          ))}
        </div>
      )}
      {f.dueNow > 0 && (
        <div className="vis-actions">
          <a className="btn btn-sm btn-paper" href={setId ? routeHash({ view: 'set', setId, mode: 'flashcards' }) : '#/review'}>
            {setId ? 'Study this set' : `Review ${f.dueNow} due now`} →
          </a>
        </div>
      )}
    </>
  );
}

const BOX_NAME = ['Box 1 · new to you', 'Box 2', 'Box 3', 'Box 4', 'Box 5 · memorized'];
const BOX_COLOR = ['var(--coral)', 'var(--amber)', 'var(--cobalt)', 'var(--violet)', 'var(--mint)'];

function MasteryView({ sources, setId, showData }: { sources: StatsSource[]; setId: string | null; showData: boolean }) {
  const m = mastery(sources);
  if (!m.total) return <Empty>No cards are tracked yet. Study a set and each card moves up a box when you get it right.</Empty>;
  const parts = [
    ...(m.unseen ? [{ name: 'Not studied yet', count: m.unseen, color: 'var(--line-strong)' }] : []),
    ...m.boxes.map((b, i) => ({ name: BOX_NAME[i] as string, count: b.count, color: BOX_COLOR[i] as string }))
  ];
  const pct = Math.round((m.memorized / m.total) * 100);
  return (
    <>
      <p className="vis-summary">
        <strong>
          {m.memorized} of {plural(m.total, 'card')} memorized
        </strong>{' '}
        ({pct}%){m.unseen > 0 && <span> · {m.unseen} not studied yet</span>}
      </p>
      {showData ? (
        <DataTable head={['Stage', 'Cards']} rows={parts.map((p) => [p.name, p.count])} />
      ) : (
        <>
          <div className="vis-stack" aria-hidden="true">
            {parts
              .filter((p) => p.count > 0)
              .map((p) => (
                <span key={p.name} title={`${p.name}: ${plural(p.count, 'card')}`} style={{ flexGrow: p.count, background: p.color }}>
                  {p.count / m.total >= 0.07 ? p.count : ''}
                </span>
              ))}
          </div>
          <div className="vis-legend" aria-hidden="true">
            {parts.map((p) => (
              <span key={p.name} className="vis-key">
                <i style={{ background: p.color }} />
                {p.name}
              </span>
            ))}
          </div>
        </>
      )}
      {setId && (
        <div className="vis-actions">
          <a className="btn btn-sm btn-outline" href={routeHash({ view: 'set', setId, mode: 'learn' })}>
            Practise in Learn →
          </a>
        </div>
      )}
    </>
  );
}

function accuracyColor(correct: number, answers: number): string {
  const share = correct / answers;
  return share >= 0.8 ? 'var(--mint)' : share >= 0.6 ? 'var(--amber)' : 'var(--coral)';
}

function ActivityView({ sources, today, days, showData }: { sources: StatsSource[]; today: number; days: number; showData: boolean }) {
  const a = activity(sources, today, days);
  if (!a.answers) return <Empty>{`No graded study in the last ${days} days. Your answers in tests, Learn, review and fill-in notes show up here.`}</Empty>;
  const max = Math.max(...a.days.map((d) => d.answers), 1);
  return (
    <>
      <p className="vis-summary">
        <strong>{a.streak ? `${plural(a.streak, 'day')} in a row` : 'No streak right now'}</strong>
        <span>
          {' '}
          · {plural(a.answers, 'answer')}
          {a.accuracy !== null && `, ${a.accuracy}% right`} · {a.activeDays} of {days} days
        </span>
      </p>
      {showData ? (
        <DataTable
          head={['Day', 'Answers', 'Right']}
          rows={a.days.filter((d) => d.answers).map((d) => [shortDate(d.day), d.answers, `${Math.round((d.correct / d.answers) * 100)}%`])}
        />
      ) : (
        <>
          <div className="vis-bars is-dense" style={{ '--n': days } as CSSProperties} aria-hidden="true">
            {a.days.map((d, i) => (
              <div
                key={d.day}
                className="vis-col"
                title={d.answers ? `${shortDate(d.day)}: ${plural(d.answers, 'answer')}, ${Math.round((d.correct / d.answers) * 100)}% right` : `${shortDate(d.day)}: no study`}
              >
                <span className="vis-track">
                  <span
                    className={`vis-bar${d.answers ? '' : ' is-zero'}`}
                    style={{ height: `${d.answers ? Math.max(4, (d.answers / max) * 100) : 0}%`, ...(d.answers ? { background: accuracyColor(d.correct, d.answers) } : {}) }}
                  />
                </span>
                <span className="vis-day">{i === a.days.length - 1 ? 'today' : i % 7 === 0 ? weekday(d.day).slice(0, 2) : ''}</span>
              </div>
            ))}
          </div>
          <div className="vis-legend" aria-hidden="true">
            <span className="vis-key">
              <i style={{ background: 'var(--mint)' }} />
              80%+ right
            </span>
            <span className="vis-key">
              <i style={{ background: 'var(--amber)' }} />
              60–79%
            </span>
            <span className="vis-key">
              <i style={{ background: 'var(--coral)' }} />
              under 60%
            </span>
          </div>
        </>
      )}
      <div className="vis-actions">
        <a className="btn btn-sm btn-outline" href="#/dashboard">
          Open dashboard →
        </a>
      </div>
    </>
  );
}

/** A progress view drawn from saved data. The AI only chose which one. */
export default function StatsView({ spec, host, showData }: { spec: StatsSpec; host: VisualHost; showData: boolean }) {
  const resolved = resolveStats(spec, host);
  if (!resolved.ok) return <Empty>{resolved.message}</Empty>;
  const { sources, today } = resolved;
  return (
    <div className="vis-stats">
      {spec.view === 'forecast' && <ForecastView sources={sources} today={today} days={spec.days} setId={spec.setId} showData={showData} />}
      {spec.view === 'mastery' && <MasteryView sources={sources} setId={spec.setId} showData={showData} />}
      {spec.view === 'activity' && <ActivityView sources={sources} today={today} days={spec.days} showData={showData} />}
    </div>
  );
}

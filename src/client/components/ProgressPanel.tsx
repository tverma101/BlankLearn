import type { StudyCard } from '../../core/facts';
import { formatDay, summarize } from '../progress';
import type { AttemptMode, SetProgress } from '../studyStore';
import Md from './Md';

type Props = {
  progress: SetProgress;
  cards: readonly StudyCard[];
  day: number;
  onReview?: () => void;
  /** Study shows the numbers at the top (stats) and the scores and misses at the bottom (detail). Both by default. */
  part?: 'stats' | 'detail';
};

const MODE_LABEL: Record<AttemptMode, string> = { notes: 'Blanks', learn: 'Learn', test: 'Test', review: 'Review', recall: 'Recall', arcade: 'Arcade', blocks: 'Blocks', bonds: 'Bond Lab', crossword: 'Crossword', helix: 'Helix', truefalse: 'True or false', assemble: 'Assemble' };

/** Fewer scores than this show no trend, only a stray block, so the chart waits for them. */
const MIN_SCORES = 3;
/** The most bars whose percentages still fit side by side on a phone. */
const MAX_SCORES = 8;

/**
 * PRD-4: what is due, what is memorized (top review box), recent accuracy and the cards missed most,
 * all derived from stored attempts. A set not studied yet has none of that to show.
 */
export default function ProgressPanel({ progress, cards, day, onReview, part }: Props) {
  const s = summarize(progress, cards, day, MAX_SCORES);
  const pct = cards.length ? Math.round((s.mastered / cards.length) * 100) : 0;
  const showScores = s.recent.length >= MIN_SCORES;
  if (!s.tracked && !s.due && !s.recent.length) return null;

  const stats = (
    <>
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
      <div className="meter" role="progressbar" aria-label="Cards memorized" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
        <div className="meter-fill" style={{ width: `${pct}%` }} />
      </div>
    </>
  );

  const detail = (
    <>
      {showScores && (
        <figure className="history">
          <figcaption className="field-label">Last {s.recent.length} scores, newest on the right</figcaption>
          <ol className="history-bars">
            {s.recent.map((r, i) => (
              <li key={`${r.at}-${i}`} title={`${MODE_LABEL[r.mode]} ${r.percent}% · ${new Date(r.at).toLocaleDateString()}`}>
                <span className="history-value" aria-hidden="true">
                  {r.percent}%
                </span>
                <span className="history-bar" style={{ ['--h' as string]: Math.max(4, r.percent) / 100 }} aria-hidden="true" />
                <span className="sr-only">
                  {MODE_LABEL[r.mode]} {r.percent}%
                </span>
              </li>
            ))}
          </ol>
        </figure>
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
    </>
  );

  // The numbers alone, as a strip under the Study title.
  if (part === 'stats') {
    return (
      <section className="progress-panel is-stats" aria-label="Progress">
        {stats}
      </section>
    );
  }
  // Scores and misses: nothing to show until there are some.
  if (part === 'detail') {
    if (!showScores && !s.mostMissed.length) return null;
    return (
      <section className="progress-panel is-detail" aria-labelledby="progress-heading">
        <h3 id="progress-heading" className="pickup-head">
          Recent progress
        </h3>
        <div className="rule" aria-hidden="true" />
        {detail}
      </section>
    );
  }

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
      {stats}
      {detail}
    </section>
  );
}

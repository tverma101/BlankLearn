import type { StudyCard } from '../../core/facts';
import { formatDay, summarize } from '../progress';
import type { AttemptMode, SetProgress } from '../studyStore';
import Md from './Md';
import PixelBar from './PixelBar';

type Props = { progress: SetProgress; cards: readonly StudyCard[]; day: number };

const MODE_LABEL: Record<AttemptMode, string> = { notes: 'Blanks', learn: 'Learn', test: 'Test', review: 'Review', recall: 'Recall', arcade: 'Arcade', blocks: 'Blocks', bonds: 'Bond Lab', crossword: 'Crossword', helix: 'Helix', truefalse: 'True or false', assemble: 'Assemble', sort: 'Sort' };

/** Fewer scores than this show no trend, only a stray block, so the chart waits for them. */
const MIN_SCORES = 3;
/** The most bars whose percentages still fit side by side on a phone. */
const MAX_SCORES = 8;

/** How much of the set is memorized, in the squares Progress uses, and when it next needs review. What is due now is on the Review button. */
export function MemorizedLine({ progress, cards, day }: Props) {
  const s = summarize(progress, cards, day);
  if (!s.tracked) return null;
  return (
    <p className="memorized-line c-mint">
      <PixelBar part={s.mastered / cards.length} />
      <strong>
        {s.mastered} of {cards.length} memorized
      </strong>
      {!s.due && s.nextDue !== null && <span className="meta">Next review {formatDay(s.nextDue, day)}</span>}
    </p>
  );
}

/** PRD-4: recent accuracy and the cards missed most, derived from stored attempts. Nothing shows until there are some. */
export default function ProgressPanel({ progress, cards, day }: Props) {
  const s = summarize(progress, cards, day, MAX_SCORES);
  const showScores = s.recent.length >= MIN_SCORES;
  if (!showScores && !s.mostMissed.length) return null;
  return (
    <section className="progress-panel is-detail" aria-labelledby="progress-heading">
      <h3 id="progress-heading" className="pickup-head">
        Recent progress
      </h3>
      <div className="rule" aria-hidden="true" />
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
    </section>
  );
}

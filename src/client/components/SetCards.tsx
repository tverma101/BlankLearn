import type { StudyCard } from '../../core/facts';
import Md from './Md';

type Props = { cards: readonly StudyCard[]; starred: readonly string[]; onToggleStar: (cardId: string) => void };

/** The set's cards as leader rows: star, term ····· definition. */
export default function SetCards({ cards, starred, onToggleStar }: Props) {
  return (
    <section className="set-cards" aria-labelledby="cards-heading">
      <div className="pickup-headrow">
        <h3 id="cards-heading" className="pickup-head">
          cards
        </h3>
        <span className="meta">{starred.length > 0 && `${starred.length} starred`}</span>
      </div>
      <div className="rule" aria-hidden="true" />
      <ul className="lead-list">
        {cards.map((card) => {
          const on = starred.includes(card.id);
          return (
            <li key={card.id} className="lead card-row">
              <button
                type="button"
                className={`star${on ? ' is-on' : ''}`}
                aria-pressed={on}
                aria-label={`Star ${card.term.replace(/\*\*/g, '')}`}
                onClick={() => onToggleStar(card.id)}
              >
                <span aria-hidden="true">{on ? '★' : '☆'}</span>
              </button>
              <span className="lead-title">
                <Md>{card.term}</Md>
              </span>
              <span className="lead-dots" aria-hidden="true" />
              <span className="card-def">
                <Md>{card.definition}</Md>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

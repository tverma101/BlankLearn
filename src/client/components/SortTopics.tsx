import { useId, useState } from 'react';
import type { StudyCard } from '../../core/facts';
import { MAX_TOPIC_CHARS, type CardTopic } from '../../core/card-topics';
import { sortGroups, topicCards } from '../sort';
import Md from './Md';

type Props = {
  cards: readonly StudyCard[];
  /** Keep these topics with the set; they replace the ones it has. */
  onSave: (topics: CardTopic[]) => void;
  /** Have the learner's AI choose the topics; absent when none is connected. */
  onAsk?: () => void;
};

/** Every term in the set with the topic it belongs to, for a set whose notes have no headings to sort by. */
export default function SortTopics({ cards, onSave, onAsk }: Props) {
  const rows = topicCards(cards);
  const [topics, setTopics] = useState<Record<string, string>>(() => Object.fromEntries(rows.map((card) => [card.id, card.topic ?? ''])));
  const listId = useId();
  const topicOf = (card: StudyCard) => (topics[card.id] ?? '').trim();
  const used = [...new Set(rows.map(topicOf).filter(Boolean))];
  const ready = sortGroups(rows.map((card) => ({ ...card, topic: topicOf(card) })), null).length > 0;
  return (
    <form
      className="sort-topics"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onSave(rows.flatMap((card) => (topicOf(card) ? [{ term: card.term, topic: topicOf(card) }] : [])));
      }}
    >
      <div className="sort-topics-head">
        <h3>Give each card a topic</h3>
        {onAsk && (
          <button type="button" className="btn btn-outline btn-sm" onClick={onAsk}>
            Fill in with AI
          </button>
        )}
      </div>
      <ul>
        {rows.map((card) => (
          <li key={card.id}>
            <label htmlFor={`${listId}-${card.id}`}>
              <Md>{card.term}</Md>
            </label>
            <input
              id={`${listId}-${card.id}`}
              className="text-input"
              list={listId}
              maxLength={MAX_TOPIC_CHARS}
              placeholder="Topic"
              autoComplete="off"
              value={topics[card.id] ?? ''}
              onChange={(event) => setTopics({ ...topics, [card.id]: event.target.value })}
            />
          </li>
        ))}
      </ul>
      {/* A topic already typed is offered for the next card. */}
      <datalist id={listId}>
        {used.map((topic) => (
          <option key={topic} value={topic} />
        ))}
      </datalist>
      <div className="sort-topics-foot">
        <button type="submit" className="btn btn-primary" disabled={!ready}>
          Save topics
        </button>
        {!ready && <span>Use 2 topics or more, with 2 cards in each.</span>}
      </div>
    </form>
  );
}

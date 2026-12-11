import { useCallback, useEffect, useMemo, useState } from 'react';
import type { StudyCard } from '../../core/facts';
import { cardContext, EXPLAIN_CARD, type OnAsk } from '../ai/ask';
import Md from './Md';

type Props = {
  cards: readonly StudyCard[];
  starred: readonly string[];
  known: readonly string[];
  learning: readonly string[];
  onSort: (cardId: string, pile: 'known' | 'learning' | null) => void;
  onToggleStar: (cardId: string) => void;
  /** Start a new pass over the deck, keeping these known and learning ids. */
  onRestart: (keepKnown: string[], keepLearning: string[]) => void;
  /** Ask the learner's AI about a card; absent when no AI is connected. */
  onAsk?: OnAsk;
  /** Shuffle ranks saved with the set, restored on open (#222); null for note order. */
  order?: Record<string, number> | null;
  onOrderChange?: (order: Record<string, number> | null) => void;
};

/** Card Markdown as it is read aloud: emphasis marks dropped, a blank spoken as "blank". */
const spoken = (md: string) =>
  md
    .replace(/(?:\\_){2,}/g, 'blank')
    .replace(/\*\*|__|`|\$/g, '')
    .replace(/\\(.)/g, '$1')
    .trim();

/**
 * One card at a time. Space flips, ← still learning, → know, S stars, Z undoes.
 * A pass goes through every unsorted card; a new pass keeps only "still learning".
 */
export default function Flashcards({ cards, starred, known, learning, onSort, onToggleStar, onRestart, onAsk, order: savedOrder, onOrderChange }: Props) {
  const [termFirst, setTermFirst] = useState(true);
  const [starredOnly, setStarredOnly] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  /** Shuffle order: a random rank per card, or null for note order. */
  const [order, setOrder] = useState<Map<string, number> | null>(() => (savedOrder ? new Map(Object.entries(savedOrder)) : null));

  const deck = useMemo(() => {
    const chosen = cards.filter((c) => !starredOnly || starred.includes(c.id));
    return order ? [...chosen].sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)) : chosen;
  }, [cards, starred, starredOnly, order]);
  // Computed outside the state updater: React may invoke updaters twice
  // (StrictMode), which would fire the parent save twice with different orders.
  const toggleShuffle = () => {
    if (order) {
      setOrder(null);
      onOrderChange?.(null);
      return;
    }
    const next = new Map(cards.map((c) => [c.id, Math.random()]));
    setOrder(next);
    onOrderChange?.(Object.fromEntries(next));
  };
  const sorted = new Set([...known, ...learning]);
  const remaining = deck.filter((c) => !sorted.has(c.id));
  const card = remaining[0];
  const done = deck.length - remaining.length;
  // Restarting a pass (e.g. a starred-only deck) must not clear the piles
  // of cards outside the deck, so the parent is told exactly which known
  // and learning ids to keep: the deck's sorts go, the rest stay.
  const deckIds = new Set(deck.map((c) => c.id));
  const outsideDeck = (ids: readonly string[]) => ids.filter((id) => !deckIds.has(id));
  const restartPass = () => {
    setHistory([]);
    onRestart(outsideDeck(known), outsideDeck(learning));
  };

  useEffect(() => setFlipped(false), [card?.id]);

  const sort = useCallback(
    (pile: 'known' | 'learning') => {
      if (!card) return;
      setHistory((h) => [...h, card.id]);
      onSort(card.id, pile);
    },
    [card, onSort]
  );
  const undo = useCallback(() => {
    const last = history[history.length - 1];
    if (!last) return;
    setHistory((h) => h.slice(0, -1));
    onSort(last, null);
  }, [history, onSort]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select')) return;
      if (event.key === ' ' && !target?.closest('button')) {
        event.preventDefault();
        setFlipped((f) => !f);
      } else if (event.key === 'ArrowLeft') sort('learning');
      else if (event.key === 'ArrowRight') sort('known');
      else if (event.key.toLowerCase() === 's' && card) onToggleStar(card.id);
      else if (event.key.toLowerCase() === 'z') undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sort, undo, card, onToggleStar]);

  const learningInDeck = deck.filter((c) => learning.includes(c.id)).length;
  const knownInDeck = deck.filter((c) => known.includes(c.id)).length;
  // A cloze card's term is the answer to its sentence, so it always opens on the
  // sentence: showing the answer first would give it away (#113).
  const front = card && (termFirst && card.kind !== 'cloze' ? 'term' : 'definition');
  const showing = card && ((front === 'term') !== flipped ? 'term' : 'definition');
  const tag = (side: 'term' | 'definition', kind: StudyCard['kind']) =>
    side === 'term' ? (kind === 'cloze' ? 'answer' : 'term') : kind === 'cloze' ? 'sentence' : 'definition';

  return (
    <section className="flash" aria-label="Flashcards">
      <div className="page-tools">
        <button
          type="button"
          className="btn btn-link"
          onClick={() => setTermFirst((t) => !t)}
          aria-pressed={!termFirst}
          title="Fill-in-the-blank cards always start on the sentence."
        >
          {termFirst ? 'Front: term' : 'Front: definition'}
        </button>
        <button type="button" className="btn btn-link" onClick={toggleShuffle} aria-pressed={order !== null}>
          {order ? 'Shuffled' : 'In order'}
        </button>
        {/* Disabled with no starred card left to show, but never while on: it must stay clickable to switch back to all cards. */}
        <button
          type="button"
          className="btn btn-link"
          onClick={() => setStarredOnly((s) => !s)}
          aria-pressed={starredOnly}
          disabled={!starredOnly && !cards.some((c) => starred.includes(c.id))}
        >
          {starredOnly ? 'Starred only' : 'All cards'}
        </button>
        <button
          type="button"
          className="btn btn-link"
          onClick={restartPass}
          disabled={done === 0}
        >
          Restart
        </button>
        {onAsk && card && (
          <button type="button" className="btn btn-link" onClick={() => onAsk(EXPLAIN_CARD, cardContext(card))}>
            Explain this card
          </button>
        )}
        <span className="meta flash-count" aria-live="polite">
          {Math.min(done + 1, deck.length)} / {deck.length}
        </span>
      </div>

      {card && showing ? (
        <>
          <div className="flash-wrap">
            <span className="flash-tag">{tag(showing, card.kind)}</span>
            <button
              type="button"
              className={`flash-star star${starred.includes(card.id) ? ' is-on' : ''}`}
              aria-pressed={starred.includes(card.id)}
              aria-label="Star this card"
              onClick={() => onToggleStar(card.id)}
            >
              <span aria-hidden="true">{starred.includes(card.id) ? '★' : '☆'}</span> s
            </button>
            <button type="button" className="flash-card" onClick={() => setFlipped((f) => !f)} aria-label={flipped ? 'Show front' : 'Flip card'}>
              <span key={`${card.id}:${showing}`} className={`flash-face ${showing === 'term' ? 'flash-front' : 'flash-back'}`}>
                <Md>{showing === 'term' ? card.term : card.definition}</Md>
                {flipped &&
                  card.context &&
                  ((showing === 'definition' && card.kind === 'definition' && card.context !== card.definition) ||
                    (showing === 'term' && card.kind === 'cloze')) && (
                    <span className="flash-context">
                      <Md>{card.context}</Md>
                    </span>
                  )}
              </span>
            </button>
            {/* The flip button is labelled by its action, so the side showing is read out here: each new card, and its back on flip (PRD-6). */}
            <p className="sr-only" aria-live="polite" data-testid="flash-announce">
              {`${tag(showing, card.kind)}: ${spoken(showing === 'term' ? card.term : card.definition)}`}
            </p>
          </div>
          <div className="meter flash-meter" aria-hidden="true">
            <div className="meter-fill" style={{ width: `${deck.length ? (done / deck.length) * 100 : 0}%` }} />
          </div>
          <div className="flash-sort">
            <button type="button" className="btn flash-left" onClick={() => sort('learning')}>
              <span>← Still learning</span>
              <span>{learningInDeck}</span>
            </button>
            <button type="button" className="btn flash-right" onClick={() => sort('known')}>
              <span>Know →</span>
              <span>{knownInDeck}</span>
            </button>
          </div>
          <p className="meta flash-keys">
            <kbd>space</kbd> flip · <kbd>←</kbd> <kbd>→</kbd> sort · <kbd>s</kbd> star · <kbd>z</kbd> undo
          </p>
        </>
      ) : (
        <div className="flash-done card sheet" role="status">
          <h3 className="card-title">
            {deck.length === 0 ? 'No starred cards.' : `Pass done: ${knownInDeck} known, ${learningInDeck} still learning.`}
          </h3>
          <div className="btn-row">
            {learningInDeck > 0 && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setHistory([]);
                  onRestart([...outsideDeck(known), ...deck.filter((c) => known.includes(c.id)).map((c) => c.id)], outsideDeck(learning));
                }}
              >
                Study the {learningInDeck} still learning
              </button>
            )}
            <button
              type="button"
              className="btn btn-link"
              onClick={restartPass}
            >
              Restart all
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

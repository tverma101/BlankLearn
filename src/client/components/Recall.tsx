import { useId, useMemo, useState } from 'react';
import type { StudyCard } from '../../core/facts';
import { checkRecall, type RecallResult } from '../../core/recall';
import { RECALL_FEEDBACK, recallContext, type OnAsk } from '../ai/ask';
import Md from './Md';

type Props = {
  title: string;
  cards: readonly StudyCard[];
  /** Best share of terms recalled so far, as a percentage; null before the first check. */
  best: number | null;
  onChecked: (result: RecallResult) => void;
  /** Put the missed cards in flashcards' "still learning" pile and open flashcards. */
  onStudyMissed: (cardIds: string[]) => void;
  /** Ask the learner's AI to check the write-up; absent when no AI is connected. */
  onAsk?: OnAsk;
};

const wordCount = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * Free recall: write everything you remember without looking, then see which
 * of the set's terms you mentioned and which you left out. Checked in the
 * browser (core/recall.ts); the text is never sent to the server.
 */
export default function Recall({ title, cards, best, onChecked, onStudyMissed, onAsk }: Props) {
  const [text, setText] = useState('');
  const [result, setResult] = useState<RecallResult | null>(null);
  const inputId = useId();
  const byId = useMemo(() => new Map(cards.map((c) => [c.id, c])), [cards]);

  const check = () => {
    if (!text.trim()) return;
    const next = checkRecall(cards, text);
    setResult(next);
    onChecked(next);
  };
  const restart = () => {
    setText('');
    setResult(null);
  };

  if (!result) {
    return (
      <section className="recall card sheet" aria-labelledby="recall-heading">
        <h3 id="recall-heading" className="card-title">
          Write what you remember
        </h3>
        <p className="meta">
          Without looking at your notes, write down everything you remember about {title}: terms, what they mean, how they connect. Then check which of the {cards.length}{' '}
          terms you covered.
          {best !== null && <> Best so far: {best}%.</>}
        </p>
        <label className="sr-only" htmlFor={inputId}>
          Everything you remember
        </label>
        <textarea
          id={inputId}
          className="recall-input"
          value={text}
          rows={10}
          autoFocus
          spellCheck
          placeholder="Start anywhere. Lists, sentences and half-remembered words all count."
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              check();
            }
          }}
        />
        <div className="card-foot">
          <span className="meta" aria-live="polite">
            {wordCount(text)} {wordCount(text) === 1 ? 'word' : 'words'}
          </span>
          <button type="button" className="btn btn-primary" disabled={!text.trim()} onClick={check}>
            Check what I recalled
          </button>
        </div>
      </section>
    );
  }

  const total = cards.length;
  const got = result.recalled.length;
  const percent = total ? Math.round((got / total) * 100) : 0;
  const missedCards = result.missed.map((id) => byId.get(id)).filter((c): c is StudyCard => Boolean(c));

  return (
    <section className="recall card sheet" aria-labelledby="recall-heading">
      <p className="display-num" role="status">
        {got} / {total}
      </p>
      <h3 id="recall-heading" className="card-title">
        {got === total ? 'You recalled every term.' : `You recalled ${percent}% of the terms.`}
      </h3>
      {got > 0 && (
        <>
          <h4 className="recall-label">Recalled</h4>
          <ul className="recall-hits">
            {result.recalled.map((id) => (
              <li key={id}>
                <Md>{byId.get(id)?.term ?? ''}</Md>
              </li>
            ))}
          </ul>
        </>
      )}
      {missedCards.length > 0 && (
        <>
          <h4 className="recall-label">Left out</h4>
          <ul className="learn-missed recall-missed">
            {missedCards.map((c) => (
              <li key={c.id}>
                <strong>
                  <Md>{c.term}</Md>
                </strong>{' '}
                · <Md>{c.definition}</Md>
              </li>
            ))}
          </ul>
        </>
      )}
      <details className="recall-own">
        <summary>What you wrote</summary>
        <p className="recall-text">{text}</p>
      </details>
      <div className="card-foot">
        <div className="btn-row">
          {missedCards.length > 0 && (
            <button type="button" className="btn btn-primary" autoFocus onClick={() => onStudyMissed(missedCards.map((c) => c.id))}>
              Study the {missedCards.length} left out
            </button>
          )}
          <button type="button" className="btn btn-link" autoFocus={missedCards.length === 0} onClick={restart}>
            Start over
          </button>
        </div>
        {onAsk && (
          <button type="button" className="btn btn-link" onClick={() => onAsk(RECALL_FEEDBACK, recallContext(text))}>
            Ask AI to check it
          </button>
        )}
      </div>
    </section>
  );
}

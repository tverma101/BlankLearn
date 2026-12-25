/**
 * What a share link opens: a read-only preview of the shared item, with a
 * copy into the visitor's own library (always under a new id) and, for sets,
 * a way straight into studying. The payload was checked by share.ts; the
 * text renders through the same Markdown and slide views as the library,
 * never as raw HTML.
 */
import { extractCards } from '../../core/card-extraction';
import { applyCardEdits } from '../../core/card-model';
import { isCardOnlyNotes } from '../cardNotes';
import { useMemo, useState } from 'react';
import { deckSource } from '../decks';
import { noteTitle } from '../notes';
import { titleFromMarkdown } from '../recent';
import { decodeSharePayload, saveSharedItem, SHARE_KIND_LABEL, sharedItemHasMedia, type SharedItem, type SharedSet } from '../share';
import { steadyPerm } from '../quizShuffle';
import EmptyState from './EmptyState';
import Markdown from './Markdown';
import VisualBlock from './visuals/VisualBlock';
import '../styles/share.css';

type Props = {
  payload: string;
  /** Save a shared set under a fresh id (the app owns the sets list); returns the new id. */
  onSaveSet: (item: SharedSet) => string;
  /** Open a saved copy: a set's home, note, quiz or presentation page. */
  onOpenItem: (kind: SharedItem['kind'], id: string) => void;
  /** Study the saved copy of a set: every mode and game is on the Study page. */
  onStudySet: (id: string) => void;
  onHome: () => void;
};

const CARD_PREVIEW_LIMIT = 6;

const wordsOf = (text: string): number => text.split(/\s+/).filter(Boolean).length;

/** The preview already shows the item’s title as its heading, so a leading heading repeating it is dropped from the body copy. */
function withoutTitleHeading(text: string, title: string): string {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.trim() !== '');
  if (at < 0) return text;
  const heading = /^#{1,6}\s+(.*)$/.exec(lines[at]!.trim());
  return heading && heading[1]!.trim() === title ? lines.filter((_, i) => i !== at).join('\n') : text;
}

export default function SharedPage({ payload, onSaveSet, onOpenItem, onStudySet, onHome }: Props) {
  const decoded = useMemo(() => decodeSharePayload(payload), [payload]);
  const cardPreview = useMemo(() => {
    if (!decoded.ok || decoded.item.kind !== 'set' || !decoded.item.cardEdits) return null;
    const { sourceMarkdown, cardEdits } = decoded.item;
    return {
      cards: applyCardEdits(extractCards(sourceMarkdown), cardEdits),
      cardsOnly: isCardOnlyNotes(sourceMarkdown)
    };
  }, [decoded]);
  // The saved copy belongs to the link it was saved from: opening another
  // shared link on this page must not reuse the previous one's state (#366).
  const [saved, setSaved] = useState<{ payload: string; id: string } | null>(null);
  const savedId = saved !== null && saved.payload === payload ? saved.id : null;

  const save = (): string | null => {
    if (savedId || !decoded.ok) return savedId;
    if (decoded.item.kind === 'set') {
      const id = onSaveSet(decoded.item);
      setSaved({ payload, id });
      return id;
    }
    const item = saveSharedItem(decoded.item);
    if (!item) return null;
    setSaved({ payload, id: item.id });
    return item.id;
  };

  if (!decoded.ok) {
    return (
      <section className="shared-page" aria-label="Shared link">
        <EmptyState
          icon="search"
          title="This shared link can’t be opened"
          actions={
            <button type="button" className="btn btn-primary" onClick={onHome}>
              Go to Home
            </button>
          }
        >
          {decoded.message}
        </EmptyState>
      </section>
    );
  }

  const item = decoded.item;
  const kind = SHARE_KIND_LABEL[item.kind];
  const title =
    item.kind === 'set'
      ? titleFromMarkdown(item.sourceMarkdown)
      : item.kind === 'note'
        ? noteTitle(item)
        : item.kind === 'quiz'
          ? item.title || 'Quiz'
          : item.title || 'Presentation';
  const meta =
    item.kind === 'set'
      ? `${wordsOf(item.sourceMarkdown)} words`
      : item.kind === 'note'
        ? `${wordsOf(item.body)} words`
        : item.kind === 'quiz'
          ? `${item.questions.length} ${item.questions.length === 1 ? 'question' : 'questions'}`
          : `${item.slides.length} ${item.slides.length === 1 ? 'slide' : 'slides'}`;

  return (
    <section className="shared-page" aria-label={`Shared ${kind}: ${title}`}>
      <button type="button" className="btn btn-link" onClick={onHome}>
        <span aria-hidden="true">← </span>Home
      </button>
      <p className="quiz-kicker">Shared {kind}</p>
      <h2 className="page-title">{title}</h2>
      <p className="meta">{meta}</p>
      <p className="meta">
        Anyone with this link can see this {kind}. It isn’t stored anywhere: it arrived inside the link itself. Saving it copies
        it into {item.kind === 'note' || item.kind === 'deck' ? 'your Notes' : 'your sets and quizzes'}, under a new id.
      </p>
      {sharedItemHasMedia(item) && <p className="share-warn">The pictures in this {kind} stayed on the sender’s device: a link carries only the words.</p>}

      <div className="card sheet shared-body">
        {item.kind === 'set' && (cardPreview ? (
          <section aria-label="Flashcard preview">
            <h3>Flashcard preview</h3>
            {cardPreview.cards.length === 0 ? <p className="meta">No flashcards in this set.</p> : (
              <>
                <p className="meta">Showing {Math.min(CARD_PREVIEW_LIMIT, cardPreview.cards.length)} of {cardPreview.cards.length} flashcards. Save to study the whole set.</p>
                <dl>
                  {cardPreview.cards.slice(0, CARD_PREVIEW_LIMIT).map(({ id, term, definition }) => (
                    <div key={id}>
                      <dt>{term}</dt>
                      <dd>{definition}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
            {!cardPreview.cardsOnly && (
              <details>
                <summary>Original notes</summary>
                <p className="meta">The original notes may differ from the edited flashcards above.</p>
                <Markdown text={withoutTitleHeading(item.sourceMarkdown, title)} />
              </details>
            )}
          </section>
        ) : <Markdown text={withoutTitleHeading(item.sourceMarkdown, title)} />)}
        {item.kind === 'note' &&
          (item.body.trim() ? <Markdown text={withoutTitleHeading(item.body, title)} /> : <p className="meta">Nothing written yet.</p>)}
        {item.kind === 'quiz' && (
          <>
            <p className="meta">Answers aren’t shown here. Save the quiz to take it.</p>
            <ol className="shared-questions">
              {item.questions.map((q, i) => (
                <li key={i}>
                  <Markdown text={q.prompt} />
                  <ul className="shared-choices">
                    {steadyPerm(i, q).map((j) => (
                      <li key={j}>
                        <Markdown text={q.choices[j] as string} />
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </>
        )}
        {item.kind === 'deck' && <VisualBlock savedDeck kind="slides" source={deckSource(item)} writing={false} />}
      </div>

      <div className="shared-actions">
        <button type="button" className="btn btn-primary" disabled={savedId !== null} onClick={() => void save()}>
          {savedId ? 'Saved' : 'Save a copy'}
        </button>
        {item.kind === 'set' && (
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              const id = save();
              if (id) onStudySet(id);
            }}
          >
            Study now
          </button>
        )}
        {savedId && (
          <button type="button" className="btn btn-link" onClick={() => onOpenItem(item.kind, savedId)}>
            Open the saved copy
          </button>
        )}
        {savedId && (
          <span className="meta" role="status">
            Saved as a new copy. Nothing else you saved has changed.
          </span>
        )}
      </div>
    </section>
  );
}

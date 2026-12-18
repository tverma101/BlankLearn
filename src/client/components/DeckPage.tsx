import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { autoCapitals } from '../autoCapitals';
import { deckSource, deckStore, deckText, DECK_THEMES, type Deck } from '../decks';
import type { Theme } from '../visuals/artifacts/design';
import type { AskContext } from '../ai/ask';
import type { ToastValue } from './Toast';
import EmptyState from './EmptyState';
import FolderPicker from './FolderPicker';
import { AskMenu, MoreMenu } from './PopMenu';
import { shortfallFrom, StudyStrip } from './StudyStrip';
import { deckToCards } from '../studyNav';
import type { StudyModeId } from '../modes';
import VisualBlock from './visuals/VisualBlock';
import { VisualHostContext, type VisualHost } from './visuals/context';
import '../styles/deck.css';

/** The slide editor is its own chunk: reading a deck never pays for it. */
const DeckEditor = lazy(() => import('./DeckEditor'));
/** The share panel (and its compressor) loads only when Share link is pressed. */
const ShareLinkDialog = lazy(() => import('./ShareLink'));

type Props = {
  deckId: string;
  onBack: () => void;
  onDeleted: (deck: Deck) => void;
  onAsk?: (question: string, context?: AskContext) => void;
  /** Open Ask AI with this presentation attached and the make choices up. Always offered: without a connection the connect form shows. */
  onAskMake?: (deck: Deck) => void;
  /** Study these slides as flashcards (making or reusing the set); absent without the Study strip. */
  onStudyDeck?: (deck: Deck, mode: StudyModeId) => void;
  showToast: (t: ToastValue) => void;
  /** A deck just started blank opens already editing. */
  startEditing?: boolean;
};

const THEME_LABEL: Record<Theme, string> = {
  auto: 'Match the app',
  paper: 'Paper',
  night: 'Night',
  ocean: 'Ocean',
  sunset: 'Sunset',
  forest: 'Forest',
  mono: 'Mono'
};

/** What the AI is given about a deck: its words, one slide per block. Data, never instructions. */
const deckContext = (deck: Deck): AskContext => ({
  label: `Deck: ${deck.title}`,
  text: `My saved presentation “${deck.title}” (#/deck/${deck.id}), ${deck.slides.length} slides:\n${deck.slides
    .map((s, i) => `Slide ${i + 1}: ${[s.title, s.subtitle, ...s.points.map((p) => `- ${p}`), s.body, s.quote, s.big].filter(Boolean).join('\n')}${s.notes ? `\nSpeaker notes: ${s.notes}` : ''}`)
    .join('\n\n')}`
});

/**
 * One saved presentation: its slides (stepped, presented full screen or
 * printed by the slides view), its title, theme and folder, and a way to
 * ask the AI for a better version, which comes back as a new deck.
 */
export default function DeckPage({ deckId, onBack, onDeleted, onAsk, onAskMake, onStudyDeck, showToast, startEditing = false }: Props) {
  const decks = deckStore.useAll();
  const deck = decks.find((d) => d.id === deckId) ?? null;
  const [titleDraft, setTitleDraft] = useState(() => deckStore.get(deckId)?.title ?? '');
  const titleDirty = useRef(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(startEditing);
  const [exporting, setExporting] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const host = useMemo<VisualHost>(() => (onAsk ? { onAsk: (text) => onAsk(text) } : {}), [onAsk]);
  const source = useMemo(() => (deck ? deckSource(deck) : ''), [deck]);
  // The editor names a new deck after its first slide, and another tab may rename it.
  const storedTitle = deck?.title;
  useEffect(() => {
    if (storedTitle !== undefined && !titleDirty.current) setTitleDraft(storedTitle);
  }, [storedTitle]);

  if (!deck) {
    return (
      <section className="deck-page" aria-label="Presentation">
        <button type="button" className="btn btn-link deck-back" onClick={onBack}>
          ← Back
        </button>
        <EmptyState
          icon="set"
          title="This presentation is gone"
          actions={
            <button type="button" className="btn btn-primary" onClick={onBack}>
              Back
            </button>
          }
        >
          It may have been deleted in another tab.
        </EmptyState>
      </section>
    );
  }

  const commitTitle = (typed: string) => {
    // Compare with the stored title: a rename from another tab survives a blur of an untouched field.
    const fresh = deckStore.get(deck.id) ?? deck;
    if (!titleDirty.current) {
      setTitleDraft(fresh.title);
      return;
    }
    titleDirty.current = false;
    const title = typed.trim().slice(0, 140);
    if (title && title !== fresh.title) deckStore.change(deck.id, (d) => ({ ...d, title, updatedAt: Date.now() }));
    else setTitleDraft(fresh.title);
  };

  const remove = () => {
    const gone = deck;
    deckStore.remove(deck.id);
    showToast({ text: 'Presentation deleted.', undo: () => deckStore.put(gone) });
    onDeleted(gone);
  };

  const words = deckText(deck).split(/\s+/).filter(Boolean).length;

  const downloadPptx = () => {
    setExporting(true);
    void import('../exportPptx')
      .then(({ downloadDeckPptx }) => downloadDeckPptx(deck))
      .then(({ ok, undrawn, fileName }) =>
        showToast({
          text: !ok
            ? 'The browser blocked the download. Try again.'
            : undrawn
              ? `Downloaded “${fileName}”. ${undrawn === 1 ? 'One picture' : `${undrawn} pictures`} couldn’t be drawn, so the slide names it and its text is in the speaker notes.`
              : `Downloaded “${fileName}”.`
        })
      )
      .catch(() => showToast({ text: 'Could not make the PowerPoint file.' }))
      .finally(() => setExporting(false));
  };

  return (
    <VisualHostContext.Provider value={host}>
      <section className="deck-page" aria-label={deck.title}>
        <label className="sr-only" htmlFor="deck-title">
          Presentation title
        </label>
        <input
          id="deck-title"
          className="deck-title-input"
          value={titleDraft}
          maxLength={140}
          {...autoCapitals}
          onChange={(event) => {
            titleDirty.current = true;
            setTitleDraft(event.target.value);
          }}
          onBlur={(event) => commitTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              (event.target as HTMLInputElement).blur();
            }
          }}
        />
        <p className="deck-meta">
          <span>
            {deck.slides.length} {deck.slides.length === 1 ? 'slide' : 'slides'}
          </span>
          <span>{words} words</span>
          {deck.slides.some((s) => s.notes) && <span>Speaker notes</span>}
        </p>
        <div className="deck-settings">
          <FolderPicker label="Folder" value={deck.folderId} onChange={(id) => deckStore.change(deck.id, (d) => ({ ...d, folderId: id }))} />
          <span className="folder-picker">
            <label className="folder-picker-label" htmlFor="deck-theme">
              Slide colours
            </label>
            <select
              id="deck-theme"
              className="text-input folder-picker-select"
              value={deck.theme}
              onChange={(event) => {
                const theme = event.target.value as Theme;
                deckStore.change(deck.id, (d) => ({ ...d, theme, updatedAt: Date.now() }));
              }}
            >
              {DECK_THEMES.map((t) => (
                <option key={t} value={t}>
                  {THEME_LABEL[t]}
                </option>
              ))}
            </select>
          </span>
        </div>

        {editing ? (
          <Suspense
            fallback={
              <p className="deck-meta" aria-busy="true">
                Loading the editor…
              </p>
            }
          >
            <DeckEditor
              deck={deck}
              showToast={showToast}
              onDone={() => {
                setEditing(false);
                requestAnimationFrame(() => editButtonRef.current?.focus({ preventScroll: false }));
              }}
            />
          </Suspense>
        ) : (
          <>

            <div className="item-actions">
              <button ref={editButtonRef} type="button" className="btn btn-primary" onClick={() => setEditing(true)}>
                Edit slides
              </button>
              <button type="button" className="btn btn-outline" disabled={exporting} onClick={downloadPptx}>
                {exporting ? 'Making PowerPoint…' : 'Download PowerPoint'}
              </button>
              <AskMenu
                label="Ask AI about this presentation"
                items={[
                  ...(onAsk
                    ? [
                        {
                          id: 'improve',
                          label: 'Improve it',
                          hint: 'Saved as a new one',
                          run: () =>
                            onAsk(
                              'Review this presentation: say in a few lines what works and what to fix (clarity, order, too much text, missing visuals). Then save an improved version as a new deck with create_presentation in the same folder. Keep my original.',
                              deckContext(deck)
                            )
                        },
                        { id: 'quiz', label: 'Quiz me on it', run: () => onAsk('Quiz me on this presentation, one question at a time.', deckContext(deck)) }
                      ]
                    : []),
                  ...(onAskMake ? [{ id: 'make', label: 'Make something from it', run: () => onAskMake(deck) }] : [])
                ]}
              />
              <MoreMenu
                title={deck.title}
                groups={() => [
                  { id: 'use', items: [{ id: 'share', label: 'Share link', icon: 'link', run: () => setShareOpen(true) }] },
                  { id: 'remove', items: [{ id: 'delete', label: 'Delete presentation', icon: 'trash', danger: true, run: () => setConfirmDelete(true) }] }
                ]}
              />
            </div>
            {confirmDelete && (
              <div className="deck-danger-zone">
                <span>Delete this presentation?</span>
                <button type="button" className="btn btn-outline btn-danger" onClick={remove}>
                  Delete
                </button>
                <button type="button" className="btn btn-link" autoFocus onClick={() => setConfirmDelete(false)}>
                  Cancel
                </button>
              </div>
            )}
            {shareOpen && (
              <Suspense fallback={null}>
                <ShareLinkDialog item={{ kind: 'deck', title: deck.title, theme: deck.theme, slides: deck.slides }} onClose={() => setShareOpen(false)} />
              </Suspense>
            )}
            <div className="deck-stage">
              <VisualBlock savedDeck kind="slides" source={source} writing={false} />
            </div>

            {onStudyDeck && (
              <StudyStrip
                title="Study these slides"
                subject="these slides as flashcards"
                note="As flashcards. The first tap makes the set."
                shortfallOf={shortfallFrom(() => deckToCards(deck))}
                onOpen={(mode) => onStudyDeck(deck, mode)}
              />
            )}
          </>
        )}
      </section>
    </VisualHostContext.Provider>
  );
}

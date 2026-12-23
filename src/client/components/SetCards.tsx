import { lazy, Suspense, useRef, useState } from 'react';
import { autoCapitals } from '../autoCapitals';
import { MAX_CARDS, type StudyCard } from '../../core/facts';
import { addProblem, editProblem } from '../cardIO';
import { plainTerm as plainKey, type CardPair } from '../cardNotes';
import { printViaBrowser } from '../print';
import { mediaIdsIn, saveMedia, sweepOrphanMediaSoon } from '../media';
import ImportPanel from './ImportPanel';

// Loaded only when a card's image boxes are opened, like the lazy screens in App.
const OcclusionMaker = lazy(() => import('./OcclusionMaker'));
import Md from './Md';
import { CardsPrintSheet, PrintArea } from './PrintSheets';

type Props = {
  cards: readonly StudyCard[];
  starred: readonly string[];
  /** Learn mastery per card (0–3), for the "needs practice" order. */
  mastery?: Readonly<Record<string, number>>;
  onToggleStar: (cardId: string) => void;
  /** Change a card, or delete it with `null`. */
  onEdit: (card: StudyCard, next: CardPair | null) => void;
  onAdd: (cards: CardPair[]) => void;
  /** Undo the last delete, when there is one. */
  onUndoDelete: (() => void) | null;
  /** Export the cards; resolves to a message to show, or null on success. */
  onExport: (format: 'csv' | 'tsv' | 'json' | 'apkg') => void | Promise<string | null>;
  /** The set's title, for print headings and the .apkg deck name. */
  title?: string;
  /** How many more cards the set can take; defaults to MAX_CARDS less the cards shown. */
  room?: number;
};

const plainTerm = (s: string) => s.replace(/\*\*|__/g, '');

export type CardSort = 'notes' | 'az' | 'starred' | 'practice';
export const CARD_SORTS: ReadonlyArray<[CardSort, string]> = [
  ['notes', 'Order in notes'],
  ['az', 'A–Z'],
  ['starred', 'Starred first'],
  ['practice', 'Needs practice']
];

/** The cards in the chosen order. Ties keep the order of the notes. */
export function sortCards(
  cards: readonly StudyCard[],
  sort: CardSort,
  starred: readonly string[],
  mastery: Readonly<Record<string, number>> = {}
): StudyCard[] {
  const list = [...cards];
  if (sort === 'az') list.sort((a, b) => plainTerm(a.term).localeCompare(plainTerm(b.term), undefined, { sensitivity: 'base', numeric: true }));
  else if (sort === 'starred') list.sort((a, b) => Number(starred.includes(b.id)) - Number(starred.includes(a.id)));
  else if (sort === 'practice') list.sort((a, b) => (mastery[a.id] ?? 0) - (mastery[b.id] ?? 0));
  return list;
}

/** The set's cards as leader rows: star, term ····· definition, [edit]. */
export default function SetCards({ cards, starred, mastery, onToggleStar, onEdit, onAdd, onUndoDelete, onExport, title, room = MAX_CARDS - cards.length }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<CardPair>({ term: '', definition: '' });
  /** Why the last Save was refused; cleared when the draft changes. */
  const [problem, setProblem] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [deleted, setDeleted] = useState<string | null>(null);
  const [sort, setSort] = useState<CardSort>('notes');
  const [printing, setPrinting] = useState(false);
  const [occluding, setOccluding] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const imageFile = useRef<HTMLInputElement>(null);
  const imageSide = useRef<'term' | 'definition'>('term');
  const shown = sortCards(cards, sort, starred, mastery);
  // Starred ids of deleted cards stay in progress for undo; the heading
  // counts only stars on cards the set still has.
  const starredCount = starred.filter((id) => cards.some((c) => c.id === id)).length;

  const runExport = (format: 'csv' | 'tsv' | 'json' | 'apkg') => {
    setExportMessage(null);
    void Promise.resolve(onExport(format)).then((message) => {
      if (message) setExportMessage(message);
    });
  };

  /** Mount the cut-out sheets, print them once laid out, then unmount. */
  const printCards = () => {
    setPrinting(true);
    requestAnimationFrame(() => printViaBrowser(title || 'Cards', () => setPrinting(false)));
  };

  const startEdit = (card: StudyCard) => {
    setEditing(card.id);
    setDraft({ term: card.term, definition: card.definition });
    setConfirming(false);
    setAdding(false);
    setProblem(null);
  };
  const changeDraft = (patch: Partial<CardPair>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setProblem(null);
  };
  const valid = draft.term.trim() !== '' && draft.definition.trim() !== '';

  const addImage = async (file: File, side: 'term' | 'definition') => {
    if (!file.type.startsWith('image/')) return;
    try {
      const saved = await saveMedia(file, file.name);
      setDraft((d) => {
        const text = d[side];
        const joiner = text.trim() ? (text.endsWith('\n\n') ? '' : '\n\n') : '';
        return { ...d, [side]: `${text}${joiner}${saved.markdown}` };
      });
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not store that image.');
    }
  };

  const pasteImage = (event: React.ClipboardEvent, side: 'term' | 'definition'): boolean => {
    const file = [...(event.clipboardData.files ?? [])].find((item) => item.type.startsWith('image/'));
    if (!file) return false;
    event.preventDefault();
    void addImage(file, side);
    return true;
  };

  const dropImage = (event: React.DragEvent, side: 'term' | 'definition') => {
    const file = [...event.dataTransfer.files].find((item) => item.type.startsWith('image/'));
    if (!file) return;
    event.preventDefault();
    void addImage(file, side);
  };

  const imageDropProps = (side: 'term' | 'definition') => ({
    onPaste: (event: React.ClipboardEvent) => pasteImage(event, side),
    onDrop: (event: React.DragEvent) => dropImage(event, side),
    onDragOver: (event: React.DragEvent) => {
      if ([...event.dataTransfer.types].includes('Files')) event.preventDefault();
    }
  });

  const imageButton = (side: 'term' | 'definition') => (
    <button
      type="button"
      className="btn btn-link image-add"
      onClick={() => {
        imageSide.current = side;
        imageFile.current?.click();
      }}
    >
      Add image
    </button>
  );

  const termField = {
    className: 'text-input',
    autoFocus: true,
    value: draft.term,
    'aria-invalid': problem ? (true as const) : undefined,
    'aria-describedby': problem ? 'card-edit-problem' : undefined
  };

  const editor = (onSave: () => void, onCancel: () => void, card?: StudyCard) => (
    <form
      className="card-edit"
      {...autoCapitals}
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onSave();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onCancel();
      }}
    >
      <div className="field-tools">{imageButton('term')}</div>
      <label>
        <span className="field-label">Term</span>
        {card?.term.includes('\n') || draft.term.includes('\n') ? (
          // A term with a code block needs its line breaks; a one-line field would flatten them.
          <textarea {...termField} {...imageDropProps('term')} rows={4} onChange={(e) => changeDraft({ term: e.target.value })} />
        ) : (
          <input
            {...termField}
            {...imageDropProps('term')}
            onChange={(e) => changeDraft({ term: e.target.value })}
            onPaste={(e) => {
              // This handler replaces the image paste from imageDropProps, so
              // take a pasted image ourselves first.
              if (pasteImage(e, 'term')) return;
              // A one-line field drops pasted line breaks, so take a multi-line
              // paste ourselves; the field then becomes a text box. Enter still saves.
              const pasted = e.clipboardData.getData('text');
              if (!pasted.includes('\n')) return;
              e.preventDefault();
              const { value, selectionStart, selectionEnd } = e.currentTarget;
              changeDraft({ term: value.slice(0, selectionStart ?? value.length) + pasted.replace(/\r\n?/g, '\n') + value.slice(selectionEnd ?? value.length) });
            }}
          />
        )}
      </label>
      <div className="field-tools">{imageButton('definition')}</div>
      <label>
        <span className="field-label">Definition</span>
        <textarea
          className="text-input"
          rows={draft.definition.includes('\n') ? 6 : 2}
          value={draft.definition}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? 'card-edit-problem' : undefined}
          {...imageDropProps('definition')}
          onChange={(e) => changeDraft({ definition: e.target.value })}
        />
      </label>
      <input
        ref={imageFile}
        type="file"
        accept="image/*"
        className="sr-only"
        tabIndex={-1}
        aria-label="Card image file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file) void addImage(file, imageSide.current);
          event.target.value = '';
        }}
      />
      {problem && (
        <p id="card-edit-problem" className="field-error" role="alert">
          {problem}
        </p>
      )}
      <div className="btn-row">
        <button type="submit" className="btn btn-primary" disabled={!valid}>
          Save
        </button>
        <button type="button" className="btn btn-link" onClick={onCancel}>
          Cancel
        </button>
        {card &&
          (confirming ? (
            <>
              <button
                type="button"
                className="btn btn-link btn-danger"
                onClick={() => {
                  onEdit(card, null);
                  setDeleted(plainTerm(card.term));
                  setEditing(null);
                }}
              >
                Delete card
              </button>
              <button type="button" className="btn btn-link" onClick={() => setConfirming(false)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" className="btn btn-link btn-danger card-delete" onClick={() => setConfirming(true)}>
              Delete
            </button>
          ))}
      </div>
    </form>
  );

  return (
    <section className="set-cards" aria-labelledby="cards-heading">
      <div className="pickup-headrow">
        <h3 id="cards-heading" className="pickup-head">
          Cards <span className="meta">{cards.length}{starredCount > 0 && ` · ${starredCount} starred`}</span>
        </h3>
        <div className="btn-row cards-tools">
          {cards.length > 1 && (
            <label className="sort-pick">
              <span className="meta">Sort</span>
              <select className="model-picker" value={sort} onChange={(event) => setSort(event.target.value as CardSort)}>
                {CARD_SORTS.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button type="button" className="btn btn-link" aria-expanded={importing} onClick={() => setImporting((v) => !v)}>
            Import
          </button>
          <button type="button" className="btn btn-link" aria-expanded={occluding} disabled={room <= 0} onClick={() => setOccluding((v) => !v)}>
            Image occlusion
          </button>
          <button type="button" className="btn btn-link" aria-expanded={exporting} onClick={() => setExporting((v) => !v)}>
            Export
          </button>
          {cards.length > 0 && (
            <button type="button" className="btn btn-link" onClick={printCards}>
              Print cards
            </button>
          )}
        </div>
      </div>
      {exporting && (
        <div className="page-tools export-row" role="group" aria-label="Export cards">
          <button type="button" className="btn btn-link" onClick={() => runExport('csv')}>
            Download .csv
          </button>
          <button type="button" className="btn btn-link" onClick={() => runExport('tsv')}>
            Download tab-separated .txt
          </button>
          <button type="button" className="btn btn-link" onClick={() => runExport('apkg')}>
            Download .apkg for Anki
          </button>
          <button type="button" className="btn btn-link" onClick={() => runExport('json')}>
            Download set backup .json
          </button>
          {exportMessage && (
            <span className="meta export-status" role="status">
              {exportMessage}
            </span>
          )}
        </div>
      )}
      {occluding && (
        <Suspense fallback={null}>
          <OcclusionMaker
            room={room}
            existing={cards}
            onAdd={(pairs) => {
              onAdd(pairs);
              setOccluding(false);
            }}
            onCancel={() => setOccluding(false)}
          />
        </Suspense>
      )}
      {importing && (
        <ImportPanel
          room={room}
          existing={cards}
          actionLabel={(n) => `Add ${n} ${n === 1 ? 'card' : 'cards'}`}
          onImport={(pairs) => {
            // Rows whose term the set already has would be skipped by the server but
            // still count against the added-card limit, so leave them out.
            const have = new Set(cards.map((c) => plainKey(c.term)));
            const fresh = pairs.filter((pair) => !have.has(plainKey(pair.term)));
            if (fresh.length) onAdd(fresh);
            setImporting(false);
          }}
          onCancel={() => setImporting(false)}
        />
      )}
      {deleted && onUndoDelete && (
        <p className="notice" role="status">
          <span>Deleted “{deleted}”.</span>
          <button
            type="button"
            className="btn btn-link"
            autoFocus
            onClick={() => {
              onUndoDelete();
              setDeleted(null);
            }}
          >
            Undo
          </button>
        </p>
      )}
      <div className="rule" aria-hidden="true" />
      <ul className="lead-list">
        {shown.map((card) => {
          const on = starred.includes(card.id);
          if (editing === card.id) {
            return (
              <li key={card.id} className="card-row-edit">
                {editor(
                  () => {
                    const next = { term: draft.term.trim(), definition: draft.definition.trim() };
                    // An edit the set's rules would drop must not be saved: keep the draft and say why.
                    const reason = editProblem(cards, card, next);
                    if (reason) {
                      setProblem(reason);
                      return;
                    }
                    onEdit(card, next);
                    setEditing(null);
                  },
                  () => {
                    setEditing(null);
                    // Only pictures this edit added: the card's own may live in an unsaved set.
                    const kept = new Set(mediaIdsIn([card.term, card.definition]));
                    sweepOrphanMediaSoon(mediaIdsIn([draft.term, draft.definition]).filter((id) => !kept.has(id)));
                  },
                  card
                )}
              </li>
            );
          }
          return (
            <li key={card.id} className="lead card-row">
              <button
                type="button"
                className={`star${on ? ' is-on' : ''}`}
                aria-pressed={on}
                aria-label={`Star ${plainTerm(card.term)}`}
                onClick={() => onToggleStar(card.id)}
              >
                <span aria-hidden="true">{on ? '★' : '☆'}</span>
              </button>
              <span className="lead-title">
                <Md>{card.term}</Md>
              </span>
              <span className="card-def">
                <Md>{card.definition}</Md>
              </span>
              <button type="button" className="btn btn-link card-edit-btn" aria-label={`Edit ${plainTerm(card.term)}`} onClick={() => startEdit(card)}>
                Edit
              </button>
            </li>
          );
        })}
        {adding && (
          <li className="card-row-edit">
            {editor(
              () => {
                const next = { term: draft.term.trim(), definition: draft.definition.trim() };
                const reason = addProblem(cards, next, room);
                if (reason) {
                  setProblem(reason);
                  return;
                }
                onAdd([next]);
                setDraft({ term: '', definition: '' });
              },
              () => {
                setAdding(false);
                sweepOrphanMediaSoon(mediaIdsIn([draft.term, draft.definition]));
              }
            )}
          </li>
        )}
      </ul>
      {!adding && (
        <button
          type="button"
          className="btn btn-link add-card"
          onClick={() => {
            setEditing(null);
            setDraft({ term: '', definition: '' });
            setProblem(null);
            setAdding(true);
          }}
        >
          Add card
        </button>
      )}
      {printing && (
        <PrintArea>
          <CardsPrintSheet title={title} cards={shown} />
        </PrintArea>
      )}
    </section>
  );
}

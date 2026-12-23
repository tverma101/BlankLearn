import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
import NavIcon from './NavIcon';
import { MoreMenu, type MenuGroup } from './PopMenu';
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
  /** Where Add card and the ⋯ menu go: the end of the page's tab row. Without it they stand above the cards. */
  tools?: HTMLElement | null;
  /** The page already says why there are no cards, so the empty list says nothing. */
  explained?: boolean;
  /** What the ⋯ menu offers for the set itself, ahead of its cards. */
  menu?: () => MenuGroup[];
  /** When the page keeps one ⋯ menu for the set (StudySet.tsx): where Add card goes, and how the card groups reach that menu. */
  addTo?: HTMLElement | null;
  onMenu?: (groups: (() => MenuGroup[]) | null) => void;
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

/** The set's cards as tiles, two across: term over definition, with a star and Edit in the corner. */
export default function SetCards({ cards, starred, mastery, onToggleStar, onEdit, onAdd, onUndoDelete, onExport, title, room = MAX_CARDS - cards.length, tools, explained, menu, addTo, onMenu }: Props) {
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

  const startAdd = () => {
    setEditing(null);
    setDraft({ term: '', definition: '' });
    setProblem(null);
    setAdding(true);
  };
  const more = (): MenuGroup[] => [
    ...(menu?.() ?? []),
    {
      id: 'cards',
      title: 'Cards',
      items: [
        { id: 'import', label: 'Import cards', icon: 'upload', run: () => setImporting(true) },
        { id: 'occlusion', label: 'Image occlusion', icon: 'crossword', unavailable: room <= 0 ? 'This set is full' : null, run: () => setOccluding(true) },
        { id: 'export', label: 'Export', icon: 'download', run: () => setExporting(true) },
        ...(cards.length > 0 ? [{ id: 'print', label: 'Print cards', icon: 'print' as const, run: printCards }] : [])
      ]
    },
    ...(cards.length > 1
      ? [{ id: 'sort', title: 'Sort by', items: CARD_SORTS.map(([id, label]) => ({ id, label, icon: sort === id ? ('check' as const) : ('sort' as const), name: sort === id ? `${label}, chosen` : label, run: () => setSort(id) })) }]
      : [])
  ];
  const addButton = (
    <button type="button" className="btn btn-link" aria-label="Add card" onClick={startAdd}>
      + Add card
    </button>
  );
  const toolbar = (
    <>
      {addButton}
      <MoreMenu title={title || 'these cards'} groups={more} />
    </>
  );
  // The page's menu reads the latest groups each time it draws.
  const moreRef = useRef(more);
  moreRef.current = more;
  useEffect(() => {
    if (!onMenu) return;
    onMenu(() => moreRef.current());
    return () => onMenu(null);
  }, [onMenu]);

  return (
    <section className="set-cards" aria-label="Cards">
      {onMenu ? addTo && createPortal(addButton, addTo) : tools === undefined ? <div className="study-tools">{toolbar}</div> : tools && createPortal(toolbar, tools)}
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
          <button type="button" className="btn btn-link" onClick={() => setExporting(false)}>
            Close
          </button>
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
      <ul className="card-grid">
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
            <li key={card.id} className="card-tile">
              <strong className="card-tile-term">
                <Md>{card.term}</Md>
              </strong>
              <div className="card-tile-def">
                <Md>{card.definition}</Md>
              </div>
              <span className="card-tile-tools">
                <button
                  type="button"
                  className={`star${on ? ' is-on' : ''}`}
                  aria-pressed={on}
                  aria-label={`Star ${plainTerm(card.term)}`}
                  title="Star"
                  onClick={() => onToggleStar(card.id)}
                >
                  <span aria-hidden="true">{on ? '★' : '☆'}</span>
                </button>
                <button type="button" className="star" aria-label={`Edit ${plainTerm(card.term)}`} title="Edit" onClick={() => startEdit(card)}>
                  <NavIcon name="blanks" />
                </button>
              </span>
            </li>
          );
        })}
      </ul>
      {cards.length === 0 && !adding && !explained && <p className="meta">No cards yet.</p>}
      {printing && (
        <PrintArea>
          <CardsPrintSheet title={title} cards={shown} />
        </PrintArea>
      )}
    </section>
  );
}

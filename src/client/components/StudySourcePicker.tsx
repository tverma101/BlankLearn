import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { folderOptions, type Folder } from '../folders';
import { noteTitle, type Note } from '../notes';
import type { Quiz } from '../quizzes';
import type { Deck } from '../decks';
import type { RecentQuiz } from '../recent';
import { folderAndBelow, loadMixes, type MixSource, type StudyPick } from '../studyMix';
import type { StudyItemChoice } from './StudyStrip';
import NavIcon from './NavIcon';

/** What the Study page studies: one item, a whole folder, or several notes and sets picked together. */
export type StudySource = { kind: 'item'; choice: StudyItemChoice } | MixSource;

/** Rows drawn at once; search narrows a long library down to them. */
const SHOWN = 80;

type Row = { kind: StudyItemChoice['kind']; id: string; title: string; folderId: string | null; sample?: boolean };

type Props = {
  sets: readonly RecentQuiz[];
  notes: readonly Note[];
  quizzes: readonly Quiz[];
  decks?: readonly Deck[];
  folders: readonly Folder[];
  sample: RecentQuiz | null;
  value: StudySource;
  onChange: (source: StudySource) => void;
  onClose: () => void;
};

const KIND_LABEL: Record<Row['kind'], string> = { note: 'Note', set: 'Flashcards', quiz: 'Quiz', deck: 'Presentation' };
const NO_DECKS: readonly Deck[] = [];
/** Quizzes and presentations become cards of their own, so each is studied alone. */
const isAlone = (kind: Row['kind']): kind is 'quiz' | 'deck' => kind === 'quiz' || kind === 'deck';
const itemCount = (n: number) => (n ? `${n} item${n === 1 ? '' : 's'}` : 'Empty');
const fold = (text: string) => text.toLocaleLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');

/**
 * The Study page's source chooser: search every note, set, quiz and presentation, tick
 * one or several (a quiz, a presentation or the built-in sample is studied on its own), or take a whole folder.
 */
export default function StudySourcePicker({ sets, notes, quizzes, decks = NO_DECKS, folders, sample, value, onChange, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState<string>('');
  const [picked, setPicked] = useState<StudyPick[] | { kind: 'quiz' | 'deck'; id: string }>(() =>
    value.kind === 'picks'
      ? [...value.picks]
      : value.kind === 'item'
        ? value.choice.kind === 'quiz' || value.choice.kind === 'deck'
          ? { kind: value.choice.kind, id: value.choice.id }
          : [{ kind: value.choice.kind, id: value.choice.id }]
        : []
  );
  const dialog = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const back = document.activeElement;
    search.current?.focus();
    return () => {
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    };
  }, []);

  const mixSets = useMemo(() => new Set(Object.values(loadMixes())), []);
  const rows = useMemo<Row[]>(
    () => [
      ...notes.map((note) => ({ kind: 'note' as const, id: note.id, title: noteTitle(note), folderId: note.folderId ?? null })),
      ...sets.map((set) => ({ kind: 'set' as const, id: set.id, title: set.title, folderId: set.folderId ?? null })),
      ...quizzes.map((quiz) => ({ kind: 'quiz' as const, id: quiz.id, title: quiz.title, folderId: quiz.folderId ?? null })),
      ...decks.map((deck) => ({ kind: 'deck' as const, id: deck.id, title: deck.title, folderId: deck.folderId ?? null })),
      ...(sample ? [{ kind: 'set' as const, id: sample.id, title: sample.title, folderId: null, sample: true }] : [])
    ],
    [notes, sets, quizzes, decks, sample]
  );
  const inFolder = useMemo(() => (folderFilter ? folderAndBelow(folders, folderFilter) : null), [folders, folderFilter]);
  const words = fold(query).split(/\s+/).filter(Boolean);
  const matches = rows.filter((row) => (!inFolder || (row.folderId && inFolder.has(row.folderId))) && words.every((w) => fold(row.title).includes(w)));
  const shown = matches.slice(0, SHOWN);
  const paths = useMemo(() => folderOptions(folders), [folders]);
  const counts = useMemo(() => {
    const out = new Map<string, number>();
    for (const folder of folders) {
      const inside = folderAndBelow(folders, folder.id);
      out.set(folder.id, rows.filter((row) => !isAlone(row.kind) && !mixSets.has(row.id) && row.folderId && inside.has(row.folderId)).length);
    }
    return out;
  }, [folders, rows, mixSets]);
  // The folder picked in the filter, else folders matching the search, else the top-level ones.
  const folderRows = folderFilter
    ? paths.filter((f) => f.id === folderFilter)
    : words.length
      ? paths.filter((f) => words.every((w) => fold(f.label).includes(w))).slice(0, 8)
      : paths.filter((f) => f.depth === 0);

  const isPicked = (row: Row) =>
    Array.isArray(picked) ? picked.some((p) => p.kind === row.kind && p.id === row.id) : picked.kind === row.kind && picked.id === row.id;
  const toggle = (row: Row) => {
    const kind = row.kind;
    if (isAlone(kind)) {
      setPicked(isPicked(row) ? [] : { kind, id: row.id });
      return;
    }
    if (row.sample) {
      setPicked(isPicked(row) ? [] : [{ kind, id: row.id }]);
      return;
    }
    const list = Array.isArray(picked) ? picked.filter((p) => p.kind !== 'set' || p.id !== sample?.id) : [];
    setPicked(list.some((p) => p.kind === kind && p.id === row.id) ? list.filter((p) => !(p.kind === kind && p.id === row.id)) : [...list, { kind, id: row.id }]);
  };
  const count = Array.isArray(picked) ? picked.length : 1;
  const confirm = () => {
    if (!Array.isArray(picked)) onChange({ kind: 'item', choice: picked });
    else if (picked.length === 1) onChange({ kind: 'item', choice: picked[0] });
    else if (picked.length > 1) onChange({ kind: 'picks', picks: picked });
    else return;
    onClose();
  };
  const takeFolder = (folderId: string) => {
    onChange({ kind: 'folder', folderId });
    onClose();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'Tab' || !dialog.current) return;
    // Keep focus inside the dialog.
    const focusable = Array.from(dialog.current.querySelectorAll<HTMLElement>('input, select, button:not([disabled])'));
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  return (
    <div className="palette-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div ref={dialog} className="palette source-picker" role="dialog" aria-modal="true" aria-labelledby="source-picker-title" onKeyDown={onKeyDown}>
        <div className="source-picker-head">
          <h2 id="source-picker-title" className="source-picker-title">
            What do you want to study?
          </h2>
          <p className="meta">Tick one item, or several to study them together. Or take a whole folder.</p>
          <div className="source-picker-filters">
            <input
              ref={search}
              type="search"
              className="text-input source-picker-search"
              aria-label="Search notes, sets, quizzes and folders"
              placeholder="Search notes, sets, quizzes and folders…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {folders.length > 0 && (
              <select className="text-input source-picker-folder" aria-label="Only show one folder" value={folderFilter} onChange={(event) => setFolderFilter(event.target.value)}>
                <option value="">All folders</option>
                {paths.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="source-picker-body">
          {folderRows.length > 0 && (
            <ul className="source-folders" aria-label="Folders">
              {folderRows.map((f) => (
                <li key={f.id}>
                  <button type="button" className="source-folder" onClick={() => takeFolder(f.id)} disabled={!counts.get(f.id)}>
                    <NavIcon name="folder" />
                    <span className="source-row-title">Whole folder: {f.label}</span>
                    <span className="meta">{itemCount(counts.get(f.id) ?? 0)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {shown.length ? (
            <ul className="source-rows" aria-label="Notes, sets, quizzes and presentations">
              {shown.map((row) => (
                <li key={`${row.kind}:${row.id}`}>
                  <label className="source-row">
                    <input type="checkbox" checked={isPicked(row)} onChange={() => toggle(row)} />
                    <span className="source-row-title">{row.title}</span>
                    <span className="meta">{row.sample ? 'Sample' : KIND_LABEL[row.kind]}</span>
                  </label>
                </li>
              ))}
            </ul>
          ) : (
            <p className="meta source-none">Nothing matches.</p>
          )}
          {matches.length > shown.length && (
            <p className="meta source-none">
              Showing {shown.length} of {matches.length}. Search or pick a folder to narrow it down.
            </p>
          )}
        </div>

        <div className="source-picker-foot">
          <span className="meta" aria-live="polite">
            {!Array.isArray(picked) ? `A ${KIND_LABEL[picked.kind].toLowerCase()} is studied on its own.` : count === 0 ? 'Nothing ticked yet.' : `${count} ticked`}
          </span>
          <button type="button" className="btn btn-outline" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={confirm} disabled={count === 0}>
            {count > 1 ? `Study ${count} together` : 'Study this'}
          </button>
        </div>
      </div>
    </div>
  );
}

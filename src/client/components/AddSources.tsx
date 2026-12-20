import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { autoCapitals } from '../autoCapitals';
import type { CardPair } from '../cardIO';
import { flushClientStorage } from '../clientStorage';
import { createFolderPath, folderPath, folderStore } from '../folders';
import type { ImportedCardGroup } from '../importFiles';
import { isStoredPicture, storePicture, sweepOrphanMediaSoon } from '../media';
import { createNotes, notePicture, noteStore } from '../notes';
import { droppedFiles, MAX_SOURCE_FILES, notesFromText, pickedFiles, readSource, SOURCE_ACCEPT, type FileDrop, type SourceFile, type SourceNote } from '../sourceFiles';
import { chooseStudySource, type StudyPick } from '../studyMix';
import { takeDrop } from '../useFileDrop';
import FolderPicker from './FolderPicker';
import NavIcon from './NavIcon';
import type { ToastValue } from './Toast';
import '../styles/sources.css';

type Row = {
  id: number;
  name: string;
  path: string[];
  state: 'reading' | 'ready' | 'error';
  notes: SourceNote[];
  groups: ImportedCardGroup[];
  text: string;
};

type Props = {
  /** Where the sources go unless changed: the folder on screen. */
  folderId: string | null;
  /** Files already dropped on the page. */
  drop?: FileDrop;
  onSaveCards: (cards: CardPair[], title: string, folderId: string | null) => Promise<string | null>;
  onDeleteSets: (ids: readonly string[]) => void;
  /** Open the Study page on what was just added. */
  onStudy: () => void;
  /** Show where the sources went: notes and photos to Notes, files of cards alone to the sets in Study. */
  onAdded: (folderId: string | null, holds: 'notes' | 'sets') => void;
  onClose: () => void;
  showToast: (toast: ToastValue) => void;
};

const placeName = ({ path, file }: SourceFile) => [...path, file.name].join('/');
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const wordsIn = (notes: readonly SourceNote[]) => notes.reduce((n, note) => n + (note.body.match(/\S+/g)?.length ?? 0), 0);
const isText = (note: SourceNote) => !note.pictures;
const isScan = (note: SourceNote) => (note.pictures?.length ?? 0) > 1;

/** "2 notes, 3 photos and 1 card set". */
function itemsText(notes: readonly SourceNote[], sets: number): string {
  const scans = notes.filter(isScan).length;
  const texts = notes.filter(isText).length;
  const parts = [
    texts ? plural(texts, 'note') : null,
    notes.length - texts - scans ? plural(notes.length - texts - scans, 'photo') : null,
    scans ? plural(scans, 'scan') : null,
    sets ? plural(sets, 'card set') : null
  ].filter((part): part is string => part !== null);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '');
}

/** "3,204 words", "Photo", "3,204 words in 3 notes", "48 cards in 2 sets". */
function contentsText(all: readonly SourceNote[], groups: readonly ImportedCardGroup[], skipped: number): string {
  const cards = groups.reduce((n, group) => n + group.cards.length, 0);
  const notes = all.filter(isText);
  const pictures = all.filter((note) => !isText(note));
  const only = all.length === 1 ? pictures[0]?.pictures : undefined;
  return [
    notes.length ? `${plural(wordsIn(notes), 'word')}${notes.length > 1 ? ` in ${notes.length} notes` : ''}` : null,
    only ? (only.length > 1 ? `Scan, ${only.length} pages` : 'Photo') : pictures.length ? itemsText(pictures, 0) : null,
    groups.length ? `${plural(cards, 'card')}${groups.length > 1 ? ` in ${groups.length} sets` : ''}` : null,
    skipped ? `${plural(skipped, 'file')} skipped` : null
  ]
    .filter(Boolean)
    .join(' · ');
}

/** A picture is saved when a note of the same name opens with it; text when title and body match. */
async function alreadySaved(notes: readonly SourceNote[]): Promise<boolean> {
  if (!notes.length) return false;
  const all = noteStore.all();
  const saved = new Set(all.map((note) => `${note.title}\n${note.body}`));
  for (const note of notes) {
    const picture = note.pictures?.[0];
    if (!picture) {
      if (!saved.has(`${note.title}\n${note.body}`)) return false;
      continue;
    }
    const twins = all.flatMap((n) => (n.title === note.title ? (notePicture(n) ?? []) : []));
    if (!(await Promise.all(twins.map((id) => isStoredPicture(id, picture)))).some(Boolean)) return false;
  }
  return true;
}

/** What was picked, small, so a row of IMG_2041s can be told apart. */
function RowPicture({ picture }: { picture: Blob }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const made = URL.createObjectURL(picture);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [picture]);
  return url ? <img src={url} alt="" loading="lazy" decoding="async" /> : null;
}

/**
 * Give BlankLearn everything at once: many files, whole folders, a zip or
 * pasted text, read here in the browser and listed before they are saved.
 */
export default function AddSources({ folderId: startFolder, drop, onSaveCards, onDeleteSets, onStudy, onAdded, onClose, showToast }: Props) {
  const [rows, setRows] = useState<Row[]>([]);
  const [folderId, setFolderId] = useState(startFolder);
  const [dragging, setDragging] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [pasteTitle, setPasteTitle] = useState('');
  const [paste, setPaste] = useState('');
  const [saving, setSaving] = useState(false);
  const [tooMany, setTooMany] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  const alive = useRef(true);
  const queue = useRef<Array<{ id: number; source: SourceFile }>>([]);
  const running = useRef(false);

  /** Files are read one at a time, in the order given, so a big folder never freezes the page. */
  const readQueue = async () => {
    if (running.current) return;
    running.current = true;
    for (let job = queue.current.shift(); job && alive.current; job = queue.current.shift()) {
      const { id, source } = job;
      const set = (change: Partial<Row>) => setRows((list) => list.map((row) => (row.id === id ? { ...row, ...change } : row)));
      const result = await readSource(source, (text) => alive.current && set({ text }));
      const saved = !('error' in result) && !result.groups.length && (await alreadySaved(result.notes));
      if (!alive.current) return;
      const done: Partial<Row> =
        'error' in result
          ? { state: 'error', text: result.error }
          : saved
            ? { state: 'error', text: `${source.file.name} is already saved.` }
            : { state: 'ready', notes: result.notes, groups: result.groups, text: contentsText(result.notes, result.groups, result.skipped) };
      set(done);
    }
    running.current = false;
  };
  const addFiles = (sources: SourceFile[]) => {
    // A folder hands its files over in any order; pages of notes belong in the order they are numbered.
    const inOrder = [...sources].sort((a, b) => placeName(a).localeCompare(placeName(b), undefined, { numeric: true }));
    const taken = inOrder.slice(0, Math.max(0, MAX_SOURCE_FILES - rows.length));
    if (taken.length < sources.length) setTooMany(true);
    const added = taken.map((source) => ({ id: nextId.current++, source }));
    queue.current.push(...added);
    setRows((list) => [...list, ...added.map(({ id, source }) => ({ id, name: source.file.name, path: source.path, state: 'reading' as const, notes: [], groups: [], text: 'Reading…' }))]);
    void readQueue();
  };

  const firstDrop = useRef(drop);
  useEffect(() => {
    alive.current = true;
    const back = document.activeElement;
    dialog.current?.querySelector<HTMLElement>('[data-first]')?.focus();
    const dropped = firstDrop.current;
    firstDrop.current = undefined;
    if (dropped) void droppedFiles(dropped).then((list) => alive.current && addFiles(list));
    return () => {
      alive.current = false;
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addPaste = () => {
    const text = paste.trim();
    if (!text) return;
    const firstLine = text.split('\n')[0]?.replace(/^[#>*\-\s]+/, '').trim() ?? '';
    const name = pasteTitle.trim() || (firstLine.length > 60 ? `${firstLine.slice(0, 57).trimEnd()}…` : firstLine) || 'Pasted notes';
    // A typed title wins over a heading in the text, which then stays in the notes.
    const notes = notesFromText(`${name}.txt`, pasteTitle.trim() ? `# ${name}\n\n${text}` : text, []);
    setRows((list) => [...list, { id: nextId.current++, name: notes[0]?.title ?? name, path: [], state: 'ready', notes, groups: [], text: contentsText(notes, [], 0) }]);
    setPaste('');
    setPasteTitle('');
    setPasting(false);
  };

  const ready = rows.filter((row) => row.state === 'ready');
  const reading = rows.some((row) => row.state === 'reading');
  const readyNotes = ready.flatMap((row) => row.notes);
  const setCount = ready.reduce((n, row) => n + row.groups.length, 0);
  const total = readyNotes.length + setCount;
  const pictures = readyNotes.filter((note) => !isText(note)).length;
  /** A picture has no text to make cards from until someone reads it. */
  const studyable = total > pictures;

  const save = async (study: boolean) => {
    if (saving || !total) return;
    setSaving(true);
    const foldersBefore = new Set(folderStore.all().map((f) => f.id));
    const base = folderPath(folderStore.all(), folderId).map((f) => f.name);
    const byPath = new Map<string, string | null>();
    const placeOf = (path: readonly string[]): string | null => {
      if (!path.length) return folderId;
      const key = path.join('/');
      if (!byPath.has(key)) byPath.set(key, createFolderPath([...base, ...path]));
      return byPath.get(key) ?? folderId;
    };
    const mediaIds: string[] = [];
    const bodies: string[] = [];
    for (const note of readyNotes) {
      const shown: string[] = [];
      for (const picture of note.pictures ?? []) {
        const { id, markdown } = await storePicture(picture, note.title);
        mediaIds.push(id);
        shown.push(markdown);
      }
      bodies.push(shown.length ? shown.join('\n\n') : note.body);
    }
    // One storage write for every note, so closing the tab never keeps half of them.
    const notes = createNotes(readyNotes.map((note, i) => ({ title: note.title, body: bodies[i], folderId: placeOf(note.folderPath) })));
    const setIds: string[] = [];
    for (const group of ready.flatMap((row) => row.groups)) {
      const id = await onSaveCards(group.cards, group.title, placeOf(group.folderPath));
      if (id) setIds.push(id);
    }
    await flushClientStorage().catch(() => undefined);
    const newFolders = folderStore.all().filter((f) => !foldersBefore.has(f.id));
    const topFolder = newFolders.find((f) => !f.parentId || foldersBefore.has(f.parentId));
    const inOneNewFolder = newFolders.length > 0 && newFolders.filter((f) => !f.parentId || foldersBefore.has(f.parentId)).length === 1 && ready.every((row) => [...row.notes, ...row.groups].every((item) => item.folderPath.length));
    if (study) {
      const picks: StudyPick[] = [...notes.map((note) => ({ kind: 'note' as const, id: note.id })), ...setIds.map((id) => ({ kind: 'set' as const, id }))];
      const only = picks[0];
      if (inOneNewFolder && topFolder && picks.length > 1) chooseStudySource({ kind: 'folder', folderId: topFolder.id });
      else if (picks.length > 1) chooseStudySource({ kind: 'picks', picks });
      else if (only) chooseStudySource({ kind: 'item', choice: only });
    }
    showToast({
      // The page that opens shows the notes, so any sets that came too are named with where they are.
      text: notes.length && setIds.length && !study ? `Added ${itemsText(readyNotes, 0)}. ${plural(setIds.length, 'set')} ${setIds.length === 1 ? 'is' : 'are'} in Study.` : `Added ${itemsText(readyNotes, setIds.length) || 'nothing'}.`,
      undo: () => {
        noteStore.remove(...notes.map((note) => note.id));
        if (setIds.length) onDeleteSets(setIds);
        if (newFolders.length) folderStore.remove(...newFolders.map((f) => f.id));
        sweepOrphanMediaSoon(mediaIds);
      }
    });
    onClose();
    if (study) onStudy();
    else onAdded(inOneNewFolder && topFolder ? topFolder.id : folderId, notes.length ? 'notes' : 'sets');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'Tab' || !dialog.current) return;
    const focusable = Array.from(dialog.current.querySelectorAll<HTMLElement>('input:not([tabindex="-1"]), textarea, select, button:not([disabled])'));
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
    <div className="palette-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !rows.length && !paste && onClose()}>
      <div
        ref={dialog}
        className="palette add-sources"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-sources-title"
        onKeyDown={onKeyDown}
        onPaste={(event) => {
          // A copied screenshot or file; pasted text goes to the box it is pasted in.
          const pasted = [...event.clipboardData.files];
          if (!pasted.length) return;
          event.preventDefault();
          addFiles(pickedFiles(pasted.map((file) => (file.name === 'image.png' ? new File([file], 'Pasted picture.png', { type: file.type }) : file))));
        }}
        onDragOver={(event) => {
          if (!Array.from(event.dataTransfer.types).includes('Files')) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setDragging(false)}
        onDrop={(event) => {
          // Dragged text still drops into the paste box as usual.
          if (!Array.from(event.dataTransfer.types).includes('Files')) return;
          event.preventDefault();
          setDragging(false);
          void droppedFiles(takeDrop(event.dataTransfer)).then((list) => alive.current && addFiles(list));
        }}
      >
        <div className="add-sources-head">
          <div>
            <h2 id="add-sources-title" className="source-picker-title">
              Add sources
            </h2>
            <p className="meta">Everything for a class at once. Files are read on this device and never uploaded.</p>
          </div>
          <button type="button" className="toast-x" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="add-sources-body">
          <div className={`add-drop${dragging ? ' is-dragging' : ''}${rows.length || pasting ? ' is-small' : ''}`}>
            <span className="add-drop-icon" aria-hidden="true">
              <NavIcon name="download" />
            </span>
            <p className="add-drop-title">
              <span className="if-mouse">Drop files or a whole folder here</span>
              <span className="if-touch">Choose photos, notes, slides or PDFs</span>
            </p>
            <p className="meta">Photos, PDF, Word, PowerPoint, Markdown, text, CSV, Anki or a .zip of them</p>
            <div className="add-drop-actions">
              <button type="button" className="btn btn-primary" data-first="" onClick={() => files.current?.click()}>
                Choose files
              </button>
              <button type="button" className="btn btn-outline add-folder-button" onClick={() => folder.current?.click()}>
                Choose a folder
              </button>
              <button type="button" className="btn btn-outline" aria-expanded={pasting} onClick={() => setPasting((open) => !open)}>
                Paste text
              </button>
            </div>
            <input
              ref={files}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              accept={SOURCE_ACCEPT}
              aria-label="Source files"
              onChange={(event) => {
                addFiles(pickedFiles(event.target.files ?? []));
                event.target.value = '';
              }}
            />
            <input
              ref={folder}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-label="Source folder"
              {...{ webkitdirectory: '' }}
              onChange={(event) => {
                addFiles(pickedFiles(event.target.files ?? []));
                event.target.value = '';
              }}
            />
          </div>

          {pasting && (
            <div className="add-paste">
              <input className="text-input" aria-label="Title" placeholder="Title (optional)" maxLength={110} value={pasteTitle} {...autoCapitals} onChange={(event) => setPasteTitle(event.target.value)} />
              <textarea className="text-input add-paste-text" aria-label="Pasted text" placeholder="Paste notes, an article, a transcript…" autoFocus spellCheck={false} value={paste} onChange={(event) => setPaste(event.target.value)} />
              <div className="add-paste-foot">
                <button type="button" className="btn btn-outline" disabled={!paste.trim()} onClick={addPaste}>
                  Add this text
                </button>
              </div>
            </div>
          )}

          {rows.length > 0 && (
            <ul className="add-rows" aria-label="Sources to add">
              {rows.map((row) => (
                <li key={row.id} className={`add-row is-${row.state}`}>
                  <span className="add-row-mark" aria-hidden="true">
                    {row.state === 'error' ? '!' : row.state === 'reading' ? <span className="add-spin" /> : row.notes[0]?.pictures?.[0] ? <RowPicture picture={row.notes[0].pictures[0]} /> : <NavIcon name="check" />}
                  </span>
                  <span className="add-row-text">
                    <span className="add-row-name">{[...row.path, row.name].join(' / ')}</span>
                    <span className="meta">{row.text}</span>
                  </span>
                  <button type="button" className="toast-x" aria-label={`Remove ${row.name}`} onClick={() => setRows((list) => list.filter((r) => r.id !== row.id))}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          {tooMany && <p className="meta">Only the first {MAX_SOURCE_FILES} files are read at once. Add the rest after these.</p>}
        </div>

        {rows.length > 0 && (
          <div className="add-sources-foot">
            <FolderPicker value={folderId} onChange={setFolderId} label="Save in" />
            <span className="meta add-count" aria-live="polite">
              {reading ? `Reading ${rows.filter((row) => row.state === 'reading').length} more…` : total ? itemsText(readyNotes, setCount) : 'Nothing to add yet.'}
            </span>
            <button type="button" className={`btn ${studyable || !total ? 'btn-outline' : 'btn-primary'}`} disabled={!total || reading || saving} onClick={() => void save(false)}>
              Add
            </button>
            {(studyable || !total) && (
              <button type="button" className="btn btn-primary" disabled={!total || reading || saving} onClick={() => void save(true)}>
                Add and study
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

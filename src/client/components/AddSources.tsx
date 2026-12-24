import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { autoCapitals } from '../autoCapitals';
import type { CardPair } from '../cardIO';
import { flushClientStorage, libraryEpochStale } from '../clientStorage';
import { createFolder, folderPath, folderStore, FOLDERS_KEY, MAX_FOLDER_DEPTH } from '../folders';
import type { ImportedCardGroup } from '../importFiles';
import { isStoredPicture, mediaIdsIn, mediaKey, storePicture, sweepOrphanMediaSoon } from '../media';
import { createNotes, noteStore, NOTES_KEY, olderSourceTitle } from '../notes';
import { droppedFiles, MAX_SOURCE_FILES, notesFromText, pickedFiles, readSource, SOURCE_ACCEPT, type FileDrop, type SourceFile, type SourceNote, type SourceResult } from '../sourceFiles';
import { RECENT_KEY } from '../recent';
import { hasUnconfirmedSave } from '../saveHealth';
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

/** What saving one card group did: its set id, and whether this save made it. */
export type SavedCards = { id: string; created: boolean } | null;

type Props = {
  /** Where the sources go unless changed: the folder on screen. */
  folderId: string | null;
  /** Files already dropped on the page. */
  drop?: FileDrop;
  /** Saves a card group; `placeFolder` is called only when a new set is actually saved. */
  onSaveCards: (cards: CardPair[], title: string, placeFolder: () => string | null) => Promise<SavedCards>;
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

/** A picture note is saved when one of the same name holds all its pictures in order; text when title and body match. */
async function alreadySaved(notes: readonly SourceNote[]): Promise<boolean> {
  if (!notes.length) return false;
  const all = noteStore.all();
  const saved = new Set(all.map((note) => `${note.title}\n${note.body}`));
  for (const note of notes) {
    const pictures = note.pictures ?? [];
    const titles = [note.title, olderSourceTitle(note.title)];
    if (!pictures.length) {
      if (!titles.some((title) => saved.has(`${title}\n${note.body}`))) return false;
      continue;
    }
    const twins = all.filter((n) => titles.includes(n.title));
    const matches = await Promise.all(
      twins.map(async (savedNote) => {
        const ids = mediaIdsIn([savedNote.body]);
        if (ids.length !== pictures.length) return false;
        const same = await Promise.all(ids.map((id, i) => isStoredPicture(id, pictures[i] as Blob)));
        return same.every(Boolean);
      })
    );
    if (!matches.some(Boolean)) return false;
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
  const saveInFlight = useRef(false);
  const pendingDrops = useRef(0);
  const [openingDrop, setOpeningDrop] = useState(false);
  const [unconfirmed, setUnconfirmed] = useState(false);
  const intakeBlocked = saving || unconfirmed;
  const unconfirmedRef = useRef(false);
  const closeControl = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (unconfirmed && !saving) closeControl.current?.focus(); }, [unconfirmed, saving]);
  const [tooMany, setTooMany] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const nextId = useRef(1);
  const alive = useRef(true);
  const queue = useRef<Array<{ id: number; source: SourceFile }>>([]);
  const running = useRef(false);
  const controllers = useRef(new Map<number, AbortController>());

  /** Files are read one at a time, in the order given, so a big folder never freezes the page. */
  const readQueue = async () => {
    if (running.current) return;
    running.current = true;
    try {
      for (let job = queue.current.shift(); job && alive.current; job = queue.current.shift()) {
        const { id, source } = job;
        const controller = new AbortController();
        controllers.current.set(id, controller);
        const set = (change: Partial<Row>) => setRows((list) => list.map((row) => (row.id === id ? { ...row, ...change } : row)));
        let result: SourceResult;
        try {
          result = await readSource(source, (text) => alive.current && !controller.signal.aborted && set({ text }), controller.signal);
        } catch (err) {
          controllers.current.delete(id);
          if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) continue;
          throw err;
        }
        if (controller.signal.aborted) {
          controllers.current.delete(id);
          continue;
        }
        const saved = !('error' in result) && !result.groups.length && (await alreadySaved(result.notes));
        controllers.current.delete(id);
        if (!alive.current || controller.signal.aborted) continue;
        const done: Partial<Row> =
          'error' in result
            ? { state: 'error', text: result.error }
            : saved
              ? { state: 'error', text: `${source.file.name} is already saved.` }
              : { state: 'ready', notes: result.notes, groups: result.groups, text: contentsText(result.notes, result.groups, result.skipped) };
        set(done);
      }
    } finally {
      running.current = false;
    }
    if (alive.current && queue.current.length) void readQueue();
  };
  const addFiles = (sources: SourceFile[]) => {
    if (saveInFlight.current || unconfirmedRef.current) return;
    // A folder hands its files over in any order; pages of notes belong in the order they are numbered.
    const inOrder = [...sources].sort((a, b) => placeName(a).localeCompare(placeName(b), undefined, { numeric: true }));
    const taken = inOrder.slice(0, Math.max(0, MAX_SOURCE_FILES - rows.length));
    if (taken.length < sources.length) setTooMany(true);
    const added = taken.map((source) => ({ id: nextId.current++, source }));
    queue.current.push(...added);
    setRows((list) => [...list, ...added.map(({ id, source }) => ({ id, name: source.file.name, path: source.path, state: 'reading' as const, notes: [], groups: [], text: 'Reading…' }))]);
    void readQueue();
  };

  const openDrop = async (input: FileDrop) => {
    if (saveInFlight.current || unconfirmedRef.current) return;
    pendingDrops.current += 1;
    setOpeningDrop(true);
    try {
      const sources = await droppedFiles(input);
      if (alive.current) addFiles(sources);
    } catch {
      if (alive.current) showToast({ text: "Couldn't open the dropped files." });
    } finally {
      pendingDrops.current -= 1;
      if (alive.current && !pendingDrops.current) setOpeningDrop(false);
    }
  };

  const firstDrop = useRef(drop);
  useEffect(() => {
    alive.current = true;
    const back = document.activeElement;
    dialog.current?.querySelector<HTMLElement>('[data-first]')?.focus();
    const dropped = firstDrop.current;
    firstDrop.current = undefined;
    if (dropped) void openDrop(dropped);
    return () => {
      alive.current = false;
      for (const controller of controllers.current.values()) controller.abort();
      controllers.current.clear();
      queue.current = [];
      if (back instanceof HTMLElement && back.isConnected) back.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const addPaste = () => {
    if (saveInFlight.current || unconfirmedRef.current) return;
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
    if (saveInFlight.current || unconfirmedRef.current || pendingDrops.current || reading || !total) return;
    saveInFlight.current = true;
    setDragging(false);
    setSaving(true);
    const foldersBefore = new Set(folderStore.all().map((f) => f.id));
    const mediaIds: string[] = [];
    const setIds: string[] = [];
    let madeNotes: ReturnType<typeof createNotes> = [];
    let closed = false;
    try {
      const existingSelected = folderId !== null && folderPath(folderStore.all(), folderId).length > 0;
      const rootFolder = existingSelected ? folderId : null;
      const baseDepth = existingSelected ? folderPath(folderStore.all(), folderId).length : 0;
      const slots = Math.max(0, MAX_FOLDER_DEPTH - baseDepth);
      const byPath = new Map<string, string | null>();
      const placeOf = (path: readonly string[]): string | null => {
        if (!path.length) return folderId;
        // A selected folder at the deepest level holds the files directly; nothing escapes above it.
        if (slots <= 0) return rootFolder;
        const key = path.join('/');
        if (byPath.has(key)) return byPath.get(key) ?? rootFolder;
        const segments = path.length <= slots ? [...path] : slots === 1 ? [path.join(' / ')] : [path[0] as string, path.slice(1).join(' / ')];
        let parent = rootFolder;
        for (const segment of segments) {
          const made = createFolder(segment, parent);
          if (!made) break;
          parent = made.id;
        }
        byPath.set(key, parent);
        return parent;
      };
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
      madeNotes = createNotes(readyNotes.map((note, i) => ({ title: note.title, body: bodies[i], folderId: placeOf(note.folderPath) })));
      const notes = madeNotes;
      let existingSets = 0;
      let failedSets = 0;
      for (const group of ready.flatMap((row) => row.groups)) {
        const result = await onSaveCards(group.cards, group.title, () => placeOf(group.folderPath));
        if (!result) failedSets += 1;
        else if (result.created) setIds.push(result.id);
        else existingSets += 1;
      }
      const newFolders = folderStore.all().filter((f) => !foldersBefore.has(f.id));
      const keys = [
        ...(notes.length ? [NOTES_KEY] : []),
        ...(newFolders.length ? [FOLDERS_KEY] : []),
        ...(setIds.length ? [RECENT_KEY, ...setIds.map((id) => `blanklearn:set:v1:${id}`)] : []),
        ...mediaIds.map(mediaKey)
      ];
      if (keys.length) {
        let settled = false;
        try {
          for (let attempt = 0; attempt < 4; attempt += 1) {
            const tail = flushClientStorage();
            await tail;
            if (tail === flushClientStorage()) {
              settled = true;
              break;
            }
          }
        } catch {
          // Preserve optimistic entries rather than undoing already committed rows.
        }
        if (!settled || libraryEpochStale() || keys.some(hasUnconfirmedSave)) {
          unconfirmedRef.current = true;
          setUnconfirmed(true);
          return;
        }
      }
      const topFolder = newFolders.find((f) => !f.parentId || foldersBefore.has(f.parentId));
      const inOneNewFolder = newFolders.length > 0 && newFolders.filter((f) => !f.parentId || foldersBefore.has(f.parentId)).length === 1 && ready.every((row) => [...row.notes, ...row.groups].every((item) => item.folderPath.length));
      const added = notes.length + setIds.length;
      if (added && study) {
        const picks: StudyPick[] = [...notes.map((note) => ({ kind: 'note' as const, id: note.id })), ...setIds.map((id) => ({ kind: 'set' as const, id }))];
        const only = picks[0];
        if (inOneNewFolder && topFolder && picks.length > 1) chooseStudySource({ kind: 'folder', folderId: topFolder.id });
        else if (picks.length > 1) chooseStudySource({ kind: 'picks', picks });
        else if (only) chooseStudySource({ kind: 'item', choice: only });
      }
      const extras = [
        added && existingSets ? `${plural(existingSets, 'set')} ${existingSets === 1 ? 'is' : 'are'} already in Study` : null,
        failedSets ? `${plural(failedSets, 'set')} couldn't be saved` : null
      ].filter((part): part is string => part !== null);
      const addedText =
        notes.length && setIds.length && !study
          ? `Added ${itemsText(readyNotes, 0)}. ${plural(setIds.length, 'set')} ${setIds.length === 1 ? 'is' : 'are'} in Study.`
          : added
            ? `Added ${itemsText(readyNotes, setIds.length)}.`
            : existingSets
              ? `${plural(existingSets, 'set')} ${existingSets === 1 ? 'is' : 'are'} already saved.`
              : 'Nothing was added.';
      showToast({
        // The page that opens shows the notes, so any sets that came too are named with where they are.
        text: `${addedText}${extras.length ? ` ${extras.join('. ')}.` : ''}`,
        ...(added
          ? {
              undo: () => {
                noteStore.remove(...notes.map((note) => note.id));
                if (setIds.length) onDeleteSets(setIds);
                if (newFolders.length) folderStore.remove(...newFolders.map((f) => f.id));
                sweepOrphanMediaSoon(mediaIds);
              }
            }
          : {})
      });
      onClose();
      if (added) {
        if (study) onStudy();
        else onAdded(inOneNewFolder && topFolder ? topFolder.id : folderId, notes.length ? 'notes' : 'sets');
      }
      closed = true;
    } catch {
      if (madeNotes.length) noteStore.remove(...madeNotes.map((note) => note.id));
      if (setIds.length) onDeleteSets(setIds);
      const madeFolders = folderStore.all().filter((folder) => !foldersBefore.has(folder.id));
      if (madeFolders.length) folderStore.remove(...madeFolders.map((folder) => folder.id));
      sweepOrphanMediaSoon(mediaIds);
      showToast({ text: "Couldn't add those sources. Nothing was added." });
    } finally {
      if (!closed && alive.current) {
        saveInFlight.current = false;
        setSaving(false);
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!saving) onClose();
      return;
    }
    if (event.key !== 'Tab' || !dialog.current) return;
    const focusable = Array.from(dialog.current.querySelectorAll<HTMLElement>('input:not([tabindex="-1"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled)'));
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
    <div className="palette-backdrop" onMouseDown={(event) => event.target === event.currentTarget && !saving && !rows.length && !paste && onClose()}>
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
          if (saveInFlight.current || unconfirmedRef.current) return;
          addFiles(pickedFiles(pasted.map((file) => (file.name === 'image.png' ? new File([file], 'Pasted picture.png', { type: file.type }) : file))));
        }}
        onDragOver={(event) => {
          if (!Array.from(event.dataTransfer.types).includes('Files')) return;
          event.preventDefault();
          if (!saveInFlight.current && !unconfirmedRef.current) setDragging(true);
        }}
        onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && setDragging(false)}
        onDrop={(event) => {
          // Dragged text still drops into the paste box as usual.
          if (!Array.from(event.dataTransfer.types).includes('Files')) return;
          event.preventDefault();
          setDragging(false);
          if (saveInFlight.current || unconfirmedRef.current) return;
          void openDrop(takeDrop(event.dataTransfer));
        }}
      >
        <div className="add-sources-head">
          <div>
            <h2 id="add-sources-title" className="source-picker-title">
              Add sources
            </h2>
            <p className="meta">Everything for a class at once. Files are read on this device and never uploaded.</p>
          </div>
          <button type="button" ref={closeControl} className="toast-x" aria-label="Close" disabled={saving} onClick={onClose}>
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
              <button type="button" className="btn btn-primary" data-first="" disabled={intakeBlocked} onClick={() => files.current?.click()}>
                Choose files
              </button>
              <button type="button" className="btn btn-outline add-folder-button" disabled={intakeBlocked} onClick={() => folder.current?.click()}>
                Choose a folder
              </button>
              <button type="button" className="btn btn-outline" aria-expanded={pasting} disabled={intakeBlocked} onClick={() => setPasting((open) => !open)}>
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
              disabled={intakeBlocked}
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
              disabled={intakeBlocked}
              {...{ webkitdirectory: '' }}
              onChange={(event) => {
                addFiles(pickedFiles(event.target.files ?? []));
                event.target.value = '';
              }}
            />
          </div>

          {pasting && (
            <div className="add-paste">
              <input className="text-input" aria-label="Title" placeholder="Title (optional)" maxLength={110} disabled={intakeBlocked} value={pasteTitle} {...autoCapitals} onChange={(event) => setPasteTitle(event.target.value)} />
              <textarea className="text-input add-paste-text" aria-label="Pasted text" placeholder="Paste notes, an article, a transcript…" autoFocus spellCheck={false} disabled={intakeBlocked} value={paste} onChange={(event) => setPaste(event.target.value)} />
              <div className="add-paste-foot">
                <button type="button" className="btn btn-outline" disabled={intakeBlocked || !paste.trim()} onClick={addPaste}>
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
                  <button
                    type="button"
                    className="toast-x"
                    aria-label={`Remove ${row.name}`}
                    disabled={intakeBlocked}
                    onClick={() => {
                      queue.current = queue.current.filter((job) => job.id !== row.id);
                      const controller = controllers.current.get(row.id);
                      if (controller) {
                        controller.abort();
                        controllers.current.delete(row.id);
                      }
                      setRows((list) => list.filter((r) => r.id !== row.id));
                    }}
                  >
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
            {unconfirmed && <p className="meta" role="alert">
              Couldn't confirm that all sources were saved. Some may already be in your library. Close this dialog and use Retry or Export backup if the storage warning is shown. Don't add the same sources again yet.
            </p>}
            {!unconfirmed && <FolderPicker value={folderId} onChange={setFolderId} label="Save in" />}
            <span className="meta add-count" aria-live="polite">
              {saving ? "Adding sources…" : openingDrop ? "Opening dropped files…" : reading ? `Reading ${rows.filter((row) => row.state === 'reading').length} more…` : total ? itemsText(readyNotes, setCount) : 'Nothing to add yet.'}
            </span>
            <button type="button" className={`btn ${studyable || !total ? 'btn-outline' : 'btn-primary'}`} disabled={!total || openingDrop || reading || intakeBlocked} onClick={() => void save(false)}>
              Add
            </button>
            {(studyable || !total) && (
              <button type="button" className="btn btn-primary" disabled={!total || openingDrop || reading || intakeBlocked} onClick={() => void save(true)}>
                Add and study
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

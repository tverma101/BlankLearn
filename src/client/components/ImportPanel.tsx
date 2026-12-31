import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { autoCapitals } from '../autoCapitals';
import { MAX_CARDS, type CardEdits } from '../../core/facts';
import { idForSource } from '../appShared';
import { MAX_SET_BACKUP_FILE_BYTES, parseBackup, usableImportCards, type CardPair, type CardSeparator, type ImportOptions, type SetBackup, type TermSeparator } from '../cardIO';
import type { ImportedCardGroup, ImportedNoteFile, SkippedItem } from '../importFiles';
import { capTextGrowth } from '../capText';
import { buildImportPreview } from '../importPreview';
import { restoreMediaAssets } from '../media';
import { readRecent } from '../recent';
import { decodeTextFile } from '../readNotes';
import { loadProgress, type SetProgress } from '../studyStore';

// The import-file parsers (Anki, Markdown zips, Quizlet detection) load only
// when a file is opened or detection is asked for, like pdf.js for PDFs.
const loadImportFiles = () => import('../importFiles');

type Props = {
  /** "Add 12 cards" for a set, "Create set" for the library. */
  actionLabel: (count: number) => string;
  /** Ask for a title (new sets only). */
  askTitle?: boolean;
  onImport: (cards: CardPair[], title: string) => void | Promise<void>;
  /** A whole-set backup file (library only). */
  onBackup?: (backup: SetBackup) => void;
  /** Anki decks as one set per deck, in folders (library only; elsewhere decks flatten into onImport). */
  onImportMany?: (groups: ImportedCardGroup[]) => void;
  /** A Markdown-export zip as notes, folders kept (library only). */
  onImportNotes?: (notes: ImportedNoteFile[]) => void;
  onCancel: () => void;
  /** How many more cards the target set can take; a new set has room for MAX_CARDS. */
  room?: number;
  /** Cards the target set already has; rows repeating one are dropped like repeats within the paste. */
  existing?: readonly CardPair[];
};

const TERM_LABEL: Record<TermSeparator, string> = { tab: 'Tab', comma: 'Comma', custom: 'Custom' };
const CARD_LABEL: Record<CardSeparator, string> = { newline: 'New line', semicolon: 'Semicolon', custom: 'Custom' };
const MAX_FILE_BYTES = 512 * 1024;

type FilePreview =
  | { kind: 'anki'; groups: ImportedCardGroup[]; skipped: SkippedItem[] }
  | { kind: 'notes'; notes: ImportedNoteFile[]; skipped: SkippedItem[] };

const editsCount = (e: CardEdits) => (e.added?.length ?? 0) + (e.deleted?.length ?? 0) + Object.keys(e.changed ?? {}).length;

const hasLocalStudyData = (p: SetProgress) =>
  editsCount(p.edits) > 0 ||
  p.starred.length > 0 ||
  p.known.length > 0 ||
  p.learning.length > 0 ||
  Object.keys(p.mastery).length > 0 ||
  Object.keys(p.review).length > 0 ||
  p.attempts.length > 0 ||
  p.testBest !== null ||
  p.matchBest !== null ||
  Boolean(p.testDraft || p.recallDraft);

type BackupConflict = { title: string; changes: string[] };

/** Restoring matching notes can take the backup's settings even when it has no progress. */
function backupConflict(backup: SetBackup): BackupConflict | null {
  const list = readRecent() ?? [];
  const setId = idForSource(list, backup.sourceMarkdown);
  const existing = list.find((row) => row.id === setId);
  if (!existing) return null;

  const changes: string[] = [];
  const difficultyDiffers = existing.difficulty !== backup.difficulty;
  const overridesDiffer = JSON.stringify(existing.overrides) !== JSON.stringify(backup.overrides);
  if (difficultyDiffers) changes.push(`Difficulty: ${existing.difficulty} → ${backup.difficulty}.`);
  if (overridesDiffer) {
    changes.push(backup.overrides
      ? existing.overrides ? 'Replace the set’s manual blank choices.' : 'Apply the backup’s manual blank choices.'
      : 'Remove the set’s manual blank choices.');
  }
  if (difficultyDiffers || overridesDiffer) changes.push('The number of blanks may change when they’re regenerated.');
  // An older backup omitting an exam field leaves the set's stored value in place.
  if (backup.examDate !== undefined && backup.examDate !== existing.examDate) changes.push(`New exam date: ${backup.examDate}.`);
  if (backup.examCapacity !== undefined && backup.examCapacity !== existing.examCapacity) {
    changes.push(`New exam review limit: ${backup.examCapacity} reviews per day.`);
  }

  const local = loadProgress(setId);
  const editsDiffer = JSON.stringify(backup.edits) !== JSON.stringify(local.edits);
  return changes.length || (hasLocalStudyData(local) && (backup.progress || editsDiffer))
    ? { title: existing.title, changes }
    : null;
}

const cardCount = (n: number) => `${n} ${n === 1 ? 'card' : 'cards'}`;

const SET_FULL = `This set is full (${MAX_CARDS} cards at most). Delete cards or import into another set.`;

/** Why `count` cards can't go into a set with `room` left, or null when they fit. */
export function overCapacity(count: number, room: number, source: 'import' | 'backup' = 'import'): string | null {
  if (room <= 0) return SET_FULL;
  if (count <= room) return null;
  return source === 'backup'
    ? `This backup has ${cardCount(count)} but the set has room for ${room}. Import it as a new set from Sets and quizzes instead.`
    : `This import has ${cardCount(count)} but the set has room for ${room}. Remove rows or split it into another set.`;
}

/** Paste or open cards from other tools, with a live preview before anything is saved. */
export default function ImportPanel({ actionLabel, askTitle, onImport, onBackup, onImportMany, onImportNotes, onCancel, room = MAX_CARDS, existing }: Props) {
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [options, setOptions] = useState<ImportOptions>({ term: 'tab', card: 'newline', customTerm: ' - ', customCard: '\n\n' });
  const [error, setError] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<FilePreview | null>(null);
  const [backupPreview, setBackupPreview] = useState<{ backup: SetBackup; conflict: BackupConflict } | null>(null);
  const [detectedNote, setDetectedNote] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  // An import saves asynchronously; keep it single-flight so a double-click
  // cannot create the set (or add the cards) twice.
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const startImport = (task: () => void | Promise<void>) => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    // Run the save now (the click's own work), and keep the guard until any
    // async part settles so a second click cannot start another.
    const finish = () => {
      savingRef.current = false;
      setSaving(false);
    };
    let result: void | Promise<void>;
    try {
      result = task();
    } catch (error) {
      finish();
      throw error;
    }
    void Promise.resolve(result).finally(finish);
  };
  const file = useRef<HTMLInputElement>(null);
  // Sequence of the newest file read / detection started here. Anything a
  // slower earlier read finishes is stale once a newer pick, edit or
  // separator choice has bumped it, and must not replace the newer state.
  const opRef = useRef(0);
  useEffect(() => () => { opRef.current += 1; }, []);
  const invalidatePending = () => {
    opRef.current += 1;
    setReading(false);
    return opRef.current;
  };
  const isCurrent = (op: number) => op === opRef.current;
  const id = useId();
  // Keep ordinary pastes immediate. Large inputs settle off the UI thread,
  // once typing pauses, rather than re-filtering every row on every edit.
  const input = useMemo(() => ({ text, options, existing, room }), [text, options, existing, room]);
  const large = text.length > 16 * 1024;
  const [asyncPreview, setAsyncPreview] = useState<{
    input: typeof input;
    preview: ReturnType<typeof buildImportPreview>;
  } | null>(null);
  const syncPreview = useMemo(() => large ? null : buildImportPreview(input), [input, large]);
  const preview = large ? (asyncPreview?.input === input ? asyncPreview.preview : null) : syncPreview;
  const cards = preview?.cards ?? [];
  const count = preview?.count ?? 0;
  const skipped = preview?.skipped ?? 0;

  useEffect(() => {
    if (!large || filePreview || backupPreview) return;
    let worker: Worker | undefined;
    let current = true;
    const fallback = () => {
      if (!current) return;
      worker?.terminate();
      worker = undefined;
      setAsyncPreview({ input, preview: buildImportPreview(input) });
    };
    const timer = setTimeout(() => {
      try {
        worker = new Worker(new URL('../importPreview.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (event: MessageEvent<ReturnType<typeof buildImportPreview>>) => {
          if (current) setAsyncPreview({ input, preview: event.data });
          worker?.terminate();
        };
        worker.onerror = fallback;
        worker.postMessage(input);
      } catch {
        fallback();
      }
    }, 180);
    return () => {
      current = false;
      clearTimeout(timer);
      worker?.terminate();
    };
  }, [input, large, filePreview, backupPreview]);
  const tooMany = overCapacity(count, room);
  const left = room - count;

  // An Anki file: one group per deck, each filtered on its own (a new set per
  // deck drops its own repeats). Without onImportMany the decks flatten into
  // this set's import instead.
  const usableGroups = useMemo(
    () =>
      filePreview?.kind === 'anki'
        ? filePreview.groups.map((group) => {
            const kept = onImportMany ? usableImportCards(group.cards) : usableImportCards(group.cards, existing);
            return { ...group, cards: kept.cards, dropped: kept.dropped };
          })
        : [],
    [filePreview, onImportMany, existing]
  );
  const groupCardTotal = usableGroups.reduce((sum, group) => sum + group.cards.length, 0);
  const groupSkipped = filePreview ? filePreview.skipped.length + usableGroups.reduce((sum, g) => sum + g.dropped, 0) : 0;
  // Flattened into one set (no onImportMany), capacity is checked on the total.
  const flatUsable = useMemo(() => usableImportCards(usableGroups.flatMap((g) => g.cards), existing), [usableGroups, existing]);
  const groupTooMany = !filePreview || filePreview.kind !== 'anki' ? null : onImportMany ? (usableGroups.map((g) => overCapacity(g.cards.length, room)).find(Boolean) ?? null) : overCapacity(flatUsable.cards.length, room);

  const detectQuizlet = async (source: string, op: number) => {
    const { detectQuizletImport } = await loadImportFiles();
    if (!isCurrent(op)) return false;
    const detected = detectQuizletImport(source);
    if (!detected.cards.length) return false;
    setOptions(detected.options);
    const termLabel = detected.options.term === 'custom' ? `\u201C${detected.options.customTerm}\u201D` : TERM_LABEL[detected.options.term];
    const cardLabel = detected.options.card === 'custom' ? 'blank lines' : CARD_LABEL[detected.options.card];
    setDetectedNote(`Detected ${termLabel} between term and definition, and ${cardLabel.toLowerCase()} between cards. Change them below if that's wrong.`);
    return true;
  };

  const openFile = async (picked: File | undefined) => {
    if (!picked) return;
    const op = invalidatePending();
    setError(null);
    setDetectedNote(null);
    setFilePreview(null);
    setBackupPreview(null);
    if (/\.(apkg|zip)$/i.test(picked.name)) {
      setReading(true);
      let ImportFileErrorCtor: typeof import('../importFiles').ImportFileError | undefined;
      try {
        const { parseImportZip, ImportFileError, MAX_IMPORT_FILE_BYTES } = await loadImportFiles();
        if (!isCurrent(op)) return;
        ImportFileErrorCtor = ImportFileError;
        if (picked.size > MAX_IMPORT_FILE_BYTES) {
          setError(`${picked.name} is ${(picked.size / 1024 / 1024).toFixed(1)} MB; the limit is 10 MB.`);
          return;
        }
        const bytes = new Uint8Array(await picked.arrayBuffer());
        if (!isCurrent(op)) return;
        const parsedZip = await parseImportZip(bytes, picked.name.replace(/\.[^.]+$/, ''));
        if (!isCurrent(op)) return;
        if (parsedZip.kind === 'notes') {
          if (!onImportNotes) {
            setError(`${picked.name} is a Markdown export. It imports as notes from Sets and quizzes — one note per file, long files split into parts, folders kept.`);
            return;
          }
          setFilePreview({ kind: 'notes', notes: parsedZip.notes, skipped: parsedZip.skipped });
        } else {
          setFilePreview({ kind: 'anki', groups: parsedZip.groups, skipped: parsedZip.skipped });
        }
      } catch (err) {
        if (isCurrent(op)) {
          setError(ImportFileErrorCtor && err instanceof ImportFileErrorCtor ? `${picked.name} ${err.message}.` : `Couldn't read ${picked.name}.`);
        }
      } finally {
        if (isCurrent(op)) setReading(false);
      }
      return;
    }
    if (/\.(docx|pdf|pptx)$/i.test(picked.name)) {
      setError(`${picked.name} is a notes file. Use Add sources for it. For Google Docs, download it as .docx first.`);
      return;
    }
    const isSetBackup = /\.json$/i.test(picked.name);
    const maxBytes = isSetBackup ? MAX_SET_BACKUP_FILE_BYTES : MAX_FILE_BYTES;
    if (picked.size > maxBytes) {
      const limit = isSetBackup ? '60 MB' : '512 KB';
      setError(`${picked.name} is ${Math.ceil(picked.size / 1024)} KB; the limit is ${limit}.`);
      return;
    }
    setReading(true);
    try {
      let content: string;
      try {
        content = decodeTextFile(new Uint8Array(await picked.arrayBuffer())).replace(/^\uFEFF/, '');
      } catch {
        if (isCurrent(op)) setError(`Couldn’t read ${picked.name}. Pick the file again or paste the cards.`);
        return;
      }
      if (!isCurrent(op)) return;
      if (content.includes('\u0000')) {
        setError(`${picked.name} doesn't look like a text file.`);
        return;
      }
      const backup = /\.json$/i.test(picked.name) ? parseBackup(content) : null;
      if (backup) {
        if (onBackup) {
          // Library restore can land on a set already here. When that set has
          // settings, progress or hand edits the restore would change, preview it and
          // wait for a confirm instead of overwriting silently.
          const conflict = backupConflict(backup);
          if (conflict) {
            setBackupPreview({ backup, conflict });
            return;
          }
          onBackup(backup);
        } else {
          // A backup's cards skip the preview, so check they fit before adding them.
          const full = overCapacity(backup.cards.length, room, 'backup');
          if (full) setError(full);
          else {
            // Card images live outside the card text; restore them or the cards show missing images.
            restoreMediaAssets(backup.media);
            onImport(backup.cards, backup.title);
          }
        }
        return;
      }
      if (/\.json$/i.test(picked.name)) {
        setError(`${picked.name} isn't a BlankLearn set backup.`);
        return;
      }
      // Functional update: a title typed while the file read must not be replaced.
      if (askTitle) setTitle((t) => t || picked.name.replace(/\.[^.]+$/, ''));
      setText(content);
      if (/\.csv$/i.test(picked.name)) setOptions((o) => ({ ...o, term: 'comma', card: 'newline' }));
      else if (/\.tsv$/i.test(picked.name)) setOptions((o) => ({ ...o, term: 'tab', card: 'newline' }));
      else if (/\.txt$/i.test(picked.name)) {
        await detectQuizlet(content, op).catch(() => {
          if (isCurrent(op)) setDetectedNote('Choose the separators below to preview this file.');
        });
      }
    } finally {
      if (isCurrent(op)) setReading(false);
    }
  };

  const confirmBackup = () => {
    if (!backupPreview) return;
    const { backup, conflict } = backupPreview;
    const current = backupConflict(backup);
    // A library edit in another tab can introduce an overwrite not shown in this preview.
    if (current && JSON.stringify(current) !== JSON.stringify(conflict)) {
      setBackupPreview({ backup, conflict: current });
      return;
    }
    setBackupPreview(null);
    onBackup?.(backup);
  };

  const importFilePreview = () => {
    if (!filePreview) return;
    startImport(() => {
      if (filePreview.kind === 'notes') return onImportNotes?.(filePreview.notes);
      const groups = usableGroups.filter((g) => g.cards.length > 0);
      if (onImportMany) return onImportMany(groups.map(({ title, folderPath, cards }) => ({ title, folderPath, cards })));
      return onImport(flatUsable.cards, title.trim());
    });
  };

  return (
    <section className="card sheet import-panel" aria-labelledby={`${id}-heading`}>
      <div className="card-head">
        <h3 id={`${id}-heading`} className="card-title">
          Import cards
        </h3>
        <button type="button" className="btn btn-link" disabled={reading} onClick={() => file.current?.click()}>
          {reading ? 'Reading…' : 'Open file'}
        </button>
        <input
          ref={file}
          type="file"
          className="sr-only"
          tabIndex={-1}
          aria-label="Cards file"
          accept=".csv,.tsv,.txt,.json,.apkg,.zip,text/plain,text/csv,application/json,application/zip,application/x-zip-compressed"
          onChange={(event) => {
            void openFile(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
      </div>
      {askTitle && (
        <label className="import-title">
          <span className="field-label">Title</span>
          <input className="text-input" value={title} {...autoCapitals} onChange={(e) => setTitle(e.target.value)} placeholder="Imported cards" />
        </label>
      )}
      <label className="sr-only" htmlFor={`${id}-text`}>
        Cards to import
      </label>
      <textarea
        id={`${id}-text`}
        className="feedback-input import-text"
        value={text}
        rows={6}
        spellCheck={false}
        placeholder={'term\tdefinition\nterm\tdefinition\n\nPaste from a spreadsheet or Quizlet Export, or open a .csv, .tsv, .txt, Anki .apkg, Markdown-export .zip or set backup .json. For PDFs, slides and Word files, use Add sources instead.'}
        onChange={(e) => {
          // Typing is newer than any file read or detection still pending.
          invalidatePending();
          setBackupPreview(null);
          // Keep the same cap as card files before queueing the preview.
          const capped = capTextGrowth(e.target.value, text, MAX_FILE_BYTES);
          setText(capped);
          setError(
            capped.length < e.target.value.length
              ? 'Pasted text is capped at 512 KB, the same limit as an imported file. Split it into smaller imports.'
              : null
          );
          setFilePreview(null);
        }}
      />
      <div className="opt-row" role="group" aria-label="Between term and definition">
        <span className="field-label">Between term and definition</span>
        {(Object.keys(TERM_LABEL) as TermSeparator[]).map((sep) => (
          <button key={sep} type="button" className={`seg${options.term === sep ? ' is-on' : ''}`} aria-pressed={options.term === sep} onClick={() => { invalidatePending(); setOptions((o) => ({ ...o, term: sep })); setDetectedNote(null); }}>
            {TERM_LABEL[sep]}
          </button>
        ))}
        {options.term === 'custom' && (
          <input className="text-input sep-input" aria-label="Custom separator between term and definition" value={options.customTerm} onChange={(e) => { invalidatePending(); setOptions((o) => ({ ...o, customTerm: e.target.value })); }} />
        )}
      </div>
      <div className="opt-row" role="group" aria-label="Between cards">
        <span className="field-label">Between cards</span>
        {(Object.keys(CARD_LABEL) as CardSeparator[]).map((sep) => (
          <button key={sep} type="button" className={`seg${options.card === sep ? ' is-on' : ''}`} aria-pressed={options.card === sep} onClick={() => { invalidatePending(); setOptions((o) => ({ ...o, card: sep })); setDetectedNote(null); }}>
            {CARD_LABEL[sep]}
          </button>
        ))}
        {options.card === 'custom' && (
          <input
            className="text-input sep-input"
            aria-label="Custom separator between cards"
            value={options.customCard?.replace(/\n/g, '\\n')}
            onChange={(e) => { invalidatePending(); setOptions((o) => ({ ...o, customCard: e.target.value.replace(/\\n/g, '\n') })); }}
          />
        )}
      </div>

      <div className="opt-row">
        <button
          type="button"
          className="btn btn-link"
          disabled={!text.trim()}
          onClick={() => {
            const op = invalidatePending();
            void detectQuizlet(text, op).catch(() => false).then((found) => {
              if (!isCurrent(op)) return;
              if (!found) setDetectedNote("Couldn't detect separators in this text. Set them below by hand.");
            });
          }}
        >
          Detect Quizlet Export separators
        </button>
      </div>
      {detectedNote && <p className="meta">{detectedNote}</p>}

      {backupPreview && (
        <div className="import-preview" aria-live="polite">
          <p className="meta">
            Backup {'\u201C'}
            {backupPreview.backup.title || backupPreview.conflict.title}
            {'\u201D'} — {cardCount(backupPreview.backup.cards.length)}
            {backupPreview.backup.progress ? ' · saved progress included' : ''}
          </p>
          <p className="meta">
            A set with these notes ({'\u201C'}
            {backupPreview.conflict.title}
            {'\u201D'}) already exists. Restoring merges progress and keeps hand edits that exist only here. Where the same card was
            edited in both copies, the backup’s version takes precedence.
          </p>
          {backupPreview.conflict.changes.length > 0 && (
            <ul className="meta">
              {backupPreview.conflict.changes.map((change) => <li key={change}>{change}</li>)}
            </ul>
          )}
          <button type="button" className="btn btn-link" onClick={() => setBackupPreview(null)}>
            Keep existing set
          </button>
        </div>
      )}

      {filePreview?.kind === 'anki' && (
        <div className="import-preview" aria-live="polite">
          <p className="meta">
            {cardCount(groupCardTotal)} in {usableGroups.length} {usableGroups.length === 1 ? 'deck' : 'decks'}
            {onImportMany ? ' — one set per deck, in its folder' : ' — added to this set'}
            {groupSkipped > 0 && ` · ${groupSkipped} will be skipped`}
          </p>
          <ul className="lead-list">
            {usableGroups.map((group, i) => (
              <li key={i} className="lead card-row is-plain">
                <span className="lead-title">{[...group.folderPath, group.title].join(' / ')}</span>
                <span className="card-def">{cardCount(group.cards.length)}</span>
              </li>
            ))}
          </ul>
          {filePreview.skipped.length > 0 && (
            <div>
              <p className="meta">Skipped from the file:</p>
              <ul className="lead-list">
                {filePreview.skipped.slice(0, 5).map((item, i) => (
                  <li key={i} className="lead card-row is-plain">
                    <span className="lead-title">{item.name}</span>
                    <span className="card-def">{item.reason}</span>
                  </li>
                ))}
                {filePreview.skipped.length > 5 && <li className="lead card-row is-plain">and {filePreview.skipped.length - 5} more</li>}
              </ul>
            </div>
          )}
        </div>
      )}
      {filePreview?.kind === 'notes' && (
        <div className="import-preview" aria-live="polite">
          <p className="meta">
            {filePreview.notes.length} {filePreview.notes.length === 1 ? 'note' : 'notes'} — folders kept; long files split into parts when needed
            {filePreview.skipped.length > 0 && ` · ${filePreview.skipped.length} will be skipped`}
          </p>
          <ul className="lead-list">
            {filePreview.notes.slice(0, 6).map((note, i) => (
              <li key={i} className="lead card-row is-plain">
                <span className="lead-title">{[...note.folderPath, note.title].join(' / ')}</span>
              </li>
            ))}
          </ul>
          {filePreview.notes.length > 6 && <p className="meta">and {filePreview.notes.length - 6} more</p>}
          {filePreview.skipped.length > 0 && (
            <div>
              <p className="meta">Skipped from the zip:</p>
              <ul className="lead-list">
                {filePreview.skipped.slice(0, 5).map((item, i) => (
                  <li key={i} className="lead card-row is-plain">
                    <span className="lead-title">{item.name}</span>
                    <span className="card-def">{item.reason}</span>
                  </li>
                ))}
                {filePreview.skipped.length > 5 && <li className="lead card-row is-plain">and {filePreview.skipped.length - 5} more</li>}
              </ul>
            </div>
          )}
        </div>
      )}

      {!preview && !filePreview && !backupPreview && <p className="meta" role="status">Updating preview…</p>}
      {preview && text.trim() && !filePreview && !backupPreview && (
        <div className="import-preview" aria-live="polite">
          <p className="meta">
            {cardCount(count)}
            {!tooMany && count > 0 && (left > 0 ? ` · room for ${left} more` : ' · fills the set')}
            {skipped > 0 && ` · ${skipped} ${skipped === 1 ? 'line will' : 'lines will'} be skipped`}
          </p>
          <ul className="lead-list">
            {cards.slice(0, 6).map((card, i) => (
              <li key={i} className="lead card-row is-plain">
                <span className="lead-title">{card.term}</span>
                <span className="card-def">{card.definition}</span>
              </li>
            ))}
          </ul>
          {count > 6 && <p className="meta">and {count - 6} more</p>}
        </div>
      )}
      {tooMany && !filePreview && !backupPreview && (text.trim() || room <= 0) && (
        <p className="field-error" role="alert">
          {tooMany}
        </p>
      )}
      {groupTooMany && filePreview?.kind === 'anki' && (
        <p className="field-error" role="alert">
          {groupTooMany}
        </p>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="card-foot">
        <div className="btn-row">
          {backupPreview ? (
            <button type="button" className="btn btn-primary" onClick={confirmBackup}>
              Restore backup
            </button>
          ) : filePreview?.kind === 'notes' ? (
            <button type="button" className="btn btn-primary" disabled={saving || filePreview.notes.length === 0} onClick={importFilePreview}>
              Import {filePreview.notes.length} {filePreview.notes.length === 1 ? 'note' : 'notes'}
            </button>
          ) : filePreview?.kind === 'anki' ? (
            <button type="button" className="btn btn-primary" disabled={saving || groupCardTotal === 0 || Boolean(groupTooMany)} onClick={importFilePreview}>
              {actionLabel(onImportMany ? groupCardTotal : flatUsable.cards.length)}
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={reading || saving || count === 0 || Boolean(tooMany)} onClick={() => { if (preview) startImport(() => onImport(cards, title.trim())); }}>
              {actionLabel(count)}
            </button>
          )}
          <button type="button" className="btn btn-link" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </section>
  );
}

import { useId, useMemo, useRef, useState } from 'react';
import { MAX_CARDS } from '../../core/facts';
import { MAX_SET_BACKUP_FILE_BYTES, parseBackup, parseImport, usableImportCards, type CardPair, type CardSeparator, type ImportOptions, type SetBackup, type TermSeparator } from '../cardIO';
import type { ImportedCardGroup, ImportedNoteFile, SkippedItem } from '../importFiles';
import { capTextGrowth } from '../capText';
import { restoreMediaAssets } from '../media';
import { decodeTextFile } from '../readNotes';

// The import-file parsers (Anki, Markdown zips, Quizlet detection) load only
// when a file is opened or detection is asked for, like pdf.js for PDFs.
const loadImportFiles = () => import('../importFiles');

type Props = {
  /** "Add 12 cards" for a set, "Create set" for the library. */
  actionLabel: (count: number) => string;
  /** Ask for a title (new sets only). */
  askTitle?: boolean;
  onImport: (cards: CardPair[], title: string) => void;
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

const cardCount = (n: number) => `${n} ${n === 1 ? 'card' : 'cards'}`;

const SET_FULL = `This set is full (${MAX_CARDS} cards at most). Delete cards or import into another set.`;

/** Why `count` cards can't go into a set with `room` left, or null when they fit. */
export function overCapacity(count: number, room: number, source: 'import' | 'backup' = 'import'): string | null {
  if (room <= 0) return SET_FULL;
  if (count <= room) return null;
  return source === 'backup'
    ? `This backup has ${cardCount(count)} but the set has room for ${room}. Import it as a new set from the Library instead.`
    : `This import has ${cardCount(count)} but the set has room for ${room}. Remove rows or split it into another set.`;
}

/** Paste or open cards from other tools, with a live preview before anything is saved. */
export default function ImportPanel({ actionLabel, askTitle, onImport, onBackup, onImportMany, onImportNotes, onCancel, room = MAX_CARDS, existing }: Props) {
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [options, setOptions] = useState<ImportOptions>({ term: 'tab', card: 'newline', customTerm: ' - ', customCard: '\n\n' });
  const [error, setError] = useState<string | null>(null);
  const [filePreview, setFilePreview] = useState<FilePreview | null>(null);
  const [detectedNote, setDetectedNote] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const id = useId();
  const parsed = useMemo(() => parseImport(text, options), [text, options]);
  // The preview counts only rows that survive saving (no answer stated in the
  // prompt, no repeated term or definition), so it never overpromises.
  const usable = useMemo(() => usableImportCards(parsed.cards, existing), [parsed.cards, existing]);
  const skipped = parsed.skipped + usable.dropped;
  const tooMany = overCapacity(usable.cards.length, room);
  const left = room - usable.cards.length;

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

  const detectQuizlet = async (source: string) => {
    const { detectQuizletImport } = await loadImportFiles();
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
    setError(null);
    setDetectedNote(null);
    setFilePreview(null);
    if (/\.(apkg|zip)$/i.test(picked.name)) {
      setReading(true);
      let ImportFileErrorCtor: typeof import('../importFiles').ImportFileError | undefined;
      try {
        const { parseImportZip, ImportFileError, MAX_IMPORT_FILE_BYTES } = await loadImportFiles();
        ImportFileErrorCtor = ImportFileError;
        if (picked.size > MAX_IMPORT_FILE_BYTES) {
          setError(`${picked.name} is ${(picked.size / 1024 / 1024).toFixed(1)} MB; the limit is 10 MB.`);
          return;
        }
        const bytes = new Uint8Array(await picked.arrayBuffer());
        const parsedZip = await parseImportZip(bytes, picked.name.replace(/\.[^.]+$/, ''));
        if (parsedZip.kind === 'notes') {
          if (!onImportNotes) {
            setError(`${picked.name} is a Markdown export. It imports as notes from the Library — one note per file, folders kept.`);
            return;
          }
          setFilePreview({ kind: 'notes', notes: parsedZip.notes, skipped: parsedZip.skipped });
        } else {
          setFilePreview({ kind: 'anki', groups: parsedZip.groups, skipped: parsedZip.skipped });
        }
      } catch (err) {
        setError(ImportFileErrorCtor && err instanceof ImportFileErrorCtor ? `${picked.name} ${err.message}.` : `Couldn't read ${picked.name}.`);
      } finally {
        setReading(false);
      }
      return;
    }
    if (/\.(docx|pdf)$/i.test(picked.name)) {
      setError(`${picked.name} is a notes file. Open it with New set instead — for Google Docs, download it as .docx first, which already works there.`);
      return;
    }
    const isSetBackup = /\.json$/i.test(picked.name);
    const maxBytes = isSetBackup ? MAX_SET_BACKUP_FILE_BYTES : MAX_FILE_BYTES;
    if (picked.size > maxBytes) {
      const limit = isSetBackup ? '60 MB' : '512 KB';
      setError(`${picked.name} is ${Math.ceil(picked.size / 1024)} KB; the limit is ${limit}.`);
      return;
    }
    const content = decodeTextFile(new Uint8Array(await picked.arrayBuffer())).replace(/^\uFEFF/, '');
    if (content.includes('\u0000')) {
      setError(`${picked.name} doesn't look like a text file.`);
      return;
    }
    const backup = /\.json$/i.test(picked.name) ? parseBackup(content) : null;
    if (backup) {
      if (onBackup) onBackup(backup);
      else {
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
    if (/\.csv$/i.test(picked.name)) setOptions((o) => ({ ...o, term: 'comma', card: 'newline' }));
    else if (/\.tsv$/i.test(picked.name)) setOptions((o) => ({ ...o, term: 'tab', card: 'newline' }));
    else if (/\.txt$/i.test(picked.name)) void detectQuizlet(content);
    if (askTitle && !title) setTitle(picked.name.replace(/\.[^.]+$/, ''));
    setText(content);
  };

  const importFilePreview = () => {
    if (!filePreview) return;
    if (filePreview.kind === 'notes') {
      onImportNotes?.(filePreview.notes);
      return;
    }
    const groups = usableGroups.filter((g) => g.cards.length > 0);
    if (onImportMany) onImportMany(groups.map(({ title, folderPath, cards }) => ({ title, folderPath, cards })));
    else onImport(flatUsable.cards, title.trim());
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
          <input className="text-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Imported cards" />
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
        placeholder={'term\tdefinition\nterm\tdefinition\n\nPaste from a spreadsheet or Quizlet Export, or open a .csv, .tsv, .txt, Anki .apkg, Markdown-export .zip or set backup .json. Google Docs: download as .docx and open it as notes.'}
        onChange={(e) => {
          // Pasted text is parsed on every keystroke; cap it at the file
          // limit so a huge paste cannot freeze the panel.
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
          <button key={sep} type="button" className={`seg${options.term === sep ? ' is-on' : ''}`} aria-pressed={options.term === sep} onClick={() => { setOptions((o) => ({ ...o, term: sep })); setDetectedNote(null); }}>
            {TERM_LABEL[sep]}
          </button>
        ))}
        {options.term === 'custom' && (
          <input className="text-input sep-input" aria-label="Custom separator between term and definition" value={options.customTerm} onChange={(e) => setOptions((o) => ({ ...o, customTerm: e.target.value }))} />
        )}
      </div>
      <div className="opt-row" role="group" aria-label="Between cards">
        <span className="field-label">Between cards</span>
        {(Object.keys(CARD_LABEL) as CardSeparator[]).map((sep) => (
          <button key={sep} type="button" className={`seg${options.card === sep ? ' is-on' : ''}`} aria-pressed={options.card === sep} onClick={() => { setOptions((o) => ({ ...o, card: sep })); setDetectedNote(null); }}>
            {CARD_LABEL[sep]}
          </button>
        ))}
        {options.card === 'custom' && (
          <input
            className="text-input sep-input"
            aria-label="Custom separator between cards"
            value={options.customCard?.replace(/\n/g, '\\n')}
            onChange={(e) => setOptions((o) => ({ ...o, customCard: e.target.value.replace(/\\n/g, '\n') }))}
          />
        )}
      </div>

      <div className="opt-row">
        <button
          type="button"
          className="btn btn-link"
          disabled={!text.trim()}
          onClick={() => {
            void detectQuizlet(text).then((found) => {
              if (!found) setDetectedNote("Couldn't detect separators in this text. Set them below by hand.");
            });
          }}
        >
          Detect Quizlet Export separators
        </button>
      </div>
      {detectedNote && <p className="meta">{detectedNote}</p>}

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
            {filePreview.notes.length} {filePreview.notes.length === 1 ? 'note' : 'notes'} — one per file, folders kept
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

      {text.trim() && !filePreview && (
        <div className="import-preview" aria-live="polite">
          <p className="meta">
            {cardCount(usable.cards.length)}
            {!tooMany && usable.cards.length > 0 && (left > 0 ? ` · room for ${left} more` : ' · fills the set')}
            {skipped > 0 && ` · ${skipped} ${skipped === 1 ? 'line will' : 'lines will'} be skipped`}
          </p>
          <ul className="lead-list">
            {usable.cards.slice(0, 6).map((card, i) => (
              <li key={i} className="lead card-row is-plain">
                <span className="lead-title">{card.term}</span>
                <span className="card-def">{card.definition}</span>
              </li>
            ))}
          </ul>
          {usable.cards.length > 6 && <p className="meta">and {usable.cards.length - 6} more</p>}
        </div>
      )}
      {tooMany && !filePreview && (text.trim() || room <= 0) && (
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
          {filePreview?.kind === 'notes' ? (
            <button type="button" className="btn btn-primary" disabled={filePreview.notes.length === 0} onClick={importFilePreview}>
              Import {filePreview.notes.length} {filePreview.notes.length === 1 ? 'note' : 'notes'}
            </button>
          ) : filePreview?.kind === 'anki' ? (
            <button type="button" className="btn btn-primary" disabled={groupCardTotal === 0 || Boolean(groupTooMany)} onClick={importFilePreview}>
              {actionLabel(onImportMany ? groupCardTotal : flatUsable.cards.length)}
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={usable.cards.length === 0 || Boolean(tooMany)} onClick={() => onImport(usable.cards, title.trim())}>
              {actionLabel(usable.cards.length)}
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

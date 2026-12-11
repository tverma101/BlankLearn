import { useId, useMemo, useRef, useState } from 'react';
import { MAX_CARDS } from '../../core/facts';
import { parseBackup, parseImport, usableImportCards, type CardPair, type CardSeparator, type ImportOptions, type SetBackup, type TermSeparator } from '../cardIO';
import { decodeTextFile } from '../readNotes';

type Props = {
  /** "Add 12 cards" for a set, "Create set" for the library. */
  actionLabel: (count: number) => string;
  /** Ask for a title (new sets only). */
  askTitle?: boolean;
  onImport: (cards: CardPair[], title: string) => void;
  /** A whole-set backup file (library only). */
  onBackup?: (backup: SetBackup) => void;
  onCancel: () => void;
  /** How many more cards the target set can take; a new set has room for MAX_CARDS. */
  room?: number;
  /** Cards the target set already has; rows repeating one are dropped like repeats within the paste. */
  existing?: readonly CardPair[];
};

const TERM_LABEL: Record<TermSeparator, string> = { tab: 'Tab', comma: 'Comma', custom: 'Custom' };
const CARD_LABEL: Record<CardSeparator, string> = { newline: 'New line', semicolon: 'Semicolon', custom: 'Custom' };
const MAX_FILE_BYTES = 512 * 1024;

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
export default function ImportPanel({ actionLabel, askTitle, onImport, onBackup, onCancel, room = MAX_CARDS, existing }: Props) {
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [options, setOptions] = useState<ImportOptions>({ term: 'tab', card: 'newline', customTerm: ' - ', customCard: '\n\n' });
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const id = useId();
  const parsed = useMemo(() => parseImport(text, options), [text, options]);
  // The preview counts only rows that survive saving (no answer stated in the
  // prompt, no repeated term or definition), so it never overpromises.
  const usable = useMemo(() => usableImportCards(parsed.cards, existing), [parsed.cards, existing]);
  const skipped = parsed.skipped + usable.dropped;
  const tooMany = overCapacity(usable.cards.length, room);
  const left = room - usable.cards.length;

  const openFile = async (picked: File | undefined) => {
    if (!picked) return;
    setError(null);
    if (picked.size > MAX_FILE_BYTES) {
      setError(`${picked.name} is ${Math.ceil(picked.size / 1024)} KB; the limit is 512 KB.`);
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
        else onImport(backup.cards, backup.title);
      }
      return;
    }
    if (/\.json$/i.test(picked.name)) {
      setError(`${picked.name} isn't a BlankLearn set backup.`);
      return;
    }
    if (/\.csv$/i.test(picked.name)) setOptions((o) => ({ ...o, term: 'comma', card: 'newline' }));
    else if (/\.tsv$/i.test(picked.name)) setOptions((o) => ({ ...o, term: 'tab', card: 'newline' }));
    if (askTitle && !title) setTitle(picked.name.replace(/\.[^.]+$/, ''));
    setText(content);
  };

  return (
    <section className="card sheet import-panel" aria-labelledby={`${id}-heading`}>
      <div className="card-head">
        <h3 id={`${id}-heading`} className="card-title">
          Import cards
        </h3>
        <button type="button" className="btn btn-link" onClick={() => file.current?.click()}>
          Open file
        </button>
        <input
          ref={file}
          type="file"
          className="sr-only"
          tabIndex={-1}
          aria-label="Cards file"
          accept=".csv,.tsv,.txt,.json,text/plain,text/csv,application/json"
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
        placeholder={'term\tdefinition\nterm\tdefinition\n\nPaste from a spreadsheet, Quizlet or Anki export, or open a .csv, .tsv, .txt or set backup .json.'}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
      />
      <div className="opt-row" role="group" aria-label="Between term and definition">
        <span className="field-label">Between term and definition</span>
        {(Object.keys(TERM_LABEL) as TermSeparator[]).map((sep) => (
          <button key={sep} type="button" className={`seg${options.term === sep ? ' is-on' : ''}`} aria-pressed={options.term === sep} onClick={() => setOptions((o) => ({ ...o, term: sep }))}>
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
          <button key={sep} type="button" className={`seg${options.card === sep ? ' is-on' : ''}`} aria-pressed={options.card === sep} onClick={() => setOptions((o) => ({ ...o, card: sep }))}>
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

      {text.trim() && (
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
      {tooMany && (text.trim() || room <= 0) && (
        <p className="field-error" role="alert">
          {tooMany}
        </p>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="card-foot">
        <div className="btn-row">
          <button type="button" className="btn btn-primary" disabled={usable.cards.length === 0 || Boolean(tooMany)} onClick={() => onImport(usable.cards, title.trim())}>
            {actionLabel(usable.cards.length)}
          </button>
          <button type="button" className="btn btn-link" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </section>
  );
}

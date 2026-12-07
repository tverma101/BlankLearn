import { useId, useMemo, useRef, useState } from 'react';
import { parseBackup, parseImport, type CardPair, type CardSeparator, type ImportOptions, type SetBackup, type TermSeparator } from '../cardIO';

type Props = {
  /** "Add 12 cards" for a set, "Create set" for the library. */
  actionLabel: (count: number) => string;
  /** Ask for a title (new sets only). */
  askTitle?: boolean;
  onImport: (cards: CardPair[], title: string) => void;
  /** A whole-set backup file (library only). */
  onBackup?: (backup: SetBackup) => void;
  onCancel: () => void;
};

const TERM_LABEL: Record<TermSeparator, string> = { tab: 'Tab', comma: 'Comma', custom: 'Custom' };
const CARD_LABEL: Record<CardSeparator, string> = { newline: 'New line', semicolon: 'Semicolon', custom: 'Custom' };
const MAX_FILE_BYTES = 512 * 1024;

/** Paste or open cards from other tools, with a live preview before anything is saved. */
export default function ImportPanel({ actionLabel, askTitle, onImport, onBackup, onCancel }: Props) {
  const [text, setText] = useState('');
  const [title, setTitle] = useState('');
  const [options, setOptions] = useState<ImportOptions>({ term: 'tab', card: 'newline', customTerm: ' - ', customCard: '\n\n' });
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const id = useId();
  const parsed = useMemo(() => parseImport(text, options), [text, options]);

  const openFile = async (picked: File | undefined) => {
    if (!picked) return;
    setError(null);
    if (picked.size > MAX_FILE_BYTES) {
      setError(`${picked.name} is ${Math.ceil(picked.size / 1024)} KB; the limit is 512 KB.`);
      return;
    }
    const content = (await picked.text()).replace(/^﻿/, '');
    if (content.includes('\u0000')) {
      setError(`${picked.name} doesn't look like a text file.`);
      return;
    }
    const backup = /\.json$/i.test(picked.name) ? parseBackup(content) : null;
    if (backup) {
      if (onBackup) onBackup(backup);
      else onImport(backup.cards, backup.title);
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
          import cards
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
        onChange={(e) => setText(e.target.value)}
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
            {parsed.cards.length} {parsed.cards.length === 1 ? 'card' : 'cards'}
            {parsed.skipped > 0 && ` · ${parsed.skipped} ${parsed.skipped === 1 ? 'line has' : 'lines have'} no definition and will be skipped`}
          </p>
          <ul className="lead-list">
            {parsed.cards.slice(0, 6).map((card, i) => (
              <li key={i} className="lead card-row">
                <span className="lead-title">{card.term}</span>
                <span className="lead-dots" aria-hidden="true" />
                <span className="card-def">{card.definition}</span>
              </li>
            ))}
          </ul>
          {parsed.cards.length > 6 && <p className="meta">and {parsed.cards.length - 6} more</p>}
        </div>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
      <div className="card-foot">
        <div className="btn-row">
          <button type="button" className="btn btn-primary" disabled={parsed.cards.length === 0} onClick={() => onImport(parsed.cards, title.trim())}>
            {actionLabel(parsed.cards.length)}
          </button>
          <button type="button" className="btn btn-link" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </section>
  );
}

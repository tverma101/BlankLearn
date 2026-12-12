import { useId, useMemo, useRef, useState } from 'react';
import {
  addReference,
  formatReferenceBytes,
  MAX_REFERENCE_BYTES,
  referenceBytes,
  referenceFromFile,
  referenceFromPaste,
  referenceFromSet,
  referenceLabel,
  removeReference,
  sortedReferences,
  type AiReference
} from '../ai/references';
import { readNotesFile } from '../readNotes';
import { capTextGrowth } from '../capText';

type SetLike = { id: string; title: string; sourceMarkdown: string };

type Props = {
  sets: readonly SetLike[];
  value: readonly AiReference[];
  onChange: (references: AiReference[]) => void;
  /** A label for the opener, e.g. "References" or "Attach materials". */
  label?: string;
};

const ACCEPT = '.md,.markdown,.txt,.pdf,.docx,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** Files read per attach, so a huge multi-select cannot keep the picker busy for minutes. */
const MAX_ATTACH_FILES = 20;

/**
 * One picker for Create and Ask. Saved sets and local files become labelled,
 * removable references with one combined size cap. Nothing is persisted and
 * nothing is sent until the learner sends the request.
 */
export default function ReferencePicker({ sets, value, onChange, label = 'References' }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteText, setPasteText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const total = referenceBytes(value);
  const selected = new Set(value.map((r) => r.id));
  // Measuring every saved set re-encodes its full text; do it once per set
  // list, not on every render of the picker.
  const setRefs = useMemo(
    () => sets.map((set) => ({ set, reference: referenceFromSet(set) })),
    [sets]
  );
  const setsTotal = useMemo(() => setRefs.reduce((n, x) => n + x.reference.bytes, 0), [setRefs]);

  const add = (next: AiReference) => {
    const result = addReference(value, next);
    if (!result.ok) {
      setError(result.error);
      return false;
    }
    onChange(result.references);
    setError(null);
    return true;
  };

  const attachSet = (set: SetLike) => {
    const reference = referenceFromSet(set);
    if (selected.has(reference.id)) {
      onChange(removeReference(value, reference.id));
      return;
    }
    add(reference);
  };

  const attachAll = () => {
    let list = [...value];
    let why: string | null = null;
    for (const set of sets) {
      const reference = referenceFromSet(set);
      if (list.some((r) => r.id === reference.id)) continue;
      const result = addReference(list, reference);
      if (!result.ok) {
        why = result.error;
        break;
      }
      list = result.references;
    }
    if (list.length !== value.length) onChange(list);
    setError(why);
  };

  const attachFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    let list = [...value];
    const failures: string[] = [];
    // Bound the work before reading anything: at most 20 files per attach,
    // and once the combined budget is full the rest are refused unread.
    const picked = Array.from(files);
    const considered = picked.slice(0, MAX_ATTACH_FILES);
    if (picked.length > MAX_ATTACH_FILES) {
      failures.push(`${picked.length - MAX_ATTACH_FILES} more files weren't read (at most ${MAX_ATTACH_FILES} at a time).`);
    }
    for (const file of considered) {
      const remaining = MAX_REFERENCE_BYTES - referenceBytes(list);
      if (remaining <= 0) {
        failures.push(`${file.name} wasn't read because the references already use the ${formatReferenceBytes(MAX_REFERENCE_BYTES)} limit.`);
        continue;
      }
      // Plain text extracts to at least half its file bytes (UTF-16) and at
      // most twice them (Latin-1 re-encoded), so a text file over twice the
      // remaining budget cannot fit; refuse it before reading.
      if (/\.(md|markdown|txt)$/i.test(file.name) && file.size > remaining * 2) {
        failures.push(`${file.name} wasn't read because it is larger than the ${formatReferenceBytes(remaining)} left.`);
        continue;
      }
      const read = await readNotesFile(file);
      if ('error' in read) {
        failures.push(read.error);
        continue;
      }
      const reference = referenceFromFile(file.name, read.text);
      const result = addReference(list, reference);
      if (!result.ok) failures.push(result.error);
      else list = result.references;
    }
    if (list.length !== value.length) onChange(list);
    setError(failures.length ? failures.join(' ') : null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const addPaste = () => {
    const reference = referenceFromPaste(pasteTitle, pasteText);
    if (!reference.text) {
      setError('Paste some text first.');
      return;
    }
    if (add(reference)) {
      setPasteTitle('');
      setPasteText('');
    }
  };

  return (
    <div
      className="refs"
      aria-label="AI references"
      onKeyDown={(event) => {
        // Esc closes the picker itself; it must not bubble to a surrounding
        // panel (the Ask AI dock) that would close the whole panel.
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <div className="refs-head">
        <button type="button" className="btn btn-link" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {label}
          {value.length > 0 ? ` (${value.length})` : ''}
        </button>
        {(open || value.length > 0) && (
          <span className="meta">
            {formatReferenceBytes(total)} / {formatReferenceBytes(MAX_REFERENCE_BYTES)}
          </span>
        )}
      </div>

      {value.length > 0 && (
        <ul className="refs-chips" aria-label="Attached references">
          {sortedReferences(value).map((reference) => (
            <li key={reference.id} className="ref-chip" title={`${referenceLabel(reference)} · ${formatReferenceBytes(reference.bytes)}`}>
              <span className="ref-chip-text">{referenceLabel(reference)}</span>
              <span className="meta">{formatReferenceBytes(reference.bytes)}</span>
              <button
                type="button"
                className="as-chip-x"
                aria-label={`Remove reference ${reference.title}`}
                onClick={() => onChange(removeReference(value, reference.id))}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <div className="refs-panel">
          {sets.length > 0 && (
            <section aria-label="Saved materials">
              <div className="refs-row">
                <strong className="refs-title">Saved materials</strong>
                <button type="button" className="btn btn-link btn-sm" onClick={attachAll}>
                  Attach all ({sets.length})
                </button>
                <span className="meta">
                  {formatReferenceBytes(setsTotal)} total
                </span>
              </div>
              <ul className="refs-sets">
                {setRefs.map(({ set, reference }) => (
                    <li key={set.id}>
                      <label className="refs-check">
                        <input type="checkbox" checked={selected.has(reference.id)} onChange={() => attachSet(set)} />
                        <span>{set.title}</span>
                        <span className="meta">{formatReferenceBytes(reference.bytes)}</span>
                      </label>
                    </li>
                  ))}
              </ul>
            </section>
          )}

          <section aria-label="Files">
            <div className="refs-row">
              <strong className="refs-title">Files</strong>
              <input
                ref={fileRef}
                id={`${id}-files`}
                className="sr-only"
                type="file"
                multiple
                accept={ACCEPT}
                onChange={(event) => void attachFiles(event.target.files)}
              />
              <button type="button" className="btn btn-outline btn-sm" onClick={() => fileRef.current?.click()}>
                Choose .md, .txt, .pdf or .docx
              </button>
            </div>
            <p className="meta">Text is read in this browser. A bad file is named; the others stay attached.</p>
          </section>

          <section aria-label="Pasted text">
            <strong className="refs-title">Paste text</strong>
            <input
              className="text-input"
              aria-label="Reference title"
              placeholder="Title (optional)"
              value={pasteTitle}
              onChange={(event) => setPasteTitle(event.target.value)}
            />
            <textarea
              className="text-input refs-paste"
              aria-label="Pasted reference text"
              rows={3}
              placeholder="Paste notes or another passage"
              value={pasteText}
              onChange={(event) => setPasteText(capTextGrowth(event.target.value, pasteText, MAX_REFERENCE_BYTES))}
            />
            <button type="button" className="btn btn-outline btn-sm" disabled={!pasteText.trim()} onClick={addPaste}>
              Add text
            </button>
          </section>
        </div>
      )}

      {error && (
        <p className="alert alert-error refs-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

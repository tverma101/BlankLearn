import { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  addReference,
  formatReferenceBytes,
  MAX_REFERENCE_BYTES,
  referenceFromAudio,
  referenceFromFile,
  referenceFromPaste,
  referenceFromPhoto,
  referenceFromScannedPdf,
  referenceFromSet,
  referenceFromVideoLink,
  referenceLabel,
  referenceTextBytes,
  removeReference,
  sortedReferences,
  type AiReference
} from '../ai/references';
import { readNotesFile } from '../readNotes';
import { capTextGrowth } from '../capText';
import { blobToChatPart, prepareChatImage } from '../ai/chatImages';
import { MAX_MESSAGE_AUDIO_SECONDS, prepareChatAudio } from '../ai/chatAudio';
import { clipLength } from '../ai/chat';
import { isYouTubeUrl, referenceSourceKinds, sourceWarning, youTubeLink } from '../ai/sources';
import type { ProviderId } from '../ai/providers';
import { ChatRecorder } from './ChatAudio';

type SetLike = { id: string; title: string; sourceMarkdown: string };

type Props = {
  sets: readonly SetLike[];
  value: readonly AiReference[];
  onChange: (references: AiReference[]) => void;
  /** A label for the opener, e.g. "References" or "Attach materials". */
  label?: string;
  /** The chosen model, so unsupported media says so here, before anything is sent. */
  guard?: { provider: ProviderId; model: string };
  /** Controlled open state, for a composer that opens the panel from its own button. */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Leave out the text opener (the composer's paperclip opens the panel). */
  hideOpener?: boolean;
};

const ACCEPT = [
  '.md,.markdown,.txt,.pdf,.docx,.pptx,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'image/*',
  'audio/*,.mp3,.wav,.wave,.m4a,.ogg,.opus,.webm,.flac'
].join(',');
const isPicture = (f: File): boolean => f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|heic|heif|bmp|avif)$/i.test(f.name);
const isAudio = (f: File): boolean => f.type.startsWith('audio/') || /\.(mp3|wav|wave|m4a|ogg|opus|webm|flac)$/i.test(f.name);
/** Files read per attach, so a huge multi-select cannot keep the picker busy for minutes. */
const MAX_ATTACH_FILES = 20;

/**
 * One picker for Create and Ask. Saved sets and local files become labelled,
 * removable references with one combined size cap. Nothing is persisted and
 * nothing is sent until the learner sends the request.
 */
export default function ReferencePicker({ sets, value, onChange, label = 'References', guard, open: openProp, onOpenChange, hideOpener = false }: Props) {
  const id = useId();
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (next: boolean | ((was: boolean) => boolean)) => {
    const value = typeof next === 'function' ? next(open) : next;
    setOpenState(value);
    onOpenChange?.(value);
  };
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (hideOpener && open) closeRef.current?.focus();
  }, [hideOpener, open]);
  const [error, setError] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const total = referenceTextBytes(value);
  // Reads finish long after they start; merging into the latest list keeps
  // whatever the learner attached or removed in the meantime.
  const valueRef = useRef(value);
  valueRef.current = value;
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

  /** Re-apply what an interrupted read added onto the latest references, so concurrent additions and removals survive. */
  const mergeRead = (snapshot: readonly AiReference[], list: readonly AiReference[], failures: string[]) => {
    const before = new Set(snapshot.map((r) => r.id));
    const addedRefs = list.filter((r) => !before.has(r.id));
    if (!addedRefs.length) return;
    let merged = [...valueRef.current];
    for (const ref of addedRefs) {
      const result = addReference(merged, ref);
      if (!result.ok) failures.push(result.error);
      else merged = result.references;
    }
    if (merged.length !== valueRef.current.length) onChange(merged);
  };

  /** Run media reading with a progress line the learner can cancel between files and pages. */
  const withBusy = async (label: string, work: (signal: AbortSignal) => Promise<void>) => {
    const controller = new AbortController();
    abortRef.current = controller;
    setBusy(label);
    try {
      await work(controller.signal);
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') setError(err instanceof Error ? err.message : 'That could not be read.');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setBusy(null);
    }
  };

  /** One scanned PDF as page pictures; throws a learner-readable message (or AbortError on cancel). */
  const scannedReference = async (file: File, signal: AbortSignal): Promise<AiReference> => {
    const { renderScannedPdf } = await import('../ai/pdfImages');
    const scanned = await renderScannedPdf(new Uint8Array(await file.arrayBuffer()), {
      name: file.name,
      signal,
      onProgress: (done, totalPages) => setBusy(`Reading ${file.name}: page ${done} of ${totalPages}…`)
    });
    return referenceFromScannedPdf(file.name, scanned.images, scanned.bytes);
  };

  /** Photos (resized in this browser) and scanned PDFs (pages as pictures), within the text-free media limits. */
  const readPhotos = async (files: readonly File[], start: AiReference[], failures: string[], signal: AbortSignal): Promise<AiReference[]> => {
    let list = start;
    for (let i = 0; i < files.length; i += 1) {
      if (signal.aborted) break;
      const file = files[i]!;
      setBusy(`Reading ${file.name} (${i + 1} of ${files.length})…`);
      try {
        let finalRef: AiReference;
        if (/\.pdf$/i.test(file.name)) {
          finalRef = await scannedReference(file, signal);
        } else {
          const prepared = await prepareChatImage(file, file.name);
          finalRef = referenceFromPhoto(file.name, [await blobToChatPart(prepared.blob, prepared.mime)], prepared.blob.size);
        }
        const result = addReference(list, finalRef);
        if (!result.ok) failures.push(result.error);
        else list = result.references;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') break;
        failures.push(err instanceof Error ? err.message : `${file.name} could not be read.`);
      }
    }
    if (signal.aborted) failures.push('Reading cancelled; what was read so far is attached.');
    return list;
  };

  /** Audio files and recordings: checked, capped at 5 minutes together, re-encoded to WAV. */
  const readClips = async (
    clips: readonly { blob: Blob; name: string; seconds?: number }[],
    start: AiReference[],
    failures: string[],
    signal: AbortSignal
  ): Promise<AiReference[]> => {
    let list = start;
    let secondsTotal = list.filter((r) => r.kind === 'audio').reduce((n, r) => n + (r.seconds ?? 0), 0);
    for (const clip of clips) {
      if (signal.aborted) break;
      setBusy(`Reading ${clip.name}…`);
      try {
        const prepared = await prepareChatAudio(clip.blob, clip.name, clip.seconds !== undefined ? { seconds: clip.seconds } : {});
        if (secondsTotal + prepared.seconds > MAX_MESSAGE_AUDIO_SECONDS + 1) {
          failures.push(`One message can carry at most ${clipLength(MAX_MESSAGE_AUDIO_SECONDS)} of audio. Send this one first, then attach the next.`);
          break;
        }
        const part = await blobToChatPart(prepared.blob, 'audio/wav');
        const result = addReference(list, referenceFromAudio(clip.name, [part], prepared.blob.size, prepared.seconds));
        if (!result.ok) failures.push(result.error);
        else {
          list = result.references;
          secondsTotal += prepared.seconds;
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') break;
        failures.push(err instanceof Error ? err.message : `${clip.name} could not be read.`);
        break;
      }
    }
    return list;
  };

  /** Notes files (.md, .txt, .pdf, .docx) as text; a PDF with no text layer goes as page pictures instead. */
  const readDocs = async (files: readonly File[], start: AiReference[], failures: string[], signal: AbortSignal): Promise<AiReference[]> => {
    let list = start;
    for (const file of files) {
      if (signal.aborted) break;
      const remaining = MAX_REFERENCE_BYTES - referenceTextBytes(list);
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
      setBusy(`Reading ${file.name}…`);
      const read = await readNotesFile(file);
      if ('error' in read) {
        // A scan has no text layer: its pages go as pictures to an image model instead (checked again before sending).
        if (read.scanned) {
          try {
            const added = addReference(list, await scannedReference(file, signal));
            if (!added.ok) failures.push(added.error);
            else list = added.references;
          } catch (err) {
            if ((err as { name?: string })?.name !== 'AbortError') failures.push(err instanceof Error ? err.message : `${file.name} could not be read.`);
          }
          continue;
        }
        failures.push(read.error);
        continue;
      }
      const result = addReference(list, referenceFromFile(file.name, read.text));
      if (!result.ok) failures.push(result.error);
      else list = result.references;
    }
    return list;
  };

  /**
   * Any picked or dropped files, sorted by kind: pictures and audio are read
   * as media, everything else as notes. A bad file is named; the rest attach.
   */
  const attachAny = async (input: FileList | readonly File[] | null) => {
    const files = input ? Array.from(input) : [];
    if (!files.length) return;
    const picked = files.slice(0, MAX_ATTACH_FILES);
    await withBusy('Reading…', async (signal) => {
      const failures: string[] = [];
      if (files.length > picked.length) failures.push(`Only the first ${MAX_ATTACH_FILES} files were read; the other ${files.length - picked.length} were left out.`);
      const kind = (f: File) => (isPicture(f) ? 'photo' : isAudio(f) ? 'audio' : 'doc');
      let list = [...value];
      list = await readDocs(picked.filter((f) => kind(f) === 'doc'), list, failures, signal);
      list = await readPhotos(picked.filter((f) => kind(f) === 'photo'), list, failures, signal);
      list = await readClips(
        picked.filter((f) => kind(f) === 'audio').map((f) => ({ blob: f as Blob, name: f.name || 'audio' })),
        list,
        failures,
        signal
      );
      mergeRead(value, list, failures);
      setError(failures.length ? failures.join(' ') : null);
    });
    if (fileRef.current) fileRef.current.value = '';
  };

  const attachRecording = async (clip: { blob: Blob; name: string; seconds: number }) => {
    await withBusy('Reading audio…', async (signal) => {
      const failures: string[] = [];
      const list = await readClips([clip], [...value], failures, signal);
      mergeRead(value, list, failures);
      setError(failures.length ? failures.join(' ') : null);
    });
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

  /** One box for pasted text or a YouTube link: a lone link attaches as a video, anything else as text. */
  const addPaste = () => {
    const pasted = pasteText.trim();
    if (!pasted) {
      setError('Paste some text or a YouTube link first.');
      return;
    }
    if (!/\s/.test(pasted) && isYouTubeUrl(pasted)) {
      if (add(referenceFromVideoLink(youTubeLink(pasted)))) setPasteText('');
      return;
    }
    // Named by its first line, so two pastes read apart in the chips.
    const firstLine = pasted.split('\n')[0]!.replace(/^[#>*\-\s]+/, '').trim();
    const reference = referenceFromPaste(firstLine.length > 48 ? `${firstLine.slice(0, 47)}…` : firstLine, pasteText);
    if (add(reference)) setPasteText('');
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
      <div className="refs-head" hidden={hideOpener && !open}>
        <button ref={closeRef} type="button" className="btn btn-link" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {hideOpener ? 'Done attaching files' : label}
          {value.length > 0 ? ` (${value.length})` : ''}
        </button>
        {value.length > 0 && (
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

      {guard &&
        referenceSourceKinds(value).map((kind) => {
          const warning = sourceWarning(guard.provider, guard.model, kind);
          return warning ? (
            <p key={kind} className="meta" role="status">
              {warning}
            </p>
          ) : null;
        })}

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

          <section
            aria-label="Files"
            className={`refs-drop${dragging ? ' is-dragging' : ''}`}
            onDragOver={(event) => {
              if (!event.dataTransfer.types.includes('Files')) return;
              event.preventDefault();
              setDragging(true);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
            }}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setDragging(false);
              void attachAny(event.dataTransfer.files);
            }}
          >
            <input
              ref={fileRef}
              id={`${id}-files`}
              className="sr-only"
              type="file"
              multiple
              accept={ACCEPT}
              aria-label="Choose files"
              // The visible Choose files button opens it; one control, not two, for a screen reader.
              aria-hidden="true"
              tabIndex={-1}
              onChange={(event) => void attachAny(event.target.files)}
            />
            <p className="refs-drop-title">Drop files here</p>
            <div className="refs-row refs-drop-actions">
              <button type="button" className="btn btn-outline btn-sm" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
                Choose files
              </button>
              <ChatRecorder
                disabled={busy !== null}
                onClip={(blob, seconds) => void attachRecording({ blob, name: `Recording ${clipLength(seconds)}`, seconds })}
                onError={setError}
              />
            </div>
            <p className="meta">Notes, PDFs, Word files, photos, scans or audio (up to {clipLength(MAX_MESSAGE_AUDIO_SECONDS)}). Read in this browser.</p>
            {busy && (
              <p className="meta" role="status">
                {busy}{' '}
                <button type="button" className="btn btn-link btn-sm" onClick={() => abortRef.current?.abort()}>
                  Cancel reading
                </button>
              </p>
            )}
          </section>

          <section aria-label="Pasted text" className="refs-paste-box">
            <textarea
              className="text-input refs-paste"
              aria-label="Paste text or a YouTube link"
              rows={2}
              placeholder="Or paste text or a YouTube link"
              value={pasteText}
              onChange={(event) => setPasteText(capTextGrowth(event.target.value, pasteText, MAX_REFERENCE_BYTES))}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  addPaste();
                }
              }}
            />
            {pasteText.trim() && (
              <button type="button" className="btn btn-outline btn-sm" onClick={addPaste}>
                {!/\s/.test(pasteText.trim()) && isYouTubeUrl(pasteText.trim()) ? 'Add link' : 'Add text'}
              </button>
            )}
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

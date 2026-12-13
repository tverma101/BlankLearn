import { useId, useMemo, useRef, useState } from 'react';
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
};

const ACCEPT = '.md,.markdown,.txt,.pdf,.docx,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
/** Files read per attach, so a huge multi-select cannot keep the picker busy for minutes. */
const MAX_ATTACH_FILES = 20;

/**
 * One picker for Create and Ask. Saved sets and local files become labelled,
 * removable references with one combined size cap. Nothing is persisted and
 * nothing is sent until the learner sends the request.
 */
export default function ReferencePicker({ sets, value, onChange, label = 'References', guard }: Props) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteText, setPasteText] = useState('');
  const [videoText, setVideoText] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<HTMLInputElement>(null);
  const total = referenceTextBytes(value);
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
  const attachPhotos = async (files: FileList | null) => {
    if (!files?.length) return;
    const picked = Array.from(files).slice(0, MAX_ATTACH_FILES);
    await withBusy('Reading pictures…', async (signal) => {
      let list = [...value];
      const failures: string[] = [];
      if (files.length > picked.length) failures.push(`Only the first ${MAX_ATTACH_FILES} files were read; the other ${files.length - picked.length} were left out.`);
      for (let i = 0; i < picked.length; i += 1) {
        if (signal.aborted) break;
        const file = picked[i]!;
        setBusy(`Reading ${file.name} (${i + 1} of ${picked.length})…`);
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
      if (signal.aborted) failures.push('Reading cancelled; pictures read so far are attached below.');
      if (list.length !== value.length) onChange(list);
      setError(failures.length ? failures.join(' ') : null);
    });
    if (photoRef.current) photoRef.current.value = '';
  };

  /** Audio files and recordings: checked, capped at 5 minutes together, re-encoded to WAV. */
  const attachAudioClips = async (clips: readonly { blob: Blob; name: string; seconds?: number }[]) => {
    if (!clips.length) return;
    await withBusy('Reading audio…', async (signal) => {
      let list = [...value];
      const failures: string[] = [];
      if (clips.length > MAX_ATTACH_FILES) failures.push(`Only the first ${MAX_ATTACH_FILES} files were read; the other ${clips.length - MAX_ATTACH_FILES} were left out.`);
      let secondsTotal = list.filter((r) => r.kind === 'audio').reduce((n, r) => n + (r.seconds ?? 0), 0);
      for (const clip of clips.slice(0, MAX_ATTACH_FILES)) {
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
      if (list.length !== value.length) onChange(list);
      setError(failures.length ? failures.join(' ') : null);
    });
    if (audioRef.current) audioRef.current.value = '';
  };

  const attachAudioFiles = (files: FileList | null) => {
    if (!files?.length) return;
    void attachAudioClips(Array.from(files).map((f) => ({ blob: f as Blob, name: f.name || 'audio' })));
  };

  const addVideoLink = () => {
    if (!isYouTubeUrl(videoText)) {
      setError('Paste a youtube.com or youtu.be link (a watch, shorts or youtu.be address).');
      return;
    }
    if (add(referenceFromVideoLink(youTubeLink(videoText)))) setVideoText('');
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
      const read = await readNotesFile(file);
      if ('error' in read) {
        // A scan has no text layer: its pages go as pictures to an image model instead (checked again before sending).
        if (/\.pdf$/i.test(file.name) && /no text layer/i.test(read.error)) {
          const controller = new AbortController();
          abortRef.current = controller;
          setBusy(`Reading ${file.name}…`);
          try {
            const scanned = await scannedReference(file, controller.signal);
            const added = addReference(list, scanned);
            if (!added.ok) failures.push(added.error);
            else list = added.references;
          } catch (err) {
            if ((err as { name?: string })?.name !== 'AbortError') failures.push(err instanceof Error ? err.message : `${file.name} could not be read.`);
          } finally {
            if (abortRef.current === controller) abortRef.current = null;
            setBusy(null);
          }
          continue;
        }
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

          <section aria-label="Photos and scanned PDFs">
            <div className="refs-row">
              <strong className="refs-title">Photos &amp; scans</strong>
              <input
                ref={photoRef}
                id={`${id}-photos`}
                className="sr-only"
                type="file"
                multiple
                accept="image/*,.pdf"
                onChange={(event) => void attachPhotos(event.target.files)}
              />
              <button type="button" className="btn btn-outline btn-sm" disabled={busy !== null} onClick={() => photoRef.current?.click()}>
                Choose photos or a scan
              </button>
            </div>
            <p className="meta">Pictures are resized in this browser. A PDF with no text layer is sent page by page as pictures, to a model that accepts images.</p>
          </section>

          <section aria-label="Audio">
            <div className="refs-row">
              <strong className="refs-title">Audio</strong>
              <input
                ref={audioRef}
                id={`${id}-audio`}
                className="sr-only"
                type="file"
                multiple
                accept="audio/*,.mp3,.wav,.wave,.m4a,.ogg,.opus,.webm,.flac"
                onChange={(event) => attachAudioFiles(event.target.files)}
              />
              <button type="button" className="btn btn-outline btn-sm" disabled={busy !== null} onClick={() => audioRef.current?.click()}>
                Choose audio file
              </button>
              <ChatRecorder
                disabled={busy !== null}
                onClip={(blob, seconds) => void attachAudioClips([{ blob, name: `Recording ${clipLength(seconds)}`, seconds }])}
                onError={setError}
              />
            </div>
            <p className="meta">Record or attach up to {clipLength(MAX_MESSAGE_AUDIO_SECONDS)} in one message. An audio model transcribes it, and the transcript saves as a note.</p>
          </section>

          <section aria-label="YouTube">
            <strong className="refs-title">YouTube link</strong>
            <div className="refs-row">
              <input
                className="text-input"
                aria-label="YouTube link"
                placeholder="https://www.youtube.com/watch?v=…"
                value={videoText}
                onChange={(event) => setVideoText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    addVideoLink();
                  }
                }}
              />
              <button type="button" className="btn btn-outline btn-sm" disabled={!videoText.trim()} onClick={addVideoLink}>
                Add link
              </button>
            </div>
            <p className="meta">Only a model that accepts video links (Gemini) can use this. Otherwise paste the transcript — the browser can’t fetch captions.</p>
          </section>

          {busy && (
            <p className="meta" role="status">
              {busy}{' '}
              <button
                type="button"
                className="btn btn-link btn-sm"
                onClick={() => abortRef.current?.abort()}
              >
                Cancel reading
              </button>
            </p>
          )}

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

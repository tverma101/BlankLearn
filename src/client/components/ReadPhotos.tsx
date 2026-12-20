import { useEffect, useRef, useState } from 'react';
import type { AiSettings } from '../ai/connections';
import { useKeys } from '../ai/keyStore';
import { photoReader, readPhotoText } from '../ai/photoText';
import { noteStore, type Note } from '../notes';
import type { ToastValue } from './Toast';
import '../styles/sources.css';

/** Photos read at the same time: a folder goes quickly without tripping a provider's rate limit. */
const AT_ONCE = 3;

type Props = {
  /** Photos and scans with no text yet. */
  notes: readonly Note[];
  ai: AiSettings;
  onSetUpAi: () => void;
  showToast: (toast: ToastValue) => void;
};

const photos = (n: number) => `${n} ${n === 1 ? 'photo' : 'photos'}`;

/**
 * A photo can be kept and asked about as it is, but cards need words. This
 * has the learner's own AI model write out the text under each picture, where
 * they can check and edit it. Nothing is sent until they press the button.
 */
export default function ReadPhotos({ notes, ai, onSetUpAi, showToast }: Props) {
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [problem, setProblem] = useState('');
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  // A remembered key is unlocked just after the page loads.
  useKeys();
  const reader = photoReader(ai);

  const these = notes.length === 1 ? 'this photo' : `these ${photos(notes.length)}`;
  const them = notes.length === 1 ? 'it' : 'them';

  const read = async () => {
    if (!reader || running.current) return;
    const run = new AbortController();
    running.current = run;
    const queue = [...notes];
    const total = queue.length;
    // One time for the whole run: pages finish in any order, and the library lists the latest change first.
    const at = Date.now();
    const added: Array<{ id: string; before: string; after: string }> = [];
    let finished = 0;
    let blank = 0;
    let failure = '';
    setProblem('');
    setProgress({ done: 0, total });
    const work = async () => {
      for (let note = queue.shift(); note && !failure && !run.signal.aborted; note = queue.shift()) {
        try {
          const text = await readPhotoText(reader, note.body, run.signal);
          // A stopped request, replacement photo, or edited note must not receive stale text.
          if (run.signal.aborted) break;
          const now = noteStore.get(note.id);
          if (!text) blank += 1;
          else if (now?.body === note.body) {
            const after = `${now.body.trimEnd()}\n\n${text}`;
            added.push({ id: note.id, before: now.body, after });
            noteStore.change(note.id, (n) => ({ ...n, body: after, updatedAt: Math.max(n.updatedAt, at) }));
          }
          finished += 1;
          setProgress({ done: finished, total });
        } catch (error) {
          if (!run.signal.aborted) failure ||= error instanceof Error ? error.message : 'The photo could not be read. Try again.';
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, total) }, work));
    running.current = null;
    setProgress(null);
    setProblem([failure, blank ? `No text found in ${photos(blank)}.` : ''].filter(Boolean).join(' '));
    if (!added.length) return;
    showToast({
      text: total === 1 ? 'Text added under the photo. Check it against the picture.' : `Text added under ${photos(added.length)}. Check it against the pictures.`,
      undo: () => {
        // Text edited since then is the learner's: it stays.
        for (const { id, before, after } of added) noteStore.change(id, (n) => (n.body === after ? { ...n, body: before } : n));
      }
    });
  };

  return (
    <div className="read-photos">
      <p className="read-photos-text" role="status">
        {progress ? (
          `Typing out ${Math.min(progress.done + 1, progress.total)} of ${progress.total}…`
        ) : (
          problem ||
          (reader
            ? `${reader.connection.name} will type out the words in ${these}, so you can study ${them}.`
            : `Connect an AI model that can see pictures to study ${these}.`)
        )}
      </p>
      {progress ? (
        <button type="button" className="btn btn-outline" onClick={() => running.current?.abort()}>
          Stop
        </button>
      ) : reader ? (
        <button type="button" className="btn btn-outline" onClick={() => void read()}>
          {problem ? 'Try again' : 'Turn into text'}
        </button>
      ) : (
        <button type="button" className="btn btn-outline" onClick={onSetUpAi}>
          Set up AI
        </button>
      )}
    </div>
  );
}

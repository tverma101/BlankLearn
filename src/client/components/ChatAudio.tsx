import { useEffect, useRef, useState } from 'react';
import { getChatImage } from '../ai/chatImages';
import { clipLength, type ChatAudioRef } from '../ai/chat';
import { MAX_AUDIO_SECONDS } from '../ai/chatAudio';

/**
 * A stored chat clip with the browser's own player. The blob URL is made on
 * mount and revoked on unmount, so a windowed-out row holds no audio memory.
 */
export default function ChatAudioClip({ clip, compact = false }: { clip: ChatAudioRef; compact?: boolean }) {
  const [url, setUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let revoke: string | null = null;
    let live = true;
    setMissing(false);
    void getChatImage(clip.id)
      .then((stored) => {
        if (!stored) {
          if (live) setMissing(true);
          return;
        }
        revoke = URL.createObjectURL(stored.blob);
        if (live) setUrl(revoke);
      })
      .catch(() => {
        if (live) setMissing(true);
      });
    return () => {
      live = false;
      if (revoke) URL.revokeObjectURL(revoke);
    };
  }, [clip.id]);
  const label = `${clip.name}, ${clipLength(clip.seconds)}`;
  return (
    <figure className={`chat-audio${compact ? ' is-compact' : ''}`} aria-label={`Audio: ${label}`}>
      <figcaption className="chat-audio-name">
        <span aria-hidden="true">♪ </span>
        {clip.name} <span className="chat-audio-len">{clipLength(clip.seconds)}</span>
      </figcaption>
      {missing ? (
        <span className="media-missing">[audio unavailable]</span>
      ) : url ? (
        <audio controls preload="metadata" src={url} aria-label={`Play ${label}`} />
      ) : null}
    </figure>
  );
}

const pickMime = (): string | undefined => {
  const Recorder = (globalThis as { MediaRecorder?: typeof MediaRecorder }).MediaRecorder;
  if (!Recorder?.isTypeSupported) return undefined;
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((t) => Recorder.isTypeSupported(t));
};

/** An icon for the composer's buttons. Decorative: the button carries the name. */
export function BarIcon({ d }: { d: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d={d} />
    </svg>
  );
}

/**
 * Record from the microphone. Stops by itself at the clip limit; the clip
 * then goes through the same checks and encoding as an uploaded file.
 * Hidden where the browser can't record.
 */
/** Whether this browser can record from the microphone. */
export function recorderSupported(): boolean {
  return (
    typeof (globalThis as { MediaRecorder?: unknown }).MediaRecorder === 'function' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function'
  );
}

export function ChatRecorder({
  disabled,
  onClip,
  onError,
  onBusy
}: {
  disabled: boolean;
  onClip: (blob: Blob, seconds: number) => void;
  onError: (message: string) => void;
  /** True while it waits for the microphone or records, so the composer keeps it in place. */
  onBusy?: (busy: boolean) => void;
}) {
  const [state, setState] = useState<'idle' | 'asking' | 'recording'>('idle');
  const onBusyRef = useRef(onBusy);
  onBusyRef.current = onBusy;
  useEffect(() => {
    onBusyRef.current?.(state !== 'idle');
  }, [state]);
  useEffect(() => () => onBusyRef.current?.(false), []);
  const [elapsed, setElapsed] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const keep = useRef(true);
  const started = useRef(0);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  /** Bumped by Cancel (and unmount) while the browser asks for the microphone, so a late answer is dropped. */
  const attempt = useRef(0);
  const supported = recorderSupported();

  const stop = (save: boolean) => {
    keep.current = save;
    if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
  };

  // Leaving the chat mid-recording drops the clip and frees the microphone.
  useEffect(
    () => () => {
      attempt.current += 1;
      keep.current = false;
      if (timer.current) clearInterval(timer.current);
      if (recorder.current && recorder.current.state !== 'inactive') recorder.current.stop();
    },
    []
  );

  const start = async () => {
    const mine = ++attempt.current;
    setState('asking');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (mine !== attempt.current) return;
      setState('idle');
      onError('The microphone isn’t available. Allow it for this site in the browser, or attach an audio file instead.');
      return;
    }
    if (mine !== attempt.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    const mime = pickMime();
    let rec: MediaRecorder;
    try {
      rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    } catch {
      for (const track of stream.getTracks()) track.stop();
      setState('idle');
      onError('This browser can’t record audio. Attach an audio file instead.');
      return;
    }
    const chunks: Blob[] = [];
    keep.current = true;
    rec.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    let finished = false;
    const finish = (failed = false) => {
      // Error can precede final dataavailable/stop events. Finalize only once
      // and never attach a partial clip as if recording had succeeded.
      if (finished) return;
      finished = true;
      for (const track of stream.getTracks()) track.stop();
      if (mine !== attempt.current) return;
      if (timer.current) clearInterval(timer.current);
      timer.current = null;
      recorder.current = null;
      setState('idle');
      setElapsed(0);
      const seconds = Math.min(MAX_AUDIO_SECONDS, (Date.now() - started.current) / 1000);
      if (failed) onError('Recording stopped unexpectedly. Try recording again or attach an audio file instead.');
      else if (keep.current && chunks.length) onClip(new Blob(chunks, { type: (rec.mimeType || mime || 'audio/webm').split(';')[0] }), seconds);
    };
    rec.onstop = () => finish();
    rec.onerror = () => finish(true);
    recorder.current = rec;
    started.current = Date.now();
    try {
      rec.start(1000);
    } catch {
      finish(true);
      return;
    }
    setState('recording');
    timer.current = setInterval(() => {
      const s = (Date.now() - started.current) / 1000;
      setElapsed(s);
      if (s >= MAX_AUDIO_SECONDS) stop(true);
    }, 250);
  };

  if (!supported) return null;
  if (state === 'asking')
    return (
      <span className="chat-rec" role="status">
        <span className="chat-rec-time">Waiting for the microphone…</span>
        <button
          type="button"
          className="btn btn-outline btn-sm"
          onClick={() => {
            attempt.current += 1;
            setState('idle');
          }}
        >
          Cancel
        </button>
      </span>
    );
  if (state === 'recording')
    return (
      <span className="chat-rec" role="group" aria-label="Recording">
        <span className="chat-rec-dot" aria-hidden="true" />
        <span className="chat-rec-time" aria-live="off">
          {clipLength(elapsed)} / {clipLength(MAX_AUDIO_SECONDS)}
        </span>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => stop(true)}>
          Stop and attach
        </button>
        <button type="button" className="btn btn-outline btn-sm" aria-label="Cancel recording" onClick={() => stop(false)}>
          ×
        </button>
      </span>
    );
  return (
    <button
      type="button"
      className="as-plus-btn as-icon-btn icon-btn"
      disabled={disabled}
      aria-label="Record audio"
      title="Record audio"
      onClick={() => void start()}
    >
      <BarIcon d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" />
    </button>
  );
}

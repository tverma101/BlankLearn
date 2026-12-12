import { useEffect, useId, useRef, useState } from 'react';
import { useTickWhenVisible } from './useVisibleInterval';

/** "8s", "1m 5s". */
export function elapsed(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Seconds that count up while something is running. Pauses in a hidden tab. */
function Clock({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useTickWhenVisible(true, 1000, () => setNow(Date.now()));
  const ms = now - since;
  return ms >= 2000 ? <span aria-hidden="true"> {elapsed(ms)}</span> : null;
}

/** What the AI is doing right now, with a running clock, so a slow model doesn't look stuck. */
export function Waiting({ label, since, hint }: { label: string; since: number; hint?: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), Math.max(0, since + 20_000 - Date.now()));
    return () => clearTimeout(timer);
  }, [since]);
  return (
    <p className="meta chat-waiting">
      {label}
      <Clock since={since} />
      {slow && hint && <span className="chat-waiting-hint">{hint}</span>}
    </p>
  );
}

/**
 * The model's reasoning. Open while it is all there is to see, folded to one
 * line once the answer starts; the learner's own choice wins either way.
 */
export function Thinking({ text, ms, live = false, since }: { text: string; ms?: number; live?: boolean; since?: number }) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const open = choice ?? live;
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (live && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [live, open, text]);
  return (
    // Not announced: thinking streams fast and the answer is what matters.
    <div className="thinking" aria-live="off">
      <button type="button" className="thinking-head" aria-expanded={open} aria-controls={id} onClick={() => setChoice(!open)}>
        <span className="thinking-mark" aria-hidden="true" />
        {live ? 'Thinking…' : `Thought for ${elapsed(ms ?? 0)}`}
        {live && since !== undefined && <Clock since={since} />}
      </button>
      {open && (
        <div id={id} ref={box} className="thinking-text" tabIndex={0} role="region" aria-label="The AI's thinking">
          {text.trim()}
        </div>
      )}
    </div>
  );
}

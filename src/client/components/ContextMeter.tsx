import { useEffect, useId, useRef, useState } from 'react';
import type { ContextEstimate } from '../ai/context';

/** "850", "3.2k", "128k", "1m". */
export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value < 1_000) return `${Math.round(value)}`;
  if (value < 10_000) return `${(Math.round(value / 100) / 10).toString()}k`;
  if (value < 999_500) return `${Math.round(value / 1_000)}k`;
  return `${(Math.round(value / 100_000) / 10).toString()}m`;
}

type Props = {
  /** The whole chat so far plus the draft and everything sent with it. */
  estimate: ContextEstimate | null;
  /** Extra lines for the details (memory, summaries), shown only when opened. */
  notes?: readonly string[];
  /** Stay hidden until the window is at least this full (0–1); an unknown window size stays hidden too. */
  minFraction?: number;
};

/**
 * How full the model's context window is, as a small ring by Send. The
 * numbers and anything else sent with each message (memory, a summary of
 * older messages) wait behind a click instead of crowding the chat.
 */
export default function ContextMeter({ estimate, notes = [], minFraction = 0 }: Props) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);
  if (!estimate) return null;
  const used = estimate.inputTokens;
  const windowSize = estimate.contextWindow;
  const fraction = windowSize ? Math.min(1, used / windowSize) : 0;
  if (minFraction > 0 && (!windowSize || fraction < minFraction)) return null;
  const percent = Math.round(fraction * 100);
  const level = fraction >= 0.9 ? 'is-full' : fraction >= 0.7 ? 'is-high' : '';
  const r = 7;
  const circumference = 2 * Math.PI * r;
  const label = windowSize
    ? `Context window: ${formatTokens(used)} of ${formatTokens(windowSize)} tokens used (${percent}%)`
    : `Context: about ${formatTokens(used)} tokens; this model's window size isn't known`;
  return (
    <span
      className={`ctx-meter ${level}`}
      ref={box}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button type="button" className="ctx-meter-btn" aria-label={label} title={label} aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r={r} className="ctx-meter-track" />
          {windowSize ? (
            <circle
              cx="9"
              cy="9"
              r={r}
              className="ctx-meter-fill"
              strokeDasharray={`${circumference * fraction} ${circumference}`}
              transform="rotate(-90 9 9)"
            />
          ) : null}
        </svg>
        <span className="ctx-meter-text" aria-hidden="true">
          {windowSize ? `${percent}%` : formatTokens(used)}
        </span>
      </button>
      {open && (
        <span className="ctx-meter-pop" id={id} role="note">
          <strong>Context window</strong>
          <span>
            {windowSize ? `${formatTokens(used)} / ${formatTokens(windowSize)} tokens (${percent}%)` : `About ${formatTokens(used)} tokens. This model's window size isn't known.`}
          </span>
          <span className="meta">Reply room: {formatTokens(estimate.outputTokens)} tokens. Older messages are summarized when the chat gets long.</span>
          {notes.map((note) => (
            <span key={note} className="meta">
              {note}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

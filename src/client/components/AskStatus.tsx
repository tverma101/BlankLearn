import { useState } from 'react';
import type { AskLiveStatus } from './WorkLog';
import { formatWorkMs } from './workTime';
import { useTickWhenVisible } from './useVisibleInterval';

type Props = {
  /** The reply still running, with what it is doing now; null once it has finished. */
  status: AskLiveStatus | null;
  /** Go back to the chat. */
  onView: () => void;
  /** Hide the finished notice (only offered once the reply is done). */
  onDismiss: () => void;
};

/**
 * Ask AI working (or done) while the learner is on another page: one small
 * line instead of the whole chat following them around. It stays after the
 * reply finishes, so the answer is never missed, until viewed or dismissed.
 */
export default function AskStatus({ status, onView, onDismiss }: Props) {
  const [, setTick] = useState(0);
  useTickWhenVisible(status !== null, 1000, () => setTick((t) => t + 1));
  const running = status !== null;
  const elapsed = running && status.startedAt ? ` ${formatWorkMs(Date.now() - status.startedAt)}` : '';
  return (
    <div className={`ask-status${running ? ' is-live' : ' is-done'}`}>
      {/* Announces each new step and the finish, never the ticking clock. */}
      <p className="sr-only" role="status" aria-live="polite">
        {running ? `Ask AI: ${status.label}` : 'Ask AI replied'}
      </p>
      <span className={`worklog-glyph${running ? ' is-live' : ''}`} aria-hidden="true" />
      <button type="button" className="ask-status-main" aria-label={running ? `View Ask AI: ${status.label}` : 'View Ask AI reply'} onClick={onView}>
        <span className="ask-status-label">{running ? `Ask AI · ${status.label}` : 'Ask AI replied'}</span>
        {elapsed && <span className="ask-status-time">{elapsed}</span>}
<span className="ask-status-view" aria-hidden="true">
          View
        </span>
      </button>
      {!running && (
        <button type="button" className="ask-status-x" aria-label="Dismiss" onClick={onDismiss}>
          <span aria-hidden="true">×</span>
        </button>
      )}
    </div>
  );
}

import { useState } from 'react';
import type { AskLiveStatus } from './WorkLog';
import { formatWorkMs } from './workTime';
import { useTickWhenVisible } from './useVisibleInterval';

type Props = { status: AskLiveStatus; onView: () => void; onDismiss: () => void };

/**
 * Ask AI on other pages: a small card in the corner (top on phones) with the
 * step under way and the newest words from the chat. Once the reply is done it
 * shows the reply's first line and stays until viewed or dismissed.
 */
export default function AskStatus({ status, onView, onDismiss }: Props) {
  const running = !status.done;
  const [, setTick] = useState(0);
  useTickWhenVisible(running, 1000, () => setTick((t) => t + 1));
  const ms = running ? (status.startedAt ? Date.now() - status.startedAt : 0) : (status.tookMs ?? 0);
  const time = ms > 0 ? formatWorkMs(ms) : '';
  // A problem is said in words, not only by the red edge; what was written so far goes under it.
  const problem = !running && status.tone === 'problem';
  const headline = running || problem ? status.label : status.detail || 'Reply ready';
  return (
    <div className={`ask-status${running ? ' is-live' : ' is-done'}${status.tone ? ` is-${status.tone}` : ''}`}>
      <p className="sr-only" role="status" aria-live="polite">{running ? `Ask AI: ${status.label}` : status.label}</p>
      <div className="ask-status-row">
        <span className="ask-status-mark" aria-hidden="true" />
        <button
          type="button"
          className="ask-status-main"
          aria-label={running ? `View Ask AI: ${status.label}` : 'View Ask AI reply'}
          onClick={onView}
        >
          {headline}
        </button>
        {time && (
          <span className="ask-status-time" aria-hidden="true">
            {time}
          </span>
        )}
      </div>
      {(running || problem) && status.detail && (
        <p className="ask-status-detail" aria-hidden="true">
          {status.detail}
        </p>
      )}
      {!running && (
        <div className="ask-status-acts">
          <span className="ask-status-view" aria-hidden="true">View reply</span>
          <button type="button" className="ask-status-x" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}

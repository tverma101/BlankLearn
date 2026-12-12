import { useState } from 'react';
import NavIcon from './NavIcon';
import { useTickWhenVisible } from './useVisibleInterval';

const FOCUS_MIN = 25;
const BREAK_MIN = 5;

type Phase = { kind: 'focus' | 'break'; endsAt: number } | null;

const systemNow = () => Date.now();

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** A plain 25/5 focus timer: study in short, timed blocks with breaks between. Lives in the sidebar so it keeps running on every screen. */
export default function FocusTimer({ now = systemNow }: { now?: () => number }) {
  const [phase, setPhase] = useState<Phase>(null);
  const [, tick] = useState(0);
  const [finished, setFinished] = useState<'focus' | 'break' | null>(null);

  // Ticks only while a phase runs and the tab is visible; the remaining
  // time is derived from endsAt, so a hidden stretch needs no catching up.
  useTickWhenVisible(Boolean(phase), 1000, () => {
    if (!phase) return;
    if (now() >= phase.endsAt) {
      setFinished(phase.kind);
      setPhase(null);
    } else tick((n) => n + 1);
  });

  const start = (kind: 'focus' | 'break') => {
    setFinished(null);
    setPhase({ kind, endsAt: now() + (kind === 'focus' ? FOCUS_MIN : BREAK_MIN) * 60_000 });
  };

  return (
    <div className="focus-timer" role="group" aria-label="Focus timer">
      {phase ? (
        <>
          <span className="focus-time" aria-live="off">
            <span className="timer-kind">{phase.kind} </span>
            {clock(phase.endsAt - now())}
          </span>
          <button type="button" className="btn btn-link" onClick={() => setPhase(null)}>
            Stop
          </button>
        </>
      ) : finished === 'focus' ? (
        <>
          <span className="focus-time" role="status">
            Focus done
          </span>
          <button type="button" className="btn btn-link" onClick={() => start('break')}>
            {BREAK_MIN}m break
          </button>
          <button type="button" className="btn btn-link" onClick={() => setFinished(null)}>
            Skip
          </button>
        </>
      ) : (
        <>
          {finished === 'break' && (
            <span className="focus-time" role="status">
              Break over
            </span>
          )}
          <button type="button" className="btn btn-link timer-start" onClick={() => start('focus')} aria-label="Focus 25m — study for 25 minutes, then take a 5 minute break" data-tip="Focus 25 minutes">
            <NavIcon name="timer" />
            <span className="timer-text">Focus {FOCUS_MIN}m</span>
          </button>
        </>
      )}
    </div>
  );
}

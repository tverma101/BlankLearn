import { useState } from 'react';
import NavIcon from './NavIcon';
import { useTickWhenVisible } from './useVisibleInterval';

import { DEFAULT_FOCUS_TIMER, type FocusTimerSettings } from '../settings';

const STORAGE_KEY = 'blanklearn:focus-timer:v1';

// Session storage preserves a reload without sharing the timer across tabs.
type Kind = 'focus' | 'break';
type Timer = { kind: Kind; endsAt: number | null } | null;

function restoreTimer(now: number): Timer {
  try {
    const timer = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? 'null') as Timer;
    if (!timer || (timer.kind !== 'focus' && timer.kind !== 'break')) return null;
    if (timer.endsAt === null) return timer;
    if (!Number.isSafeInteger(timer.endsAt) || timer.endsAt <= 0) return null;
    return timer.endsAt <= now ? { kind: timer.kind, endsAt: null } : timer;
  } catch {
    return null;
  }
}

const systemNow = () => Date.now();

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export type FocusTimerState = {
  /** The running or finished phase, if any. */
  timer: Timer;
  /** When the running phase ends; null when none runs. */
  endsAt: number | null;
  /** The phase that just ran out, until the learner moves on. */
  finished: Kind | null | undefined;
  /** Time left as m:ss, while a phase runs. */
  left: string | null;
  focusMinutes: number;
  breakMinutes: number;
  visible: boolean;
  start: (kind: Kind) => void;
  stop: () => void;
};

/** The timer's state, apart from where it shows: the top bar, or the phone's More sheet and tab. */
export function useFocusTimer({ now = systemNow, preferences = DEFAULT_FOCUS_TIMER }: { now?: () => number; preferences?: FocusTimerSettings } = {}): FocusTimerState {
  const { focusMinutes, breakMinutes, visible } = preferences;
  const [timer, setTimer] = useState<Timer>(() => restoreTimer(now()));
  const [, tick] = useState(0);
  const endsAt = timer?.endsAt ?? null;
  const finished = endsAt === null ? timer?.kind : null;
  const changeTimer = (next: Timer) => {
    setTimer(next);
    try {
      if (next) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      // The timer still works in this tab if browser storage is unavailable.
    }
  };

  // Ticks only while a phase runs and the tab is visible; the remaining
  // time is derived from endsAt, so a hidden stretch needs no catching up.
  useTickWhenVisible(endsAt !== null, 1000, () => {
    if (!timer || endsAt === null) return;
    if (now() >= endsAt) changeTimer({ kind: timer.kind, endsAt: null });
    else tick((n) => n + 1);
  });

  return {
    timer,
    endsAt,
    finished,
    left: endsAt === null ? null : clock(endsAt - now()),
    focusMinutes,
    breakMinutes,
    visible,
    start: (kind: Kind) => changeTimer({ kind, endsAt: now() + (kind === 'focus' ? focusMinutes : breakMinutes) * 60_000 }),
    stop: () => changeTimer(null)
  };
}

/** The timer's controls for a state from useFocusTimer. */
export function FocusTimerControls({ state }: { state: FocusTimerState }) {
  const { timer, endsAt, finished, left, focusMinutes, breakMinutes, visible, start, stop } = state;
  if (!visible) return null;

  return (
    <div className="focus-timer" role="group" aria-label="Focus timer">
      {timer && endsAt !== null ? (
        <>
          <span className="focus-time" aria-live="off">
            <span className="timer-kind">{timer.kind} </span>
            {left}
          </span>
          <button type="button" className="btn btn-link" onClick={stop}>
            Stop
          </button>
        </>
      ) : finished === 'focus' ? (
        <>
          <span className="focus-time" role="status">
            Focus done
          </span>
          <button type="button" className="btn btn-link" onClick={() => start('break')}>
            {breakMinutes}m break
          </button>
          <button type="button" className="btn btn-link" onClick={stop}>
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
          <button type="button" className="btn btn-link timer-start" onClick={() => start('focus')} aria-label={`Focus ${focusMinutes}m — study for ${focusMinutes} minutes, then take a ${breakMinutes} minute break`}>
            <NavIcon name="timer" />
            <span className="timer-text">Focus {focusMinutes}m</span>
          </button>
          {finished === 'break' && (
            <button type="button" className="btn btn-link" onClick={stop}>
              Done
            </button>
          )}
        </>
      )}
    </div>
  );
}

/** A configurable focus timer: study in short, timed blocks with breaks between. Lives in the navigation so it keeps running on every screen. */
export default function FocusTimer(props: { now?: () => number; preferences?: FocusTimerSettings }) {
  return <FocusTimerControls state={useFocusTimer(props)} />;
}

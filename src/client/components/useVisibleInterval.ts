import { useEffect, useRef, useState } from 'react';

/** How many game-rules dialogs are open over a round: while any is, game clocks stop as if the tab were hidden. */
let rulesOpen = 0;

/**
 * Whether a game's clock should stand still: the tab is hidden, or the
 * learner is reading the rules mid-round. Games read this in place of
 * document.visibilityState and listen for 'visibilitychange', which
 * pauseGames also sends.
 */
export const gameHidden = (): boolean => (typeof document !== 'undefined' && document.visibilityState === 'hidden') || rulesOpen > 0;

export function pauseGames(paused: boolean): void {
  rulesOpen = Math.max(0, rulesOpen + (paused ? 1 : -1));
  if (typeof document !== 'undefined') document.dispatchEvent(new Event('visibilitychange'));
}

/**
 * A repeating tick that only runs while the tab is visible. Hidden tabs
 * get no rendering anyway, so a 1s clock there only burns wakes (and in
 * browsers that throttle hidden timers hard, a stale display on return);
 * on becoming visible again the tick fires immediately so the display is
 * current before the interval resumes. `active` off means no timer at all.
 */
export function useTickWhenVisible(active: boolean, everyMs: number, onTick: () => void): void {
  const tickRef = useRef(onTick);
  tickRef.current = onTick;
  useEffect(() => {
    if (!active) return;
    let id: number | undefined;
    const start = () => {
      if (id === undefined) id = window.setInterval(() => tickRef.current(), everyMs);
    };
    const stop = () => {
      if (id !== undefined) {
        window.clearInterval(id);
        id = undefined;
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stop();
      else {
        tickRef.current();
        start();
      }
    };
    if (document.visibilityState !== 'hidden') start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [active, everyMs]);
}

/** A round's visible time, in tenths, shared by Match's two boards. */
export function useVisibleStopwatch(active: boolean) {
  const segmentStartedAt = useRef<number | null>(null);
  const bankedMs = useRef(0);
  const [elapsed, setElapsed] = useState(0);
  const tenths = () => {
    const started = segmentStartedAt.current;
    return Math.floor((bankedMs.current + (started === null ? 0 : Math.max(0, performance.now() - started))) / 100);
  };
  const reset = () => {
    segmentStartedAt.current = active && !gameHidden() ? performance.now() : null;
    bankedMs.current = 0;
    setElapsed(0);
  };
  useEffect(() => {
    if (!active) {
      setElapsed(tenths());
      return;
    }
    const stop = () => {
      const started = segmentStartedAt.current;
      if (started !== null) {
        bankedMs.current += Math.max(0, performance.now() - started);
        segmentStartedAt.current = null;
      }
    };
    const start = () => {
      if (segmentStartedAt.current === null) segmentStartedAt.current = performance.now();
    };
    const onVisibility = () => {
      if (gameHidden()) stop();
      else start();
    };
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  useTickWhenVisible(active, 100, () => setElapsed(tenths()));
  return { elapsed, reset, tenths };
}

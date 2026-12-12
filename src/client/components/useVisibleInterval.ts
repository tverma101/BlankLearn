import { useEffect, useRef } from 'react';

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

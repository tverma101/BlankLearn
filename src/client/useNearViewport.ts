import { useEffect, useRef, useState } from 'react';

/**
 * Reports whether an element is within `rootMargin` of the viewport, latching true once seen.
 * Heavy rendering (code colouring, diagrams) waits for this so offscreen content costs nothing.
 * Without IntersectionObserver (older engines, tests) it reports near at once.
 */
export function useNearViewport<T extends HTMLElement>(rootMargin: string): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNear(true);
      return;
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNear(true);
          io.disconnect();
        }
      },
      { rootMargin }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [rootMargin]);
  return [ref, near];
}

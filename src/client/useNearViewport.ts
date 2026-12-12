import { createContext, useContext, useEffect, useRef, useState } from 'react';

/** True where everything must draw at once, offscreen or not: a printout being prepared. */
export const DrawAll = createContext(false);

/** The nearest ancestor that scrolls vertically, or null for the page itself. */
function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll' || overflow === 'overlay') return node;
  }
  return null;
}

/**
 * Reports whether an element is within `rootMargin` of what its scroll box
 * shows, latching true once seen. Heavy rendering (code colouring, diagrams)
 * waits for this so offscreen content costs nothing. The margin is measured
 * against the nearest scrolling ancestor (the chat log, say), since a margin
 * on the page viewport cannot reach past that box's clipping.
 * Without IntersectionObserver (older engines, tests) it reports near at once.
 */
export function useNearViewport<T extends HTMLElement>(rootMargin: string): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(useContext(DrawAll));
  useEffect(() => {
    const el = ref.current;
    if (!el || near) return;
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
      { root: scrollParent(el), rootMargin }
    );
    io.observe(el);
    return () => io.disconnect();
  }, [rootMargin, near]);
  return [ref, near];
}

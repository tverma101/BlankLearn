import { useCallback, useRef } from 'react';

/**
 * Fades a scrolling list's top and bottom edges while there's more to see
 * that way. Returns a ref callback; the CSS reads `data-fade` (top, bottom or both).
 */
export function useScrollFade<T extends HTMLElement>(): (node: T | null) => void {
  const cleanup = useRef<(() => void) | null>(null);
  return useCallback((node: T | null) => {
    cleanup.current?.();
    cleanup.current = null;
    if (!node) return;
    const update = () => {
      const top = node.scrollTop > 2;
      const bottom = node.scrollTop + node.clientHeight < node.scrollHeight - 2;
      const fade = top && bottom ? 'both' : top ? 'top' : bottom ? 'bottom' : '';
      if (fade) node.dataset.fade = fade;
      else delete node.dataset.fade;
    };
    update();
    node.addEventListener('scroll', update, { passive: true });
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(node);
    // Items added or removed change the scroll height without resizing the box.
    const mutations = typeof MutationObserver === 'function' ? new MutationObserver(update) : null;
    mutations?.observe(node, { childList: true, subtree: true });
    cleanup.current = () => {
      node.removeEventListener('scroll', update);
      observer?.disconnect();
      mutations?.disconnect();
    };
  }, []);
}

import { useEffect, type RefObject } from 'react';

/** Close an open menu on a press outside it, or before a shortcut opens Search or Ask AI over it. */
export function useDismiss(open: boolean, wrap: RefObject<HTMLElement | null>, setOpen: (open: boolean) => void, trigger: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false);
    };
    // Close first, so focus comes back to the button that opened it.
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || !['k', 'j', '.'].includes(event.key.toLowerCase())) return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', shortcut);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', shortcut);
    };
  }, [open, wrap, setOpen, trigger]);
}

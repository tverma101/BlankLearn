import { useCallback, useEffect, useState } from 'react';

export type ToastValue = { text: string; undo?: () => void };

/** How long a toast stays before it goes; hovering or focusing it holds it. */
const TOAST_MS = 6000;

/** One toast at a time: a newer one replaces the last (whose undo window then closes). */
export function useToast(): [ToastValue | null, (toast: ToastValue) => void, () => void] {
  const [toast, setToast] = useState<ToastValue | null>(null);
  const show = useCallback((next: ToastValue) => setToast(next), []);
  const dismiss = useCallback(() => setToast(null), []);
  return [toast, show, dismiss];
}

export default function Toast({ toast, onDismiss }: { toast: ToastValue | null; onDismiss: () => void }) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!toast || held) return;
    const timer = setTimeout(onDismiss, TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast, held, onDismiss]);
  return (
    // The live region stays mounted so screen readers announce each new message.
    <div className="toast-region" role="status" aria-live="polite">
      {toast && (
        <div
          className="toast"
          onMouseEnter={() => setHeld(true)}
          onMouseLeave={() => setHeld(false)}
          onFocus={() => setHeld(true)}
          onBlur={() => setHeld(false)}
        >
          <span className="toast-text">{toast.text}</span>
          {toast.undo && (
            <button
              type="button"
              className="btn btn-link toast-undo"
              onClick={() => {
                toast.undo?.();
                setHeld(false);
                onDismiss();
              }}
            >
              Undo
            </button>
          )}
          <button
            type="button"
            className="toast-x"
            aria-label="Dismiss"
            onClick={() => {
              setHeld(false);
              onDismiss();
            }}
          >
            ×
          </button>
        </div>
      )}
    </div>
  );
}

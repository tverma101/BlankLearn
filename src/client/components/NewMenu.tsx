import { lazy, Suspense, useEffect, useId, useRef, useState } from 'react';
import ChunkBoundary from './ChunkBoundary';
import NavIcon from './NavIcon';

const NewMenuPanel = lazy(() => import('./NewMenuPanel'));

export type NewMenuActions = {
  /** Add files, a folder or pasted text; absent where the screen does not offer it. */
  onSources?: () => void;
  onNote: () => void;
  onSet: () => void;
  onFolder: (name: string) => void;
  /** Start a blank presentation; absent where the screen does not offer it. */
  onPresentation?: () => void;
  /** Start a quiz by hand; absent where the screen does not offer it. */
  onQuiz?: () => void;
};

/** Where the menu sits: below the button, or above it for a button at the bottom of the screen. */
export type MenuAt = { top: number; left: number } | { bottom: number; right: number };

/** The sidebar's "New" button: everything the learner can start, none of it assumed. `up` opens it above the button. */
export default function NewMenu({ up = false, ...actions }: NewMenuActions & { up?: boolean }) {
  const [at, setAt] = useState<MenuAt | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const open = at !== null;

  const close = (refocus = true) => {
    setAt(null);
    if (refocus) button.current?.focus();
  };
  const toggle = () => {
    if (open) return close();
    // Fixed, because the sidebar scrolls and would clip it.
    const box = button.current?.getBoundingClientRect();
    if (up) setAt({ bottom: window.innerHeight - (box?.top ?? window.innerHeight) + 8, right: Math.max(8, window.innerWidth - (box?.right ?? window.innerWidth)) });
    else setAt({ top: (box?.bottom ?? 0) + 4, left: Math.max(8, box?.left ?? 8) });
  };

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setAt(null);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  return (
    <>
      <button ref={button} type="button" className="new-button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-label="New" data-tip="New" onClick={toggle}>
        <span className="nav-tile is-new">
          <NavIcon name="new" />
        </span>
        <span className="nav-label">New</span>
      </button>
      {at && (
        <ChunkBoundary compact>
          <Suspense fallback={null}>
            <NewMenuPanel {...actions} at={at} id={id} panel={panel} close={close} />
          </Suspense>
        </ChunkBoundary>
      )}
    </>
  );
}

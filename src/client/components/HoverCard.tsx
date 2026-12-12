import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Mode } from './StudySet';
import ProgressRing from './ProgressRing';

const OPEN_MS = 450;
const CLOSE_MS = 150;
const CARD_W = 320;

/**
 * A preview that appears when the pointer rests on its trigger. It only adds
 * shortcuts: everything in it can be reached another way, so it doesn't open
 * on focus or on touch.
 */
export default function HoverCard({ children, card }: { children: ReactNode; card: ReactNode }) {
  const [at, setAt] = useState<DOMRect | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const open = at !== null;

  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const close = () => setAt(null);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  const show = () => {
    clearTimeout(timer.current);
    if (open) return;
    timer.current = setTimeout(() => setAt(anchor.current?.getBoundingClientRect() ?? null), OPEN_MS);
  };
  const hide = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setAt(null), CLOSE_MS);
  };

  const below = at && at.bottom + 200 < window.innerHeight;
  const style = at
    ? {
        left: Math.max(8, Math.min(at.left, window.innerWidth - CARD_W - 8)),
        ...(below ? { top: at.bottom + 4 } : { bottom: window.innerHeight - at.top + 4 })
      }
    : undefined;

  return (
    <div
      ref={anchor}
      className="hc-anchor"
      onMouseEnter={show}
      onMouseLeave={hide}
      onPointerDown={() => {
        clearTimeout(timer.current);
        setAt(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setAt(null);
      }}
    >
      {children}
      {at && (
        <div className="hovercard" style={style}>
          {card}
        </div>
      )}
    </div>
  );
}

const PEEK_MODES: ReadonlyArray<[Mode, string]> = [
  ['blanks', 'Blanks'],
  ['flashcards', 'Flashcards'],
  ['learn', 'Learn'],
  ['test', 'Test'],
  ['match', 'Match'],
  ['memory', 'Memory'],
  ['arcade', 'Arcade'],
  ['blocks', 'Blocks'],
  ['recall', 'Recall']
];

/** A set's standing at a glance, with a way straight into each mode. */
export function SetPeek({
  title,
  cards,
  mastered,
  facts,
  onMode
}: {
  title: string;
  cards: number | null;
  mastered: number;
  facts: readonly string[];
  onMode: (mode: Mode) => void;
}) {
  return (
    <>
      <p className="peek-title">{title}</p>
      <p className="peek-stats">
        {cards ? (
          <>
            <ProgressRing value={mastered} max={cards} size={28} />
            <span>
              <strong>{mastered}</strong>/{cards} memorized
            </span>
          </>
        ) : (
          <span>Not studied yet</span>
        )}
      </p>
      {facts.length > 0 && <p className="meta peek-facts">{facts.join(' · ')}</p>}
      <div className="peek-modes">
        {PEEK_MODES.map(([mode, label]) => (
          <button key={mode} type="button" className="btn btn-outline btn-sm" onClick={() => onMode(mode)}>
            {label}
          </button>
        ))}
      </div>
    </>
  );
}

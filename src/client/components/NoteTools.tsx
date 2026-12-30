import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { FormatKind, ToolState } from '../richNote';

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
/** "Mod-Shift-7" the way this computer writes it, and the way a screen reader is told. */
const shown = (keys: string): string => (MAC ? keys.replace('Mod-', '⌘').replace('Shift-', '⇧').replace('Alt-', '⌥') : keys.replace('Mod', 'Ctrl').replace(/-/g, '+'));
const spoken = (keys: string): string => keys.replace('Mod', MAC ? 'Meta' : 'Control').replace(/-/g, '+');

const PATHS: Partial<Record<FormatKind, string>> = {
  list: 'M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01',
  number: 'M10 6h10M10 12h10M10 18h10M4 4.5 5.5 4v4M4 15.2c.3-.9 2.4-1 2.4.4 0 1-2.4 1.6-2.4 2.9h2.6',
  task: 'M3.5 4.5h6v6h-6zM3.5 14.5h6v6h-6zM5 7.5l1.2 1.2L9 5.8M13 7.5h7.5M13 17.5h7.5',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  code: 'M8.5 7 3.5 12l5 5M15.5 7l5 5-5 5',
  table: 'M3.5 5h17v14h-17zM3.5 10h17M9.2 5v14M14.8 5v14',
  undo: 'M8.5 5 4 9.5 8.5 14M4 9.5h10a5.5 5.5 0 0 1 0 11h-3',
  redo: 'M15.5 5 20 9.5 15.5 14M20 9.5H10a5.5 5.5 0 0 0 0 11h3'
};

/** By how often they are used, so a phone shows the common ones first and the rest a swipe away. */
const TOOLS: { kind: FormatKind; name: string; keys?: string; rich?: boolean; group?: boolean }[] = [
  { kind: 'bold', name: 'Bold', keys: 'Mod-B' },
  { kind: 'italic', name: 'Italic', keys: 'Mod-I' },
  { kind: 'heading', name: 'Heading', group: true },
  { kind: 'list', name: 'List', keys: 'Mod-Shift-8' },
  { kind: 'number', name: 'Numbered list', keys: 'Mod-Shift-7' },
  { kind: 'task', name: 'Checklist', keys: 'Mod-Shift-9' },
  { kind: 'link', name: 'Link', group: true },
  { kind: 'table', name: 'Table', rich: true },
  { kind: 'code', name: 'Code', keys: 'Mod-E' },
  { kind: 'undo', name: 'Undo', keys: 'Mod-Z', rich: true, group: true },
  { kind: 'redo', name: 'Redo', keys: 'Mod-Shift-Z', rich: true }
];

function glyph(kind: FormatKind, level: number): ReactNode {
  if (kind === 'bold') return <span className="note-tool-bold">B</span>;
  if (kind === 'italic') return <span className="note-tool-italic">I</span>;
  if (kind === 'heading') return <span className="note-tool-bold">H{level > 0 && <sub>{level}</sub>}</span>;
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" focusable="false">
      <path d={PATHS[kind]} />
    </svg>
  );
}

/**
 * On a phone the keyboard covers the page's own foot and iOS scrolls its top
 * away, so while someone writes the buttons ride on the keyboard. The height
 * goes straight to a CSS variable: a render for every step of it would flicker.
 */
function useKeyboardDock(): { rail: React.RefObject<HTMLDivElement | null>; docked: boolean } {
  const rail = useRef<HTMLDivElement>(null);
  const [docked, setDocked] = useState(false);
  useEffect(() => {
    const screen = window.visualViewport;
    if (!screen || !window.matchMedia?.('(pointer: coarse)').matches) return;
    const place = () => {
      const covered = window.innerHeight - screen.height - screen.offsetTop;
      const writing = Boolean(rail.current?.parentElement?.contains(document.activeElement));
      // Pinching in also shrinks the visible part; only a keyboard takes this much with no zoom.
      const keyboard = writing && screen.scale < 1.05 && window.innerHeight - screen.height > 150;
      if (keyboard) rail.current?.style.setProperty('--keyboard', `${Math.max(0, Math.round(covered))}px`);
      setDocked(keyboard);
    };
    const later = () => void setTimeout(place, 50);
    screen.addEventListener('resize', place);
    screen.addEventListener('scroll', place);
    document.addEventListener('focusin', later);
    document.addEventListener('focusout', later);
    return () => {
      screen.removeEventListener('resize', place);
      screen.removeEventListener('scroll', place);
      document.removeEventListener('focusin', later);
      document.removeEventListener('focusout', later);
    };
  }, []);
  return { rail, docked };
}

/** The formatting buttons: beside the paper, over it in a narrow window, on the keyboard on a phone. One Tab stop; arrow keys move along them. */
export default function NoteTools({ state, onPick }: { state: ToolState | null; onPick: (kind: FormatKind) => void }) {
  const { rail, docked } = useKeyboardDock();
  const [stop, setStop] = useState(0);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const to = { ArrowRight: stop + 1, ArrowDown: stop + 1, ArrowLeft: stop - 1, ArrowUp: stop - 1, Home: 0, End: TOOLS.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = (to + TOOLS.length) % TOOLS.length;
    setStop(next);
    event.currentTarget.querySelectorAll('button')[next]?.focus();
  };
  return (
    <div className={`note-rail${docked ? ' is-docked' : ''}`} ref={rail}>
      <div className="note-tools" role="toolbar" aria-label="Formatting" onKeyDown={onKeyDown}>
        {TOOLS.map(({ kind, name, keys, rich, group }, i) => {
          // Kept focusable when it can do nothing, so arrow keys never land nowhere.
          const off = kind === 'undo' ? !state?.undo : kind === 'redo' ? !state?.redo : rich && !state;
          const toggles = kind !== 'undo' && kind !== 'redo' && kind !== 'table';
          return (
            <button
              key={kind}
              type="button"
              className={`note-tool${group ? ' is-first' : ''}`}
              aria-label={name}
              aria-pressed={toggles ? Boolean(state?.on.includes(kind)) : undefined}
              aria-disabled={off || undefined}
              aria-keyshortcuts={keys && spoken(keys)}
              title={kind === 'heading' ? 'Heading: press again for a smaller one' : keys ? `${name} (${shown(keys)})` : name}
              tabIndex={i === stop ? 0 : -1}
              onFocus={() => setStop(i)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => { if (!off) onPick(kind); }}
            >
              <span aria-hidden="true">{glyph(kind, kind === 'heading' ? (state?.level ?? 0) : 0)}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

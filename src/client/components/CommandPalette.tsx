import { useEffect, useMemo, useRef, useState } from 'react';
import { useScrollFade } from './useScrollFade';

export type Command = {
  id: string;
  label: string;
  group: string;
  /** Shown on the right: a shortcut or a count. */
  hint?: string;
  /** Extra words that should find it. */
  keywords?: string;
  /** Listed only once something is typed (e.g. each set's modes), so the first list stays short. */
  typed?: boolean;
  run: () => void;
};

/** Rows shown at once; typing narrows the rest. */
const MAX_ROWS = 60;

/** Accents folded away, so "cafe" finds "Café". */
const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

/**
 * Commands containing every typed word (in label, group or keywords). Labels
 * that match the query come first (exact, then starting with it, then holding
 * every word), so "Play Match" picks that command over Games, whose keywords
 * also mention match. Ties keep their given order.
 */
export function filterCommands(commands: readonly Command[], query: string): Command[] {
  const phrase = fold(query).trim().replace(/\s+/g, ' ');
  const words = phrase.split(' ').filter(Boolean);
  const rank = (label: string) => {
    if (!phrase) return 3;
    if (label === phrase) return 0;
    if (label.startsWith(phrase)) return 1;
    return words.every((w) => label.includes(w)) ? 2 : 3;
  };
  return commands
    .filter((c) => {
      if (c.typed && !words.length) return false;
      const text = fold(`${c.label} ${c.group} ${c.keywords ?? ''}`);
      return words.every((w) => text.includes(w));
    })
    .map((c, index) => ({ c, index, rank: rank(fold(c.label)) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ c }) => c)
    .slice(0, MAX_ROWS);
}

/** ⌘K: jump to any screen, set or study mode, or run an action, by typing. */
export default function CommandPalette({ commands, onClose }: { commands: readonly Command[]; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);
  const fade = useScrollFade<HTMLUListElement>();
  const shown = useMemo(() => filterCommands(commands, query), [commands, query]);

  /** Set when a command runs, so closing can tell a jump from a dismissal. */
  const ran = useRef(false);

  useEffect(() => {
    input.current?.focus();
    const back = returnFocus.current;
    const openedAt = location.hash;
    return () => {
      const restore = () => {
        if (back instanceof HTMLElement && back.isConnected) back.focus();
      };
      if (!ran.current) return restore();
      // After the command has rendered: a jump to another screen puts focus at
      // the start of that screen, so the keyboard doesn't begin again from the
      // rail. An action that stayed here (or focused something itself) is left as is.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active && active !== document.body && active.isConnected) return;
        if (location.hash !== openedAt) document.getElementById('document-panel')?.focus({ preventScroll: true });
        else restore();
      });
    };
  }, []);

  const run = (command: Command | undefined) => {
    if (!command) return;
    ran.current = true;
    onClose();
    command.run();
  };

  return (
    <div className="palette-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Go to">
        <div className="palette-search">
          <input
            ref={input}
            className="palette-input"
            role="combobox"
            aria-label="Go to a screen, set or action"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-autocomplete="list"
            aria-activedescendant={shown[active] ? `palette-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Go to a set, mode, screen or action…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
            onKeyDown={(event) => {
              // Enter and the arrows belong to the IME while composing a candidate.
              if (event.nativeEvent.isComposing) return;
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                const step = event.key === 'ArrowDown' ? 1 : -1;
                setActive((i) => (shown.length ? (i + step + shown.length) % shown.length : 0));
              } else if (event.key === 'Enter') {
                event.preventDefault();
                run(shown[active]);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                onClose();
              } else if (event.key === 'Tab') {
                // The dialog holds one control; keep focus in it.
                event.preventDefault();
              }
            }}
          />
          <kbd className="palette-esc" aria-hidden="true">
            esc
          </kbd>
        </div>
        <ul ref={fade} id="palette-list" className="palette-list" role="listbox" aria-label="Results">
          {shown.length === 0 && <li className="palette-empty">Nothing matches “{query.trim()}”.</li>}
          {shown.map((c, i) => {
            const heading = c.group !== shown[i - 1]?.group ? c.group : null;
            return [
              heading && (
                <li key={`g-${i}-${heading}`} className="palette-group" role="presentation">
                  {heading}
                </li>
              ),
              <li
                key={c.id}
                id={`palette-${i}`}
                role="option"
                aria-selected={i === active}
                className={`palette-option${i === active ? ' is-active' : ''}`}
                onMouseMove={() => setActive(i)}
                onClick={() => run(c)}
                ref={(node) => {
                  if (node && i === active) node.scrollIntoView?.({ block: 'nearest' });
                }}
              >
                <span className="palette-label">{c.label}</span>
                {c.hint && <span className="palette-hint">{c.hint}</span>}
              </li>
            ];
          })}
        </ul>
        <p className="palette-foot meta" aria-hidden="true">
          <kbd>↑</kbd> <kbd>↓</kbd> move · <kbd>enter</kbd> open
        </p>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { requestChat, useChatIndex } from '../ai/chatIndex';
import { childFolders, type Folder } from '../folders';
import NavIcon, { type IconName } from './NavIcon';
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
  icon?: IconName;
  /** The icon's colour class: a folder's own, or a coloured square for a start button. */
  color?: string;
  /** One of the pair of buttons under the first list. */
  start?: boolean;
  run: () => void;
};

export type RecentItem = { kind: 'set' | 'quiz' | 'note' | 'deck'; id: string; title: string; updatedAt: number };

/** What the first list is made from, before anything is typed. */
export type PaletteStart = {
  recents: readonly RecentItem[];
  folders: readonly Folder[];
  /** The open item, left out of Recent: Search is for going somewhere else. */
  current: string | null;
  inChat: boolean;
  openItem: (kind: RecentItem['kind'], id: string) => void;
  openFolder: (id: string) => void;
  openAsk: () => void;
  onNewNote: () => void;
  onAddSources: () => void;
};

const RECENT_KIND: Record<RecentItem['kind'] | 'chat', { icon: IconName; hint: string }> = {
  set: { icon: 'set', hint: 'Set' },
  quiz: { icon: 'test', hint: 'Quiz' },
  note: { icon: 'note', hint: 'Note' },
  deck: { icon: 'slides', hint: 'Presentation' },
  chat: { icon: 'ask', hint: 'Chat' }
};
/** Few enough that the whole list shows without scrolling; typing finds the rest. */
const START_ROWS = 5;

/** Recent, Folders and two ways to add something; empty for a learner with nothing saved, who sees every command. */
function useStartCommands(start: PaletteStart | undefined): Command[] {
  const { chats, activeId } = useChatIndex(Boolean(start));
  return useMemo(() => {
    if (!start) return [];
    const latest = [...start.recents, ...chats.map((chat) => ({ ...chat, kind: 'chat' as const }))]
      .filter((item) => (item.kind === 'chat' ? !(start.inChat && item.id === activeId) : item.id !== start.current))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, START_ROWS)
      .map((item) => ({
        id: `recent-${item.kind}-${item.id}`,
        label: item.title,
        group: 'Recent',
        ...RECENT_KIND[item.kind],
        run: () => {
          if (item.kind !== 'chat') return start.openItem(item.kind, item.id);
          requestChat(item.id);
          if (!start.inChat) start.openAsk();
        }
      }));
    const folders = childFolders(start.folders, null)
      .slice(0, START_ROWS)
      .map((folder) => ({ id: `start-${folder.id}`, label: folder.name, group: 'Folders', icon: 'folder' as const, color: `c-${folder.color}`, run: () => start.openFolder(folder.id) }));
    if (!latest.length && !folders.length) return [];
    return [
      ...latest,
      ...folders,
      { id: 'start-note', label: 'New note', group: '', icon: 'note', color: 'c-cobalt', start: true, run: start.onNewNote },
      { id: 'start-sources', label: 'Add sources', group: '', icon: 'upload', color: 'c-lime', start: true, run: start.onAddSources }
    ];
  }, [start, chats, activeId]);
}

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

/** ⌘K: what was used last and the folders first; then any screen, set, study mode or action, by typing. */
export default function CommandPalette({ commands, start, onClose }: { commands: readonly Command[]; start?: PaletteStart; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<Element | null>(typeof document === 'undefined' ? null : document.activeElement);
  const fade = useScrollFade<HTMLUListElement>();
  const first = useStartCommands(start);
  const idle = !query.trim() && first.length > 0;
  const shown = useMemo(() => (idle ? first : filterCommands(commands, query)), [idle, first, commands, query]);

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
      // navigation. An action that stayed here (or focused something itself) is left as is.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (active && active !== document.body && active.isConnected) return;
        if (location.hash !== openedAt) document.getElementById('document-panel')?.focus({ preventScroll: true });
        else restore();
      });
    };
  }, []);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const run = (command: Command | undefined) => {
    if (!command) return;
    ran.current = true;
    onClose();
    command.run();
  };

  return (
    <div className="palette-backdrop" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Go to"
        onMouseDown={(event) => {
          const target = event.target as HTMLElement;
          if (target.closest('input')) return;
          // Keep focus in the search field when the dialog's background is clicked.
          event.preventDefault();
          input.current?.focus({ preventScroll: true });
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
          } else if (event.key === 'Tab') {
            // The dialog holds one control; keep focus in it.
            event.preventDefault();
          }
        }}
      >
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
            placeholder="Search or jump to"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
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
                className={`palette-option${i === active ? ' is-active' : ''}${c.start ? ' is-start' : ''}`}
                onMouseMove={() => setActive(i)}
                onClick={() => run(c)}
                ref={(node) => {
                  if (node && i === active) node.scrollIntoView?.({ block: 'nearest' });
                }}
              >
                {c.icon && (
                  <span className={`palette-icon ${c.color ?? ''}`}>
                    <NavIcon name={c.icon} />
                  </span>
                )}
                <span className="palette-label">{c.label}</span>
                {c.hint && <span className="palette-hint">{c.hint}</span>}
              </li>
            ];
          })}
        </ul>
        {!idle && (
          <p className="palette-foot meta" aria-hidden="true">
            <kbd>↑</kbd> <kbd>↓</kbd> move · <kbd>enter</kbd> open
          </p>
        )}
      </div>
    </div>
  );
}

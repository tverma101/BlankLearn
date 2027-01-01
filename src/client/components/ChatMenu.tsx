import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { MENU_ICONS, type MenuIconId } from './menuIcons';
import { BarIcon } from './ChatAudio';

export type MenuItem = {
  key: string;
  label: string;
  hint?: string;
  icon?: MenuIconId;
  /** A switch in the menu: shows whether it is on. */
  on?: boolean;
};
export type MenuGroup = { title?: string; items: readonly MenuItem[] };

/** Menus open upward from the message box: no taller than the page above it, so the first rows stay clear of the top bar. */
function fitAbove(menu: HTMLElement | null) {
  const page = menu?.closest('.as-page-main');
  if (menu && page) menu.style.setProperty('--room', `${Math.floor(menu.getBoundingClientRect().bottom - page.getBoundingClientRect().top - 8)}px`);
}

function ItemBody({ item }: { item: MenuItem }) {
  const art = item.icon ? MENU_ICONS[item.icon] : null;
  return (
    <>
      {art && (
        <span className={`as-menu-icon ${art.color}`} aria-hidden="true">
          <BarIcon d={art.d} />
        </span>
      )}
      <span className="as-menu-text">
        <span className="as-menu-label">{item.label}</span>
        {item.hint && <span className="as-menu-hint"> {item.hint}</span>}
      </span>
      {item.on !== undefined && <span className={`as-menu-switch${item.on ? ' is-on' : ''}`} aria-hidden="true" />}
    </>
  );
}

type PlusProps = {
  open: boolean;
  /** Names the open menu, e.g. "Study actions" or "Attach notes". */
  title: string;
  groups: readonly MenuGroup[];
  onToggle: () => void;
  onClose: () => void;
  onPick: (key: string) => void;
};

/**
 * The + at the composer's leading edge: a menu button. It opens above the
 * message box, never over it. Arrows move (left and right change column),
 * Enter or Space picks, Escape closes and returns focus to the button.
 */
export function PlusMenu({ open, title, groups, onToggle, onClose, onPick }: PlusProps) {
  const button = useRef<HTMLButtonElement>(null);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();
  const starts = groups.map((_, g) => groups.slice(0, g).reduce((sum, group) => sum + group.items.length, 0));
  const count = groups.reduce((sum, group) => sum + group.items.length, 0);
  refs.current.length = count;
  // Focus the first row when the menu opens or switches lists (actions → sets), not on every render.
  useEffect(() => {
    if (open) refs.current[0]?.focus();
  }, [open, title]);

  const onKey = (event: KeyboardEvent) => {
    const at = refs.current.findIndex((r) => r === document.activeElement);
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && count) {
      event.preventDefault();
      refs.current[(at + (event.key === 'ArrowDown' ? 1 : -1) + count) % count]?.focus();
    } else if ((event.key === 'ArrowRight' || event.key === 'ArrowLeft') && groups.length > 1) {
      event.preventDefault();
      const from = starts.filter((start) => start <= at).length - 1;
      const to = from + (event.key === 'ArrowRight' ? 1 : -1);
      if (at >= 0 && groups[to]) refs.current[starts[to]! + Math.min(at - starts[from]!, groups[to].items.length - 1)]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      refs.current[event.key === 'Home' ? 0 : count - 1]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      button.current?.focus();
    } else if (event.key === 'Tab') {
      onClose();
    }
  };

  return (
    <div
      className="as-plus"
      onBlur={(event) => {
        if (open && !event.currentTarget.contains(event.relatedTarget as Node | null)) onClose();
      }}
    >
      <button
        ref={button}
        type="button"
        className="as-plus-btn"
        aria-label="Study actions"
        title="Study actions (or type /)"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={onToggle}
      >
        <span aria-hidden="true">+</span>
      </button>
      {open && (
        <div ref={fitAbove} id={menuId} role="menu" aria-label={title} className={`as-menu${groups.length > 1 ? ' is-grouped' : ''}`} onKeyDown={onKey}>
          {groups.map((group, g) => (
            <div key={group.title ?? g} role="group" aria-label={group.title ?? title} className="as-menu-group">
              {group.title && (
                <span className="as-menu-title" aria-hidden="true">
                  {group.title}
                </span>
              )}
              {group.items.map((item, i) => (
                <button
                  key={item.key}
                  ref={(node) => {
                    refs.current[starts[g]! + i] = node;
                  }}
                  type="button"
                  role={item.on === undefined ? 'menuitem' : 'menuitemcheckbox'}
                  aria-checked={item.on}
                  tabIndex={-1}
                  className="as-menu-item"
                  title={item.hint}
                  onClick={() => onPick(item.key)}
                >
                  <ItemBody item={item} />
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

type SlashProps = {
  id: string;
  title: string;
  items: readonly MenuItem[];
  active: number;
  onActive: (i: number) => void;
  onPick: (key: string) => void;
};

/** The list a / in the message box opens. The box keeps focus and points at the active row. */
export function SlashList({ id, title, items, active, onActive, onPick }: SlashProps) {
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => fitAbove(list.current), []);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView?.({ block: 'nearest' });
  }, [active]);
  return (
    <ul ref={list} id={id} role="listbox" aria-label={title} className="as-menu is-slash">
      {items.length === 0 && <li className="as-menu-empty">No action matches</li>}
      {items.map((item, i) => (
        <li
          key={item.key}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === active}
          className={`as-menu-item${i === active ? ' is-active' : ''}`}
          // Keep focus in the message box so the click lands.
          onMouseDown={(event) => event.preventDefault()}
          onMouseMove={() => onActive(i)}
          onClick={() => onPick(item.key)}
        >
          <ItemBody item={item} />
        </li>
      ))}
    </ul>
  );
}

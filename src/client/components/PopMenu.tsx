import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import NavIcon, { type IconName } from './NavIcon';
import '../styles/menus.css';

/**
 * The one menu every list row and item page uses: a button that opens a
 * labelled panel of grouped choices. It keeps screens to one main action
 * plus a Study menu and a More menu, instead of a row of buttons per item.
 */
export type MenuItem = {
  id: string;
  label: string;
  /** Full name for screen readers when the label alone is ambiguous ("Delete Rivers"). */
  name?: string;
  icon?: IconName;
  /** A c-* colour class for the icon. */
  color?: string;
  hint?: string;
  /** Why the item cannot run now. It stays listed and focusable so the reason can be read. */
  unavailable?: string | null;
  danger?: boolean;
  run: () => void;
};
export type MenuGroup = { id: string; title?: string; items: MenuItem[] };

type Props = {
  /** Accessible name of the button and its menu. */
  label: string;
  /** Read only when the menu opens, so rows do not pay for menus nobody opens. */
  groups: () => MenuGroup[];
  children: ReactNode;
  className?: string;
  /** Extra class for the panel (the two-column Study menu). */
  menuClass?: string;
  /** A selector for the row or tile around the button: a right-click anywhere on it opens this menu at the pointer. */
  host?: string;
};

const GAP = 6;
const EDGE = 8;

/**
 * Puts a fixed menu by what opened it, measured, so a scrolling list or a
 * short window never clips it: below when it fits, otherwise on whichever
 * side has more room.
 */
export function placeMenu(box: HTMLElement, at: { top: number; bottom: number; left: number; right: number }, align: 'left' | 'right'): void {
  const below = window.innerHeight - at.bottom - GAP - EDGE;
  const above = at.top - GAP - EDGE;
  const up = box.scrollHeight > below && above > below;
  const left = align === 'left' ? at.left : at.right - box.offsetWidth;
  box.style.maxHeight = `${Math.max(160, up ? above : below)}px`;
  box.style.top = up ? 'auto' : `${at.bottom + GAP}px`;
  box.style.bottom = up ? `${window.innerHeight - at.top + GAP}px` : 'auto';
  box.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - box.offsetWidth - EDGE))}px`;
}

export default function PopMenu({ label, groups, children, className = 'btn btn-outline btn-sm', menuClass = '', host }: Props) {
  const [open, setOpen] = useState(false);
  /** Where a right-click opened it; null when its button did. */
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  }, []);

  const place = useCallback(() => {
    const box = panel.current;
    if (!box) return;
    if (point) return placeMenu(box, { top: point.y, bottom: point.y - GAP, left: point.x, right: point.x }, 'left');
    if (button.current) placeMenu(box, button.current.getBoundingClientRect(), 'right');
  }, [point]);

  useEffect(() => {
    const area = host ? button.current?.closest<HTMLElement>(host) : null;
    if (!area) return;
    const onContextMenu = (event: MouseEvent) => {
      // Text fields and links keep the browser's own menu.
      if ((event.target as Element).closest('input, textarea, select, a[href]')) return;
      event.preventDefault();
      if (panel.current?.contains(event.target as Node)) return;
      setPoint({ x: event.clientX, y: event.clientY });
      setOpen(true);
    };
    area.addEventListener('contextmenu', onContextMenu);
    return () => area.removeEventListener('contextmenu', onContextMenu);
  }, [host]);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    panel.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) close(false);
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, close, place]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      return close(true);
    }
    if (event.key === 'Tab') return close(false);
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const list = [...(panel.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const now = list.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? list.length - 1 : (now + (event.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
    list[next]?.focus();
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`pop-trigger ${className}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={label}
        onClick={() => {
          setPoint(null);
          setOpen((now) => !now);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' || open) return;
          event.preventDefault();
          setPoint(null);
          setOpen(true);
        }}
      >
        {children}
      </button>
      {open && (
        <div ref={panel} id={id} className={`pop-menu ${menuClass}`} role="menu" aria-label={label} onKeyDown={onKeyDown}>
          {groups().map((group) => (
            <div key={group.id} className={`pop-group pop-group-${group.id}`} role="group" aria-label={group.title}>
              {group.title && (
                <p className="pop-group-title" aria-hidden="true">
                  {group.title}
                </p>
              )}
              {group.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className={`pop-item${item.color ? ` ${item.color}` : ''}${item.danger ? ' is-danger' : ''}`}
                  aria-disabled={item.unavailable ? true : undefined}
                  aria-label={item.unavailable ? `${item.name ?? item.label}: ${item.unavailable}` : item.name}
                  title={item.unavailable ?? undefined}
                  onClick={() => {
                    if (item.unavailable) return;
                    // Back to the button first: an action that moves focus itself still wins.
                    close(true);
                    item.run();
                  }}
                >
                  {item.icon && <NavIcon name={item.icon} />}
                  <span className="pop-item-text">
                    <span>{item.label}</span>
                    {item.hint && <span className="pop-item-hint">{item.hint}</span>}
                  </span>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** The ⋯ button: everything an item can do that is not its main action. */
export function MoreMenu({ title, groups, className = '', host }: { title: string; groups: () => MenuGroup[]; className?: string; host?: string }) {
  return (
    <PopMenu label={`More for ${title}`} groups={groups} className={`icon-more ${className}`} host={host}>
      <NavIcon name="more" />
    </PopMenu>
  );
}

/** What Ask AI can do with this item. One choice needs no menu, so it is a plain button. */
export function AskMenu({ label, items }: { label: string; items: MenuItem[] }) {
  if (items.length === 0) return null;
  if (items.length === 1) {
    return (
      <button type="button" className="btn btn-outline" aria-label={label} onClick={items[0].run}>
        Ask AI
      </button>
    );
  }
  return (
    <PopMenu label={label} className="btn btn-outline" groups={() => [{ id: 'ask', items }]}>
      Ask AI
      <span className="pop-caret" aria-hidden="true" />
    </PopMenu>
  );
}

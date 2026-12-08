import { useEffect, useId, useRef, type KeyboardEvent } from 'react';

export type MenuItem = { key: string; label: string; hint?: string };

type PlusProps = {
  open: boolean;
  /** Names the open menu, e.g. "Study actions" or "Attach notes". */
  title: string;
  items: readonly MenuItem[];
  onToggle: () => void;
  onClose: () => void;
  onPick: (key: string) => void;
};

/**
 * The + at the composer's leading edge: a menu button. Arrows move, Enter or
 * Space picks, Escape closes and returns focus to the button.
 */
export function PlusMenu({ open, title, items, onToggle, onClose, onPick }: PlusProps) {
  const button = useRef<HTMLButtonElement>(null);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const menuId = useId();
  // Focus the first row when the menu opens or switches lists (actions → sets), not on every render.
  useEffect(() => {
    if (open) refs.current[0]?.focus();
  }, [open, title]);

  const onKey = (event: KeyboardEvent) => {
    const at = refs.current.findIndex((r) => r === document.activeElement);
    const n = items.length;
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && n) {
      event.preventDefault();
      refs.current[(at + (event.key === 'ArrowDown' ? 1 : -1) + n) % n]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      refs.current[event.key === 'Home' ? 0 : n - 1]?.focus();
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
        <ul id={menuId} role="menu" aria-label={title} className="as-menu" onKeyDown={onKey}>
          {items.map((item, i) => (
            <li key={item.key} role="none">
              <button
                ref={(node) => {
                  refs.current[i] = node;
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className="as-menu-item"
                onClick={() => onPick(item.key)}
              >
                <span className="as-menu-label">{item.label}</span>
                {item.hint && <span className="as-menu-hint">{item.hint}</span>}
              </button>
            </li>
          ))}
        </ul>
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
  return (
    <ul id={id} role="listbox" aria-label={title} className="as-menu is-slash">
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
          <span className="as-menu-label">{item.label}</span>
          {item.hint && <span className="as-menu-hint">{item.hint}</span>}
        </li>
      ))}
    </ul>
  );
}

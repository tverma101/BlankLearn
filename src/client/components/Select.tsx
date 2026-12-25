import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { placeMenu } from './PopMenu';
import '../styles/menus.css';

export type SelectOption = {
  value: string;
  label: string;
  /** A class that colours the option's square: a c-* colour, or a slide theme. */
  color?: string;
  disabled?: boolean;
};

type Props = {
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  className?: string;
  id?: string;
  disabled?: boolean;
  'aria-label'?: string;
  ref?: Ref<HTMLSelectElement>;
};

/**
 * One choice from a list. The control is a real select, so its label, value
 * and typing to jump work as in any browser; a mouse or keyboard opens the
 * app's own menu over it, and a finger gets the phone's own picker.
 */
export default function Select({ value, options, onChange, className = '', id, disabled, 'aria-label': label, ref }: Props) {
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLSelectElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** What pressed the select last; a finger's press is left to the phone. */
  const pointer = useRef('mouse');
  const typed = useRef({ text: '', at: 0 });
  const listId = useId();
  const coloured = options.some((option) => option.color);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) field.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open) return;
    const box = list.current;
    if (!box) return;
    // The top layer: no dialog, scrolling panel or container clips it.
    if (typeof box.showPopover === 'function') {
      box.popover = 'manual';
      box.showPopover();
    }
    const place = () => field.current && placeMenu(box, field.current.getBoundingClientRect(), 'left');
    place();
    const first = box.querySelector<HTMLElement>('[aria-selected="true"]') ?? box.querySelector<HTMLElement>('[role="option"]:not([aria-disabled])');
    first?.focus({ preventScroll: true });
    first?.scrollIntoView?.({ block: 'nearest' });
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!list.current?.contains(target) && !field.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);

  const choose = (option: SelectOption) => {
    if (option.disabled) return;
    // Back to the select first: a choice that moves focus itself still wins.
    close(true);
    if (option.value !== value) onChange(option.value);
  };

  const onListKey = (event: KeyboardEvent) => {
    if (event.key === 'Tab') return close(true);
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const rows = [...(list.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])];
    const now = rows.indexOf(document.activeElement as HTMLElement);
    const usable = (i: number) => options[i] !== undefined && !options[i].disabled;
    const step = (from: number, by: 1 | -1) => {
      for (let i = from; i >= 0 && i < rows.length; i += by) if (usable(i)) return i;
      return now;
    };
    let next = now;
    // Space is part of a name once one is being typed.
    const typing = event.timeStamp - typed.current.at < 700 && typed.current.text !== '';
    if (event.key === 'Escape') close(true);
    else if (event.key === 'Enter' || (event.key === ' ' && !typing)) {
      if (options[now]) choose(options[now]);
    } else if (event.key === 'ArrowDown') next = step(now + 1, 1);
    else if (event.key === 'ArrowUp') next = step(now - 1, -1);
    else if (event.key === 'Home') next = step(0, 1);
    else if (event.key === 'End') next = step(rows.length - 1, -1);
    else if (event.key.length === 1) {
      const text = (typing ? typed.current.text : '') + event.key.toLowerCase();
      typed.current = { text, at: event.timeStamp };
      // One letter moves on from here, so pressing it again finds the next match; more letters narrow it.
      const from = text.length > 1 ? now : now + 1;
      const order = options.map((_, i) => (Math.max(0, from) + i) % options.length);
      next = order.find((i) => usable(i) && options[i]!.label.toLowerCase().startsWith(text)) ?? now;
    } else return;
    event.preventDefault();
    event.stopPropagation();
    rows[next]?.focus();
  };

  return (
    <>
      <select
        ref={(el) => {
          field.current = el;
          if (typeof ref === 'function') ref(el);
          else if (ref) ref.current = el;
        }}
        id={id}
        className={`select ${className}`}
        aria-label={label}
        aria-controls={open ? listId : undefined}
        aria-expanded={open || undefined}
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onPointerDown={(event) => {
          pointer.current = event.pointerType;
        }}
        onMouseDown={(event) => {
          if (event.button !== 0 || disabled || pointer.current === 'touch') return;
          event.preventDefault();
          event.currentTarget.focus();
          setOpen(!open);
        }}
        onKeyDown={(event) => {
          pointer.current = 'mouse';
          if (event.metaKey || event.ctrlKey || ![' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
          event.preventDefault();
          setOpen(true);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      {open && (
        <div
          ref={list}
          id={listId}
          className="pop-menu select-menu"
          role="listbox"
          aria-label={label ?? field.current?.labels?.[0]?.textContent ?? undefined}
          onKeyDown={onListKey}
          // A press on the menu's edge keeps the focus, and never reaches a label around the select.
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => event.preventDefault()}
        >
          {options.map((option) => (
            <div
              key={option.value}
              role="option"
              tabIndex={-1}
              className="pop-item"
              aria-selected={option.value === value}
              aria-disabled={option.disabled || undefined}
              onClick={() => choose(option)}
            >
              {coloured && <span className={`select-square ${option.color ?? ''}`} aria-hidden="true" />}
              <span className="pop-item-text">{option.label}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

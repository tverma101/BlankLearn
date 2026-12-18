import { useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useScrollFade } from './useScrollFade';

export type ComboOption = {
  value: string;
  label: string;
  group?: string;
  hint?: string;
  /** Small tags after the label, also searchable. */
  badges?: readonly string[];
  /** What the closed box shows when this is chosen, if not the label. */
  display?: string;
  /** A small picture before the closed box's text (a provider logo). */
  icon?: ReactNode;
  /** The closed box's tooltip when this is chosen. */
  detail?: string;
};

type Props = {
  id?: string;
  /** Accessible name when there's no <label htmlFor={id}>. */
  label?: string;
  options: readonly ComboOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** A last row that does something other than pick, e.g. "Add or manage models…". */
  action?: { label: string; run: () => void };
  /** Open the list above the box, for pickers near the bottom of the screen. */
  up?: boolean;
  className?: string;
  title?: string;
};

const ACTION = '\u0000action';

/** A picker you can type into to filter: shows the choice, opens a list, keyboard-first. */
export default function Combobox({ id, label, options, value, onChange, placeholder, action, up, className, title }: Props) {
  const auto = useId();
  const inputId = id ?? `${auto}-input`;
  const listId = `${auto}-list`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const fade = useScrollFade<HTMLUListElement>();
  const selected = options.find((o) => o.value === value);

  const shown = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const hits = options.filter((o) => {
      const text = `${o.label} ${o.display ?? ''} ${o.group ?? ''} ${o.hint ?? ''} ${o.badges?.join(' ') ?? ''}`.toLowerCase();
      return words.every((w) => text.includes(w));
    });
    return action ? [...hits, { value: ACTION, label: action.label }] : hits;
  }, [options, query, action]);

  const openList = () => {
    if (open) return;
    setQuery('');
    const at = options.findIndex((o) => o.value === value);
    setActive(Math.max(0, at));
    setOpen(true);
  };
  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const pick = (option: ComboOption | undefined) => {
    if (!option) return;
    close();
    if (option.value === ACTION) action?.run();
    else onChange(option.value);
  };

  const optionId = (i: number) => `${listId}-${i}`;
  return (
    <div className={`combo${open ? ' is-open' : ''}${up ? ' is-up' : ''}${selected?.icon && !open ? ' has-icon' : ''}${className ? ` ${className}` : ''}`}>
      {selected?.icon && !open && (
        <span className="combo-icon" aria-hidden="true">
          {selected.icon}
        </span>
      )}
      <input
        ref={input}
        id={inputId}
        className="text-input combo-input"
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={open && shown[active] ? optionId(active) : undefined}
        autoComplete="off"
        spellCheck={false}
        title={title ?? selected?.detail}
        value={open ? query : (selected?.display ?? selected?.label ?? '')}
        placeholder={open ? (selected?.display ?? selected?.label ?? placeholder) : placeholder}
        onFocus={openList}
        onClick={openList}
        onBlur={close}
        onChange={(event) => {
          if (!open) setOpen(true);
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          // Enter and the arrows belong to the IME while composing a candidate.
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            if (!open) return openList();
            const step = event.key === 'ArrowDown' ? 1 : -1;
            setActive((i) => (shown.length ? (i + step + shown.length) % shown.length : 0));
          } else if (event.key === 'Enter' && open) {
            event.preventDefault();
            pick(shown[active]);
          } else if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
      />
      <span className="combo-caret" aria-hidden="true">
        ▾
      </span>
      {open && (
        <ul ref={fade} id={listId} className="combo-list" role="listbox" aria-label={label}>
          {shown.length === (action ? 1 : 0) && <li className="combo-empty">No match</li>}
          {shown.map((o, i) => {
            const heading = o.group && o.group !== shown[i - 1]?.group ? o.group : null;
            return [
              heading && (
                <li key={`g-${heading}`} className="combo-group" role="presentation">
                  {heading}
                </li>
              ),
              <li
                key={o.value}
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                className={`combo-option${i === active ? ' is-active' : ''}${o.value === ACTION ? ' is-action' : ''}`}
                // Keep focus in the box so the click lands before blur closes the list.
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => setActive(i)}
                onClick={() => pick(o)}
                ref={(node) => {
                  if (node && i === active) node.scrollIntoView?.({ block: 'nearest' });
                }}
              >
                <span className="combo-label">{o.label}</span>
                {o.badges && o.badges.length > 0 && (
                  <span className="combo-badges">
                    {o.badges.map((b) => (
                      <span key={b} className="combo-badge">
                        {b}
                      </span>
                    ))}
                  </span>
                )}
                {o.hint && <span className="combo-hint">{o.hint}</span>}
              </li>
            ];
          })}
        </ul>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import { useSlidingBlock } from '../motion';

type ChoiceProps<T> = { name: string; label: string; value: T; options: ReadonlyArray<{ id: T; label: string }>; onChange: (v: T) => void };

/** A small set of radio buttons that reads as one switch. */
export function Choice<T extends string | number>({ name, label, value, options, onChange }: ChoiceProps<T>) {
  const bar = useSlidingBlock<HTMLDivElement>(`choice-${name}`, value);
  return (
    <div ref={bar} className="seg-group" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <label key={o.id} className={`seg-item${value === o.id ? ' is-on' : ''}`}>
          <input type="radio" name={name} className="sr-only" checked={value === o.id} onChange={() => onChange(o.id)} />
          {o.label}
        </label>
      ))}
    </div>
  );
}

type NumberProps = { name: string; label: string; value: number; presets: readonly number[]; min: number; max: number; zero?: string; onChange: (v: number) => void };

/** The usual numbers as one switch; "…" takes any other, which then has a place in the row. */
export function NumberChoice({ name, label, value, presets, min, max, zero, onChange }: NumberProps) {
  const [text, setText] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  /** Closing the field removes what had focus; the number chosen takes it. */
  const backToRow = useRef(false);
  useEffect(() => {
    if (text !== null || !backToRow.current) return;
    backToRow.current = false;
    row.current?.querySelector<HTMLInputElement>('input:checked')?.focus();
  }, [text]);
  const close = () => {
    backToRow.current = true;
    setText(null);
    setRefused(false);
  };
  const numbers = [...new Set([...presets, value])].sort((a, b) => a - b);
  return (
    <div className="choice-number" ref={row}>
      <Choice name={name} label={label} value={value} options={numbers.map((n) => ({ id: n, label: n === 0 && zero ? zero : String(n) }))} onChange={onChange} />
      {text === null ? (
        <button type="button" className="choice-other" aria-label={`${label}: other number`} onClick={() => setText('')}>
          …
        </button>
      ) : (
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            const next = Number(text);
            if (!text.trim() || !Number.isInteger(next) || next < min || next > max) {
              setRefused(true);
              return;
            }
            onChange(next);
            close();
          }}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
        >
          <input
            className="text-input settings-num"
            type="number"
            inputMode="numeric"
            aria-label={`${label}, ${min} to ${max}`}
            aria-invalid={refused || undefined}
            aria-describedby={refused ? `${name}-refused` : undefined}
            min={min}
            max={max}
            autoFocus
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setRefused(false);
            }}
          />
          <button type="submit" className="btn btn-primary">
            Set
          </button>
        </form>
      )}
      {refused && (
        <p id={`${name}-refused`} className="field-error" role="alert">
          Enter a whole number from {min} to {max}.
        </p>
      )}
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';
import type { ChoiceOption } from '../ai/choices';
import { internalRoute } from '../ai/chat';

const COLORS = ['c-violet', 'c-amber', 'c-mint', 'c-sky', 'c-coral'];
const TYPING = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/**
 * Tappable choices under an AI reply, as numbered tiles. Tapping a plain
 * choice sends its text as the learner's next message; a choice with an
 * in-app address opens that screen. The last row takes the learner's own
 * answer. Once they have answered (tapped one, or typed their own message),
 * a quiet spent row is left: pass `disabled` for that.
 */
export default function Choices({
  choices,
  disabled = false,
  onPick,
  onOpen
}: {
  choices: ChoiceOption[];
  disabled?: boolean;
  onPick: (text: string) => void;
  onOpen?: (href: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [own, setOwn] = useState('');
  const live = !disabled && choices.length > 0;
  // Keys 1 to n press the tiles, and the next one goes to the last row, only from inside the chat (a study screen
  // beside it has number keys of its own) and never while typing.
  useEffect(() => {
    if (!live) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.ctrlKey || event.metaKey || event.altKey || !/^[1-9]$/.test(event.key)) return;
      const target = event.target instanceof Element ? event.target : null;
      const chat = root.current?.closest('.assistant') ?? root.current;
      if (!chat || !target || target.closest(TYPING) || document.querySelector('dialog[open], [aria-modal="true"]')) return;
      if (!chat.contains(target) && !(target === document.body && chat.classList.contains('is-page'))) return;
      const row = root.current?.querySelectorAll<HTMLElement>('.choice-tile, .choice-own input')[Number(event.key) - 1];
      if (!row) return;
      event.preventDefault();
      if (row instanceof HTMLInputElement) row.focus();
      else row.click();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [live]);
  if (!choices.length) return null;
  const item = (choice: ChoiceOption, i: number) => {
    const key = `${choice.label}-${i}`;
    const className = disabled ? 'btn btn-outline choice-btn' : `choice-tile ${COLORS[i % COLORS.length]}`;
    const body = disabled ? (
      choice.label
    ) : (
      <>
        <b aria-hidden="true">{i + 1}</b>
        <span>{choice.label}</span>
      </>
    );
    const route = choice.href ? internalRoute(choice.href) : null;
    if (!route) {
      return (
        <button key={key} type="button" className={className} disabled={disabled} onClick={() => onPick(choice.send ?? choice.label)}>
          {body}
        </button>
      );
    }
    return (
      <a
        key={key}
        className={className}
        href={route}
        aria-disabled={disabled || undefined}
        onClick={(e) => {
          if (disabled) {
            e.preventDefault();
            return;
          }
          if (onOpen) {
            e.preventDefault();
            onOpen(route);
          }
        }}
      >
        {body}
      </a>
    );
  };
  if (disabled) {
    return (
      <div className="choice-row" role="group" aria-label="Suggested next steps">
        {choices.map(item)}
      </div>
    );
  }
  return (
    <div ref={root} className="choice-ask" role="group" aria-label="Suggested next steps">
      <div className="choice-tiles">{choices.map(item)}</div>
      <form
        className="choice-own"
        onSubmit={(event) => {
          event.preventDefault();
          if (own.trim()) onPick(own.trim());
        }}
      >
        <b aria-hidden="true">{choices.length + 1}</b>
        <input type="text" value={own} maxLength={2_000} placeholder="Something else" aria-label="Something else" enterKeyHint="send" onChange={(event) => setOwn(event.target.value)} />
        {own.trim() && (
          <button type="submit" className="btn btn-primary btn-sm">
            Send
          </button>
        )}
      </form>
    </div>
  );
}

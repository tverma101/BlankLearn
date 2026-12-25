/** The small controls around a chat message: icon buttons, flipping between versions, and messages waiting to be sent. */
import { BarIcon } from './ChatAudio';

export const CHAT_ICONS = {
  again: 'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  listen: 'M4 10v4h4l5 4V6L8 10zM17 9a4 4 0 0 1 0 6',
  note: 'M6 3h9l4 4v14H6zM12 10v7M8.5 13.5h7',
  done: 'M5 12l5 5L20 7',
  edit: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
  earlier: 'M15 6l-6 6l6 6',
  later: 'M9 6l6 6l-6 6',
  remove: 'M6 6l12 12M18 6L6 18'
};

export function IconAction({ icon, label, onClick, disabled = false, className = '' }: { icon: keyof typeof CHAT_ICONS; label: string; onClick: () => void; disabled?: boolean; className?: string }) {
  return (
    <button type="button" className={`chat-act${className ? ` ${className}` : ''}`} aria-label={label} title={label} disabled={disabled} onClick={onClick}>
      <BarIcon d={CHAT_ICONS[icon]} />
    </button>
  );
}

/** Reads the reply aloud; while it does, three moving bars, and pressing again stops it. */
export function ListenAction({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={`chat-act${on ? ' is-on' : ''}`} aria-label={on ? 'Stop listening' : 'Listen'} title={on ? 'Stop listening' : 'Listen'} onClick={onToggle}>
      {on ? (
        <span className="chat-eq" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      ) : (
        <BarIcon d={CHAT_ICONS.listen} />
      )}
    </button>
  );
}

/** ‹ 2 / 3 ›: which version of the question this is. `at` is the question's place in the chat. */
export function VersionSwitch({ at, index, count, disabled, onShow }: { at: number; index: number; count: number; disabled: boolean; onShow: (to: number) => void }) {
  return (
    <span className="chat-versions" role="group" aria-label={`Version ${index + 1} of ${count}`} data-versions={at}>
      <IconAction icon="earlier" label="Earlier version" disabled={disabled || index === 0} onClick={() => onShow(index - 1)} />
      <span aria-hidden="true">
        {index + 1} / {count}
      </span>
      <IconAction icon="later" label="Later version" disabled={disabled || index === count - 1} onClick={() => onShow(index + 1)} />
    </span>
  );
}

/** Messages written while a reply runs, in the order they will be sent. */
export function QueuedMessages({ items, onRemove }: { items: readonly { id: number; label: string }[]; onRemove: (id: number) => void }) {
  if (!items.length) return null;
  return (
    <ul className="as-queue" aria-label="Sends after this reply">
      {items.map((item, i) => (
        <li key={item.id}>
          <b>{i === 0 ? 'Next' : 'Then'}</b>
          <span className="as-queue-text">{item.label}</span>
          <IconAction icon="remove" label={`Don’t send “${item.label.slice(0, 60)}”`} onClick={() => onRemove(item.id)} />
        </li>
      ))}
    </ul>
  );
}

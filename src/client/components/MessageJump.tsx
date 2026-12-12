import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import { notePreview } from '../notes';

/** One of your messages in the chat, as the strip lists it, with the reply it got ('' while there is none). */
export type JumpEntry = { key: string; text: string; reply: string };

interface Props {
  entries: readonly JumpEntry[];
  /** The scrolling chat log. */
  logRef: RefObject<HTMLDivElement | null>;
  /** Each row's offset from the top of the list, for rows the window has not rendered. */
  offsetsRef: RefObject<Map<string, number>>;
  onJump: (key: string) => void;
}

const preview = (text: string) => notePreview({ body: text });

/** Where each rendered row starts in the log's scroll content. Rows the window left out are not here. */
function renderedTops(log: HTMLElement): Map<string, number> {
  const base = log.scrollTop - log.getBoundingClientRect().top;
  const tops = new Map<string, number>();
  for (const el of log.querySelectorAll<HTMLElement>('[data-rowkey]')) tops.set(el.dataset.rowkey!, base + el.getBoundingClientRect().top);
  return tops;
}

/**
 * A strip of short lines beside the chat, one per message you sent. The
 * longer line is where you are; hover or focus one to read it, click to go back
 * to it. Arrow keys move along the strip. Scrolling re-renders only this.
 */
function MessageJump({ entries, logRef, offsetsRef, onJump }: Props) {
  const [current, setCurrent] = useState(0);
  /** The line whose card is open, and how far down the strip it is. */
  const [shown, setShown] = useState<{ index: number; top: number } | null>(null);
  const listRef = useRef<HTMLOListElement | null>(null);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  /** The line just clicked, kept marked when its message is too near the end to reach the top. */
  const pickedRef = useRef<number | null>(null);

  useEffect(() => {
    const log = logRef.current;
    if (!log) return;
    let raf = 0;
    const update = () => {
      raf = 0;
      const list = entriesRef.current;
      // The message you're reading: the last one that starts above a line just under where a jump lands.
      const line = log.scrollTop + 64;
      const tops = renderedTops(log);
      let at = 0;
      for (let i = 0; i < list.length; i++) {
        const top = tops.get(list[i]!.key) ?? offsetsRef.current.get(list[i]!.key);
        if (top !== undefined && top <= line) at = i;
      }
      // At the very end, the last message is the one in view even if it is short.
      if (log.scrollTop + log.clientHeight >= log.scrollHeight - 4) at = Math.min(pickedRef.current ?? Infinity, list.length - 1);
      else pickedRef.current = null;
      setCurrent((prev) => (prev === at ? prev : at));
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    log.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      log.removeEventListener('scroll', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [logRef, offsetsRef, entries]);

  const at = Math.min(current, entries.length - 1);
  // A chat with more lines than fit scrolls the strip itself; keep your place in view.
  useEffect(() => {
    const list = listRef.current;
    const tick = list?.children[at] as HTMLElement | undefined;
    if (!list || !tick) return;
    if (tick.offsetTop < list.scrollTop || tick.offsetTop + tick.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = tick.offsetTop - list.clientHeight / 2;
    }
  }, [at, entries.length]);

  /** Open a line's card beside it, or close it once the strip has scrolled the line away. */
  const show = (index: number) => {
    const list = listRef.current?.getBoundingClientRect();
    const tick = listRef.current?.children[index]?.getBoundingClientRect();
    if (!list || !tick) return;
    const top = tick.top + tick.height / 2 - list.top;
    setShown(top < 0 || top > list.height ? null : { index, top });
  };
  const focusTick = (index: number) => {
    const next = Math.max(0, Math.min(entries.length - 1, index));
    listRef.current?.querySelectorAll<HTMLButtonElement>('button')[next]?.focus();
  };

  if (entries.length < 2) return null;
  const open = shown && entries[shown.index];
  return (
    <nav className="msg-jump" aria-label="Jump back in this chat">
      <ol ref={listRef} onMouseLeave={() => setShown(null)} onScroll={() => shown && show(shown.index)}>
        {entries.map((entry, i) => (
          <li key={entry.key}>
            <button
              type="button"
              className={`msg-jump-tick${i === at ? ' is-current' : ''}`}
              aria-current={i === at ? 'location' : undefined}
              aria-label={`Jump to ${i + 1} of ${entries.length}: ${preview(entry.text)}`}
              tabIndex={i === at ? 0 : -1}
              onMouseEnter={() => show(i)}
              onFocus={() => show(i)}
              onBlur={() => setShown(null)}
              onClick={() => {
                pickedRef.current = i;
                setCurrent(i);
                onJump(entry.key);
              }}
              onKeyDown={(event) => {
                const step = { ArrowUp: -1, ArrowDown: 1, Home: -Infinity, End: Infinity }[event.key];
                if (step === undefined) return;
                event.preventDefault();
                focusTick(Number.isFinite(step) ? i + step : step < 0 ? 0 : entries.length - 1);
              }}
            >
              <span aria-hidden="true" />
            </button>
          </li>
        ))}
      </ol>
      {open && (
        <div className="msg-jump-card" aria-hidden="true" style={{ top: shown.top }}>
          <span className="msg-jump-ask">{preview(open.text)}</span>
          {preview(open.reply) && <span className="msg-jump-reply">{preview(open.reply)}</span>}
        </div>
      )}
    </nav>
  );
}

export default memo(MessageJump);

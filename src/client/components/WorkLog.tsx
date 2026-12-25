import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { RETRIED_MESSAGE, STATE_LABEL, doingText, failureText, toolLabel, type ActionRecord } from '../ai/actions';
import type { EditorSet } from './CardEditor';
import ActionCard, { type Decision, type PendingWrite } from './ActionCard';
import { useTickWhenVisible } from './useVisibleInterval';
import { formatWorkMs } from './workTime';

export { formatWorkMs };

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/**
 * Whether a later call in the same turn succeeded at the same job after this
 * failed row: the same tool and, when the failed call named its job (a title,
 * name or topic), the same job, so a failed "Cells" set is not counted as
 * retried by a later "Plants" set.
 */
export function wasRetriedLater(actions: readonly ActionRecord[], index: number): boolean {
  const a = actions[index];
  if (!a || a.state !== 'failed' || a.undone) return false;
  return actions
    .slice(index + 1)
    .some((b) => b.tool === a.tool && b.state === 'done' && !b.undone && (a.job === undefined || b.job === a.job));
}

/** The row text a learner reads: a friendly tool name where an old record kept the raw "Use …" summary. */
const displaySummary = (a: ActionRecord): string => (/^Use [a-z0-9_]+$/i.test(a.summary) ? toolLabel(a.tool) : a.summary);

/** A failed row's plain sentence (or its retried wording) plus any technical text kept behind Details. */
function failureDisplay(a: ActionRecord, retried: boolean): { message: string; tech?: string } {
  const ft = failureText(a);
  if (!retried) return ft;
  const tech = ft.tech ?? (a.detail && a.detail !== RETRIED_MESSAGE ? a.detail : undefined);
  return { message: RETRIED_MESSAGE, tech };
}

/**
 * The one line a finished turn folds to: how long it took, whether it
 * thought, and how many tools it used (with failures called out).
 */
export function summarizeWork(input: {
  ms?: number;
  thinkingMs?: number;
  hasThinking?: boolean;
  actions?: readonly ActionRecord[];
}): string {
  const actions = input.actions ?? [];
  const tools = actions.length;
  const failed = actions.filter((a, i) => a.state === 'failed' && !wasRetriedLater(actions, i)).length;
  const stepMs = actions.reduce((sum, a) => sum + (a.ms ?? 0), 0);
  const total = input.ms ?? input.thinkingMs ?? (stepMs > 0 ? stepMs : undefined);
  const lead = total !== undefined ? `Worked for ${formatWorkMs(total)}` : input.hasThinking ? 'Thought first' : 'Worked';
  const parts: string[] = [];
  if (input.hasThinking || input.thinkingMs !== undefined) parts.push('thought');
  if (tools) parts.push(`used ${plural(tools, 'tool')}`);
  if (failed) parts.push(`${failed} failed`);
  return parts.length ? `${lead} · ${parts.join(', ')}` : lead;
}

/** What a running reply is doing, for the pill in the chat and the status shown on other pages. */
export type AskLiveStatus = {
  label: string;
  startedAt: number;
  /** The newest words from the chat: the latest thought, or the reply as it is written; once done, its first line. */
  detail?: string;
  /** The reply has finished; tookMs is how long it took. */
  done?: boolean;
  /** Needs the learner (an action waits for OK), or ended in a problem: shown in its own colour. */
  tone?: 'waiting' | 'problem';
  tookMs?: number;
};

/** The live pill's words: the step under way, most specific first. */
export function liveLabel(input: {
  compacting?: boolean;
  waiting?: boolean;
  actions: readonly ActionRecord[];
  drafting?: string | null;
  reply?: string;
  thinking?: string;
}): string {
  if (input.compacting) return 'Summarizing earlier messages…';
  if (input.waiting) return 'Waiting for your OK';
  const running = [...input.actions].reverse().find((a) => a.state === 'running' && !a.undone);
  if (running) return doingText(/^Use [a-z0-9_]+$/i.test(running.summary) ? toolLabel(running.tool) : running.summary);
  if (input.drafting) return doingText(toolLabel(input.drafting));
  if (input.reply) return 'Writing the reply…';
  if (input.thinking) return 'Thinking…';
  return 'Working…';
}

/** One line of Markdown as plain words: no links, emphasis, code ticks, headings or list marks. */
export function plainLine(line: string): string {
  return line
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The newest finished step, as a result rather than a verb: "Saved: Create set “Cells”". */
export function lastResult(actions: readonly ActionRecord[]): string {
  const last = [...actions].reverse().find((a) => !a.undone && (a.state === 'done' || a.state === 'failed'));
  if (!last) return '';
  return `${last.state === 'failed' ? 'Failed' : 'Done'}: ${last.detail || last.summary}`;
}

/** The first line of a finished reply, for the status shown on other pages. */
export function replyLead(text: string, max = 120): string {
  const first = text.split('\n').map(plainLine).find((l) => l && !/^\(?(stopped|reply incomplete\.?)\)?$/i.test(l)) ?? '';
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

/** The latest line of the model's thinking, cut to fit one line under the pill. */
export function thinkingTail(text: string, max = 140): string {
  const lines = text.split('\n').map(plainLine).filter(Boolean);
  const last = lines[lines.length - 1] ?? '';
  return last.length > max ? `…${last.slice(last.length - max + 1).trimStart()}` : last;
}

type Props = {
  /** The turn is still running: the pill ticks and the sheet offers Stop. */
  live?: boolean;
  /** When the turn started (ms epoch), for the live clock. */
  startedAt?: number;
  /** Replaces "Working…" on the live pill, e.g. while earlier messages are summarized. */
  label?: string;
  /** Shown under the live pill once the turn has run 20 seconds. */
  hint?: string;
  /** The latest line of thinking, shown faintly under the live pill. */
  preview?: string;
  thinkingText?: string;
  thinkingMs?: number;
  /** Reasoning is still arriving. */
  thinkingLive?: boolean;
  /** Whole-turn duration once finished. */
  workMs?: number;
  /** Finished this session (not loaded history): its saves are still news. */
  fresh?: boolean;
  /** Open the sheet when this log mounts (a live sheet handing over to its finished reply). */
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  onStop?: () => void;
  actions?: readonly ActionRecord[];
  pending?: ReadonlyMap<string, PendingWrite>;
  undos?: ReadonlyMap<string, unknown>;
  onUndo?: (id: string) => void | Promise<void>;
  onOpen?: (href: string) => void;
  onDecide?: (id: string, decision: Decision) => void;
  sets?: readonly EditorSet[];
};

const statusGlyph = (a: ActionRecord): string => {
  if (a.undone) return '↩';
  if (a.state === 'done') return '✓';
  if (a.state === 'failed') return '✕';
  if (a.state === 'proposed') return '●';
  if (a.state === 'cancelled') return '–';
  return '';
};

/** How long a live turn runs before the pill shows its hint. */
const SLOW_MS = 20_000;

/**
 * Saves waiting for the learner's OK. They are a question to the learner, so
 * they stay in the chat; the rest of the work lives in the activity sheet.
 */
export function PendingActions({
  actions = [],
  pending,
  onDecide,
  sets = []
}: Pick<Props, 'actions' | 'pending' | 'onDecide' | 'sets'>) {
  const waiting = actions.filter((a) => a.state === 'proposed' && pending?.has(a.id));
  if (!waiting.length) return null;
  return (
    <div className="worklog-pending">
      {waiting.map((a) => (
        <ActionCard
          key={a.id}
          action={a}
          pending={pending?.get(a.id)}
          sets={sets}
          onDecide={onDecide ? (d) => onDecide(a.id, d) : undefined}
        />
      ))}
    </div>
  );
}

/**
 * One AI turn's work: the reasoning and every tool call, in order. The chat
 * shows only a one-line status (a pill above the box while it runs, a line
 * on the finished reply); tapping it opens the steps in a sheet, with Open
 * and Undo for each save. Screen readers hear only step changes (a new call,
 * or one settling), never each streamed token.
 */
export default function WorkLog({
  live = false,
  startedAt,
  label,
  hint,
  preview,
  thinkingText,
  thinkingMs,
  thinkingLive = false,
  workMs,
  fresh = false,
  defaultOpen = false,
  onOpenChange,
  onStop,
  actions = [],
  pending,
  undos,
  onUndo,
  onOpen,
  sets = []
}: Props) {
  const [open, setOpenState] = useState(defaultOpen);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const undoing = useRef(false);
  const [, setTick] = useState(0);
  const [announce, setAnnounce] = useState('');
  const prevSteps = useRef('');
  const toggleRef = useRef<HTMLButtonElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const thinkingId = `${titleId}-thinking`;

  const setOpen = (next: boolean) => {
    setOpenState(next);
    onOpenChange?.(next);
  };

  useTickWhenVisible(live, 1000, () => setTick((t) => t + 1));

  // Announce only step changes: a call starting, settling or failing.
  const steps = actions.map((a) => `${a.id}:${a.state}:${a.undone ? 'u' : ''}`).join('|');
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      prevSteps.current = steps;
      return;
    }
    if (steps === prevSteps.current) return;
    prevSteps.current = steps;
    if (!actions.length) return;
    const last = actions[actions.length - 1];
    if (!last) return;
    const text = displaySummary(last);
    if (last.state === 'failed') setAnnounce(`${text} failed`);
    else if (last.state === 'done') setAnnounce(text);
    else if (last.state === 'proposed') setAnnounce(`${text} — waiting for you`);
    else if (last.state === 'running') setAnnounce(text);
  }, [steps, actions]);

  // The sheet takes focus while open and gives it back to its line after.
  useEffect(() => {
    if (!open) return;
    const back = document.activeElement;
    sheetRef.current?.querySelector<HTMLElement>('.worklog-sheet-close')?.focus();
    // Esc closes it even when focus has left the sheet (say, a button it held went away).
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !sheetRef.current?.contains(document.activeElement)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const target = toggleRef.current ?? back;
      if (target instanceof HTMLElement && target.isConnected) target.focus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const hasThinking = Boolean(thinkingText) || thinkingLive;
  if (!live && !hasThinking && !actions.length) return null;

  const failed = actions.some((a, i) => a.state === 'failed' && !a.undone && !wasRetriedLater(actions, i));
  // Anything here the learner may want: a failure, or a save this session that can still be undone.
  const news = !live && (failed || actions.some((a) => a.write && a.state === 'done' && !a.undone && (fresh || undos?.has(a.id))));
  const undoable = onUndo ? actions.filter((a) => a.write && a.state === 'done' && !a.undone && undos?.has(a.id)) : [];
  const elapsed = live && startedAt ? Date.now() - startedAt : undefined;
  const slow = Boolean(hint) && elapsed !== undefined && elapsed >= SLOW_MS;
  const header = live
    ? `${label ?? 'Working…'}${elapsed !== undefined ? ` ${formatWorkMs(elapsed)}` : ''}${actions.length ? ` · ${plural(actions.length, 'tool')}` : ''}`
    : summarizeWork({ ms: workMs, thinkingMs, hasThinking, actions });

  const close = () => setOpen(false);
  /** Undo removes the button that was pressed: keep focus in the sheet so Tab and Esc still work. */
  const undo = (ids: readonly string[]) => {
    if (undoing.current) return;
    undoing.current = true;
    const next = (start: number): void => {
      for (let i = start; i < ids.length; i++) {
        const result = onUndo?.(ids[i]!);
        if (result instanceof Promise) {
          void result.then(() => next(i + 1), () => next(i + 1));
          return;
        }
      }
      undoing.current = false;
    };
    next(0);
    requestAnimationFrame(() => {
      const box = sheetRef.current;
      if (box && !box.contains(document.activeElement)) box.focus();
    });
  };
  const onSheetKey = (event: KeyboardEvent<HTMLDivElement>) => {
    // Keys stay in the sheet: Esc must not also close the Ask AI panel behind it.
    event.stopPropagation();
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== 'Tab' || !sheetRef.current) return;
    const focusable = Array.from(
      sheetRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], summary, textarea, input, [tabindex="0"]')
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };

  const sheet = (
    <div className="worklog-backdrop" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div
        ref={sheetRef}
        className="worklog-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onSheetKey}
        // Open goes to another page, where the chat may carry on in the dock: leave the sheet behind.
        onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('a[href]')) close();
        }}
      >
        <span className="worklog-grab" aria-hidden="true" />
        <header className="worklog-sheet-head">
          <h2 id={titleId} className="worklog-sheet-title">
            Activity
          </h2>
          <span className="worklog-sheet-meta">{header}</span>
          {live && onStop && (
            <button type="button" className="btn btn-outline btn-sm" onClick={onStop}>
              Stop
            </button>
          )}
          <button type="button" className="btn btn-link worklog-sheet-close" aria-label="Close activity" onClick={close}>
            <span aria-hidden="true">×</span>
          </button>
        </header>
        <div className="worklog-body">
          {hasThinking && (
            <div className="worklog-thinking">
              <button
                type="button"
                className="worklog-thinking-toggle"
                aria-expanded={thinkingOpen}
                aria-controls={thinkingId}
                onClick={() => setThinkingOpen((v) => !v)}
              >
                {thinkingLive ? 'Thinking…' : 'Thought'}
              </button>
              {thinkingOpen && (
                <p className="worklog-thinking-text" id={thinkingId}>
                  {thinkingText}
                </p>
              )}
            </div>
          )}
          {!actions.length && !hasThinking && <p className="meta worklog-empty">Nothing to show yet.</p>}
          <ol className="worklog-steps">
            {actions.map((a, index) => {
              const waiting = pending?.has(a.id);
              const retried = wasRetriedLater(actions, index);
              // While it runs, a failure is often tried again: amber, not red, until the turn ends.
              const soft = live && a.state === 'failed' && !retried;
              const shown = a.state === 'failed' ? failureDisplay(a, retried) : null;
              const cls = `worklog-step is-${a.undone ? 'undone' : a.state}${retried ? ' is-retried' : ''}${soft ? ' is-soft' : ''}`;
              // Saves keep their card (Open, Undo, Details); the question itself is asked in the chat.
              if (a.write && !waiting) {
                return (
                  <li key={a.id} className={cls}>
                    <ActionCard
                      action={a}
                      sets={sets}
                      retried={retried}
                      onUndo={a.state === 'done' && !a.undone && undos?.has(a.id) && onUndo ? () => undo([a.id]) : undefined}
                    />
                  </li>
                );
              }
              return (
                <li key={a.id} className={cls}>
                  <span className="worklog-step-row">
                    <span className={`worklog-step-glyph${a.state === 'running' && !a.undone ? ' is-running' : ''}`} aria-hidden="true">
                      {soft ? '↻' : statusGlyph(a)}
                    </span>
                    <span className="worklog-step-main">
                      <span className="worklog-step-summary">{displaySummary(a)}</span>
                      {waiting ? (
                        <span className="worklog-step-detail">Waiting for your OK in the chat.</span>
                      ) : shown ? (
                        <>
                          {shown.message && <span className="worklog-step-detail">{shown.message}</span>}
                          {soft && <span className="worklog-step-detail">The AI can try again.</span>}
                          {shown.tech && (
                            <details className="worklog-tech">
                              <summary>Details</summary>
                              <p>{shown.tech}</p>
                            </details>
                          )}
                        </>
                      ) : (
                        a.detail && <span className="worklog-step-detail">{a.detail}</span>
                      )}
                    </span>
                    <span className="sr-only">{a.undone ? 'Undone' : soft ? 'Didn’t work yet' : STATE_LABEL[a.state]}</span>
                    {a.href &&
                      (onOpen ? (
                        <button type="button" className="btn btn-link worklog-open" onClick={() => onOpen(a.href as string)}>
                          Open
                        </button>
                      ) : (
                        <a className="btn btn-link worklog-open" href={a.href}>
                          Open
                        </a>
                      ))}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
        {undoable.length > 1 && (
          <footer className="worklog-sheet-foot">
            <button
              type="button"
              className="btn btn-outline btn-sm"
              // Newest first, so a folder is put back after the things saved into it.
              onClick={() => undo([...undoable].reverse().map((a) => a.id))}
            >
              Undo all {undoable.length}
            </button>
          </footer>
        )}
      </div>
    </div>
  );

  return (
    <section className={`worklog${live ? ' is-live' : ''}${news ? ' has-news' : ''}${failed && !live ? ' has-failed' : ''}`} aria-label="Work log">
      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>
      <button
        ref={toggleRef}
        type="button"
        className="worklog-toggle"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className={`worklog-glyph${live ? ' is-live' : ''}`} aria-hidden="true" />
        <span className="worklog-title">{header}</span>
        <span className="worklog-chevron" aria-hidden="true">
          ›
        </span>
      </button>
      {live && preview && (
        <p className="worklog-preview" aria-hidden="true">
          {preview}
        </p>
      )}
      {live && slow && <p className="meta worklog-hint">{hint}</p>}
      {open && typeof document !== 'undefined' && createPortal(sheet, document.body)}
    </section>
  );
}

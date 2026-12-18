import { useEffect, useId, useRef, useState } from 'react';
import { RETRIED_MESSAGE, STATE_LABEL, failureText, toolLabel, type ActionRecord } from '../ai/actions';
import type { EditorSet } from './CardEditor';
import ActionCard, { type Decision, type PendingWrite } from './ActionCard';
import { useTickWhenVisible } from './useVisibleInterval';

/** A duration as the work log shows it: "1s", "8s", "1m 4s". */
export function formatWorkMs(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(1, Math.round(ms / 1000)) : 1;
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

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

type Props = {
  /** The turn is still running: the log stays open and the header ticks. */
  live?: boolean;
  /** When the turn started (ms epoch), for the live clock. */
  startedAt?: number;
  thinkingText?: string;
  thinkingMs?: number;
  /** Reasoning is still arriving. */
  thinkingLive?: boolean;
  /** Whole-turn duration once finished. */
  workMs?: number;
  /** Finished this session (not loaded history): write turns stay open. */
  fresh?: boolean;
  actions?: readonly ActionRecord[];
  pending?: ReadonlyMap<string, PendingWrite>;
  undos?: ReadonlyMap<string, unknown>;
  onUndo?: (id: string) => void;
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

/**
 * One AI turn's work log: the reasoning and every tool call, in order.
 * Live it is an open timeline; finished it folds to one summary line that
 * expands on click or Enter. Screen readers hear only step changes (a new
 * call, or one settling), never each streamed token.
 */
export default function WorkLog({
  live = false,
  startedAt,
  thinkingText,
  thinkingMs,
  thinkingLive = false,
  workMs,
  fresh = false,
  actions = [],
  pending,
  undos,
  onUndo,
  onOpen,
  onDecide,
  sets = []
}: Props) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [, setTick] = useState(0);
  const [announce, setAnnounce] = useState('');
  const prevSteps = useRef('');
  const bodyId = useId();
  const thinkingId = `${bodyId}-thinking`;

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
    const label = displaySummary(last);
    if (last.state === 'failed') setAnnounce(`${label} failed`);
    else if (last.state === 'done') setAnnounce(label);
    else if (last.state === 'proposed') setAnnounce(`${label} — waiting for you`);
    else if (last.state === 'running') setAnnounce(label);
  }, [steps, actions]);

  const hasThinking = Boolean(thinkingText) || thinkingLive;
  if (!live && !hasThinking && !actions.length) return null;

  // Stay open while anything needs the learner: a save waiting for their
  // OK, a failure to notice, or a fresh done write whose Undo window is
  // still open. Everything else folds to the one summary line.
  const needsAttention =
    !live &&
    actions.some(
      (a) =>
        pending?.has(a.id) ||
        a.state === 'failed' ||
        a.undone ||
        a.detail?.startsWith('Couldn\u2019t undo') ||
        (fresh && a.write) ||
        (a.write && a.state === 'done' && !a.undone && undos?.has(a.id))
    );
  const expanded = choice ?? (live || needsAttention);
  const elapsed = live && startedAt ? Date.now() - startedAt : undefined;
  const header = live
    ? `Working${elapsed !== undefined ? `… ${formatWorkMs(elapsed)}` : '…'}${actions.length ? ` · ${plural(actions.length, 'tool')}` : ''}`
    : summarizeWork({ ms: workMs, thinkingMs, hasThinking, actions });
  return (
    <section className="worklog" aria-label="Work log">
      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>
      <button
        type="button"
        className="worklog-toggle"
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={() => setChoice(!expanded)}
      >
        <span className={`worklog-glyph${live ? ' is-live' : ''}`} aria-hidden="true" />
        <span className="worklog-title">{header}</span>
        <span className="worklog-chevron" aria-hidden="true">
          {expanded ? '▾' : '▸'}
        </span>
      </button>
      {expanded && (
        <div className="worklog-body" id={bodyId}>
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
          <ol className="worklog-steps">
            {actions.map((a, index) => {
              const waiting = pending?.get(a.id);
              const undo = undos?.get(a.id);
              const retried = wasRetriedLater(actions, index);
              const shown = a.state === 'failed' ? failureDisplay(a, retried) : null;
              // Writes keep their full card (confirm controls, Open, Undo);
              // reads are one compact row each.
              if (a.write) {
                return (
                  <li key={a.id} className={`worklog-step is-${a.undone ? 'undone' : a.state}${retried ? ' is-retried' : ''}`}>
                    <span className="worklog-step-write">
                      <span className="worklog-step-card">
                        <ActionCard
                          action={a}
                          pending={waiting}
                          sets={sets}
                          retried={retried}
                          onDecide={onDecide ? (d) => onDecide(a.id, d) : undefined}
                          onUndo={a.state === 'done' && !a.undone && undo && onUndo ? () => onUndo(a.id) : undefined}
                        />
                      </span>
                    </span>
                  </li>
                );
              }
              return (
                <li key={a.id} className={`worklog-step is-${a.undone ? 'undone' : a.state}${retried ? ' is-retried' : ''}`}>
                  <span className="worklog-step-row">
                    <span className={`worklog-step-glyph${a.state === 'running' && !a.undone ? ' is-running' : ''}`} aria-hidden="true">
                      {statusGlyph(a)}
                    </span>
                    <span className="worklog-step-main">
                      <span className="worklog-step-summary">{displaySummary(a)}</span>
                      {shown ? (
                        <>
                          {shown.message && <span className="worklog-step-detail">{shown.message}</span>}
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
                    <span className="sr-only">{a.undone ? 'Undone' : STATE_LABEL[a.state]}</span>
                    {a.href &&
                      (onOpen ? (
                        <button
                          type="button"
                          className="btn btn-link worklog-open"
                          onClick={() => onOpen(a.href as string)}
                        >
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
      )}
    </section>
  );
}

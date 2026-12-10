/**
 * Ask AI's action cards (AI-6): every tool call the model makes is kept in
 * the conversation as a record with a state, so the learner sees what is
 * about to be written, confirms or cancels it, and can see afterwards what
 * happened. Pure: no storage or network here.
 */
import type { CardEdits } from '../../core/facts';
import type { CardPair } from '../cardIO';
import type { ToolContext } from './tools';

/** proposed → running → done / failed / cancelled. Reads skip "proposed". */
export type ActionState = 'proposed' | 'running' | 'done' | 'failed' | 'cancelled';

export type ActionRecord = {
  /** The tool call's id. */
  id: string;
  tool: string;
  /** What the learner reads: "Create set “Cells” with 12 cards". */
  summary: string;
  /** A write needs confirmation unless the learner turned on auto-approve for it. */
  write: boolean;
  state: ActionState;
  /** What happened, or why not: "Added 4 cards (1 already there)". */
  detail?: string;
  /** The learner undid it afterwards. */
  undone?: boolean;
};

/**
 * Write tools the learner may let run without a card. A tool that deletes
 * or overwrites the learner's data never belongs here.
 */
export const AUTO_APPROVABLE = ['create_set', 'add_cards', 'create_notes_set'] as const;
export type AutoApproveTool = (typeof AUTO_APPROVABLE)[number];

export const AUTO_APPROVE_LABELS: Record<AutoApproveTool, string> = {
  create_set: 'Create a set from cards',
  add_cards: 'Add cards to a set',
  create_notes_set: 'Create a set from notes'
};

/** How long Undo stays on a finished create or add. */
export const UNDO_MS = 60_000;

export const STATE_LABEL: Record<ActionState, string> = {
  proposed: 'Needs your OK',
  running: 'Working…',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled'
};

/** What the model is told when the learner says no. */
export const CANCELLED_RESULT = { cancelled: true, note: 'The learner cancelled this. Do not try it again unless they ask.' } as const;

const STATES: readonly ActionState[] = ['proposed', 'running', 'done', 'failed', 'cancelled'];
const MAX_ACTIONS = 12;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);

/**
 * Saved records, checked field by field. A card still waiting or running
 * when the page closed can't finish any more, so it loads as cancelled.
 */
export function parseActions(value: unknown): ActionRecord[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: ActionRecord[] = [];
  for (const raw of value.slice(0, MAX_ACTIONS)) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const id = text(r.id, 100);
    const tool = text(r.tool, 60);
    const summary = text(r.summary, 300);
    const state = STATES.find((s) => s === r.state);
    if (!id || !tool || !summary || !state) continue;
    const interrupted = state === 'proposed' || state === 'running';
    const detail = interrupted ? 'Interrupted: the chat was closed before this finished.' : text(r.detail, 300);
    out.push({
      id,
      tool,
      summary,
      write: r.write === true,
      state: interrupted ? 'cancelled' : state,
      ...(detail ? { detail } : {}),
      ...(r.undone === true ? { undone: true } : {})
    });
  }
  return out.length ? out : undefined;
}

/** One line per action for later requests, so the model knows what already happened. */
export function actionNotes(actions: readonly ActionRecord[] | undefined): string {
  if (!actions?.length) return '';
  return actions
    .map((a) => `(Action: ${a.summary}: ${a.undone ? 'done, then undone by the learner' : STATE_LABEL[a.state].toLowerCase()}${a.detail && !a.undone ? `. ${a.detail}` : ''})`)
    .join('\n');
}

/** What adding cards changed, so Undo can put the set back exactly. */
export type AddResult = { added: number; skipped: number; overflow?: number; before: CardEdits; after: CardEdits };

/**
 * What App gives the assistant: the tool context, with writes that also
 * report what Undo needs, and the two undo paths. An undo returns false
 * when it would touch anything the learner has done since.
 */
export type AppTools = Omit<ToolContext, 'createSet' | 'addCards' | 'createNotesSet'> & {
  createSet: (cards: CardPair[], title: string) => Promise<{ setId: string; created: boolean }>;
  addCards: (setId: string, cards: CardPair[]) => Promise<AddResult>;
  createNotesSet: (markdown: string) => Promise<{ setId: string; created: boolean }>;
  /** Remove a set this chat created, if it's still untouched. */
  undoCreate: (setId: string) => boolean;
  /** Put a set's edits back to `before`, if they are still exactly `after`. */
  undoAdd: (setId: string, before: CardEdits, after: CardEdits) => boolean;
};

const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** The line a finished write shows under its summary. */
export function resultDetail(tool: string, result: unknown): string | undefined {
  const r = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>;
  if (tool === 'add_cards' && typeof r.added === 'number') {
    const notes = [
      ...(typeof r.skipped === 'number' && r.skipped ? [`${r.skipped} already there`] : []),
      ...(typeof r.overflow === 'number' && r.overflow ? [`${count(r.overflow, 'card')} over the 200-card limit`] : [])
    ];
    const suffix = notes.length ? ` (${notes.join('; ')})` : '';
    return r.added ? `Added ${count(r.added, 'card')}${suffix}.` : `Nothing new to add${suffix}.`;
  }
  if (tool === 'create_set' || tool === 'create_notes_set') return 'Saved as a set.';
  return undefined;
}

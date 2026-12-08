/**
 * Ask AI's action cards (AI-6): every tool call the model makes is kept in
 * the conversation as a record with a state, so the learner sees what is
 * about to be written, confirms or cancels it, and can see afterwards what
 * happened. Pure: no storage or network here.
 */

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

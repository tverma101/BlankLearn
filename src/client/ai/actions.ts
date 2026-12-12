/**
 * Ask AI's action cards (AI-6): every tool call the model makes is kept in
 * the conversation as a record with a state, so the learner sees what is
 * about to be written, confirms or cancels it, and can see afterwards what
 * happened. Pure: no storage or network here.
 */
import type { CardEdits } from '../../core/facts';
import type { CardPair } from '../cardIO';
import type { Folder } from '../folders';
import type { Note } from '../notes';
import type { Quiz, QuizQuestion } from '../quizzes';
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
  /** Where the thing it made lives, e.g. "#/set/ab12cd34". */
  href?: string;
  /** The learner undid it afterwards. */
  undone?: boolean;
};

/**
 * Write tools the learner may let run without a card. A tool that deletes
 * or overwrites the learner's data never belongs here. Kept while the
 * settings parser still reads the old per-tool list; saves now run
 * straight away unless the learner turned on "ask before saving".
 */
export const AUTO_APPROVABLE = ['create_set', 'add_cards', 'create_notes_set'] as const;
export type AutoApproveTool = (typeof AUTO_APPROVABLE)[number];

export const AUTO_APPROVE_LABELS: Record<AutoApproveTool, string> = {
  create_set: 'Create a set from cards',
  add_cards: 'Add cards to a set',
  create_notes_set: 'Create a set from notes'
};

/** Every save: runs at once by default, behind a card only when confirmSaves is on. */
export const SAVE_TOOLS = ['create_set', 'add_cards', 'create_notes_set', 'create_note', 'create_quiz', 'create_folder', 'create_study_packs', 'move_to_folder', 'create_set_from_note', 'merge_sets', 'duplicate_item', 'star_cards', 'set_exam_plan', 'set_difficulty', 'open_screen'] as const;
export type SaveTool = (typeof SAVE_TOOLS)[number];

/** What a note, quiz or folder save reports back, enough to link and undo it. */
export type CreatedItem = { id: string; kind: 'note' | 'quiz' | 'folder' };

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
/** Room for every call one long reply can make (24 rounds of calls); the cap only guards corrupt storage. */
const MAX_ACTIONS = 64;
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
    const href = typeof r.href === 'string' && r.href.startsWith('#/') ? r.href.slice(0, 80) : undefined;
    out.push({
      id,
      tool,
      summary,
      write: r.write === true,
      state: interrupted ? 'cancelled' : state,
      ...(detail ? { detail } : {}),
      ...(href ? { href } : {}),
      ...(r.undone === true ? { undone: true } : {})
    });
  }
  return out.length ? out : undefined;
}

/** One line per action for later requests, so the model knows what already happened. */
export function actionNotes(actions: readonly ActionRecord[] | undefined): string {
  if (!actions?.length) return '';
  return actions
    .map((a) => `(Action: ${a.summary}: ${a.undone ? 'done, then undone by the learner' : STATE_LABEL[a.state].toLowerCase()}${a.detail && !a.undone ? `. ${a.detail}` : ''}${a.href && !a.undone ? ` ${a.href}` : ''})`)
    .join('\n');
}

/** What adding cards changed, so Undo can put the set back exactly. */
export type AddResult = { added: number; skipped: number; overflow?: number; before: CardEdits; after: CardEdits };

/**
 * What App gives the assistant: the tool context, with writes that also
 * report what Undo needs, and the two undo paths. An undo returns false
 * when it would touch anything the learner has done since.
 */
export type AppTools = Omit<
  ToolContext,
  'createSet' | 'addCards' | 'createNotesSet' | 'moveSet' | 'folders' | 'notes' | 'quizzes' | 'createFolder' | 'createNote' | 'createQuiz' | 'moveItem' | 'undoItem'
> & {
  createSet: (cards: CardPair[], title: string, folderId?: string | null) => Promise<{ setId: string; created: boolean }>;
  addCards: (setId: string, cards: CardPair[]) => Promise<AddResult>;
  createNotesSet: (markdown: string, folderId?: string | null) => Promise<{ setId: string; created: boolean }>;
  /** Put a set in a folder (or take it out, with null). */
  moveSet: (id: string, folderId: string | null) => Promise<boolean> | boolean;
  /** The folders, notes and quizzes in the library (libraryTools.ts over the stores). */
  folders: () => readonly Folder[];
  notes: () => readonly Note[];
  quizzes: () => readonly Quiz[];
  createFolder: (name: string, parentId?: string | null) => Folder | null;
  createNote: (input: { title: string; markdown: string; folderId?: string | null }) => Note;
  createQuiz: (input: { title: string; questions: QuizQuestion[]; folderId?: string | null }) => Quiz | null;
  moveItem: (kind: 'note' | 'quiz', id: string, folderId: string | null) => boolean;
  /** Remove a note, quiz or folder this chat made, only if it is still exactly as made (`at` is its updatedAt, or createdAt for a folder). */
  undoItem: (kind: 'note' | 'quiz' | 'folder', id: string, at: number) => boolean;
  /** Remove a set this chat created, if it's still untouched. */
  undoCreate: (setId: string, sourceMarkdown: string) => boolean;
  /** Put a set's edits back to `before`, if they are still exactly `after`. */
  undoAdd: (setId: string, before: CardEdits, after: CardEdits) => boolean;
  /** Study-tool callbacks (studyTools.ts), when App supplies them. */
  setStarred?: (setId: string, cardIds: readonly string[], starred: boolean) => boolean;
  openRoute?: (href: string) => boolean;
  setExamSettings?: (kind: 'set' | 'folder', id: string, change: { examDate?: string | null; examCapacity?: number | null }) => boolean;
  setDifficulty?: (setId: string, level: number) => boolean;
  linkNoteToSet?: (noteId: string, setId: string) => void;
};

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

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
  if (tool === 'create_study_packs') {
    const created = (r.created && typeof r.created === 'object' ? r.created : {}) as Record<string, unknown>;
    const parts = [
      typeof created.folders === 'number' && created.folders ? count(created.folders, 'folder') : '',
      typeof created.notes === 'number' && created.notes ? count(created.notes, 'note') : '',
      typeof created.sets === 'number' && created.sets ? count(created.sets, 'set') : '',
      typeof created.quizzes === 'number' && created.quizzes ? count(created.quizzes, 'quiz', 'quizzes') : ''
    ].filter(Boolean);
    const saved = parts.length ? `Saved ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts[0]}` : 'Nothing saved';
    const failed = Array.isArray(r.errors) ? r.errors.length : 0;
    return `${saved}${failed ? `; ${count(failed, 'part')} failed` : ''}.`;
  }
  if (tool === 'create_set' || tool === 'create_notes_set') return 'Saved as a set.';
  if (tool === 'create_note') return 'Saved as a note.';
  if (tool === 'create_quiz') return 'Saved as a quiz.';
  if (tool === 'create_folder') return 'Saved as a folder.';
  if (tool === 'move_to_folder') return 'Moved.';
  if (tool === 'create_set_from_note') return r.existing ? 'That set already existed.' : 'Made a blanks set from the note.';
  if (tool === 'merge_sets') return r.existing ? 'That merged set already existed.' : 'Saved the merged set.';
  if (tool === 'duplicate_item') return 'Saved a copy.';
  if (tool === 'star_cards') return r.starred === false ? 'Unstarred.' : 'Starred.';
  if (tool === 'set_exam_plan') return 'Exam plan updated.';
  if (tool === 'set_difficulty') return 'Difficulty updated for next time.';
  if (tool === 'open_screen') return 'Opened.';
  return undefined;
}

/** Where a finished save lives, from the tool's result (and, for adds and moves, its input). */
export function resultHref(tool: string, result: unknown, input?: unknown): string | undefined {
  const r = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>;
  const inp = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const id = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  if (tool === 'create_study_packs') {
    const packs = Array.isArray(r.packs) ? (r.packs as Array<Record<string, unknown>>) : [];
    if (packs.length === 1) {
      const pack = packs[0] ?? {};
      if (id(pack.folderId)) return `#/folder/${pack.folderId}`;
      if (id(pack.noteId)) return `#/note/${pack.noteId}`;
      if (id(pack.setId)) return `#/set/${pack.setId}`;
      if (id(pack.quizId)) return `#/quiz/${pack.quizId}`;
    }
    return packs.length ? '#/library' : undefined;
  }
  if (tool === 'create_set' || tool === 'create_notes_set') return id(r.setId) ? `#/set/${r.setId}` : undefined;
  if (tool === 'add_cards') return id(r.setId) ? `#/set/${r.setId}` : id(inp.setId) ? `#/set/${inp.setId}` : undefined;
  if (tool === 'create_note') return id(r.id) ? `#/note/${r.id}` : undefined;
  if (tool === 'create_quiz') return id(r.id) ? `#/quiz/${r.id}` : undefined;
  if (tool === 'create_folder') return id(r.id) ? `#/folder/${r.id}` : undefined;
  if (tool === 'create_set_from_note' || tool === 'merge_sets' || tool === 'set_difficulty') return id(r.setId) ? `#/set/${r.setId}` : undefined;
  if (tool === 'duplicate_item') {
    const kind = r.kind ?? inp.kind;
    const itemId = id(r.id);
    if (!itemId) return undefined;
    return kind === 'note' ? `#/note/${itemId}` : kind === 'quiz' ? `#/quiz/${itemId}` : `#/set/${itemId}`;
  }
  if (tool === 'star_cards') return id(r.setId) ? `#/set/${r.setId}` : id(inp.setId) ? `#/set/${inp.setId}` : undefined;
  if (tool === 'set_exam_plan') {
    const kind = r.kind ?? inp.kind;
    const itemId = id(r.id) ?? id(inp.id);
    return itemId ? (kind === 'folder' ? `#/folder/${itemId}` : `#/set/${itemId}`) : undefined;
  }
  if (tool === 'open_screen') return id(r.href) ?? (typeof inp.destination === 'string' && inp.destination.startsWith('#/') ? inp.destination : undefined);
  if (tool === 'move_to_folder') {
    const kind = r.kind ?? inp.kind;
    const itemId = id(r.id) ?? id(inp.id);
    const folderId = id(r.folderId) ?? id(inp.folderId);
    if (folderId) return `#/folder/${folderId}`;
    if (kind === 'note') return itemId ? `#/note/${itemId}` : '#/library';
    if (kind === 'quiz') return itemId ? `#/quiz/${itemId}` : '#/library';
    return itemId ? `#/set/${itemId}` : '#/library';
  }
  return undefined;
}

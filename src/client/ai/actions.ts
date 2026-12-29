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
import type { Deck } from '../decks';
import type { SlidesSpec } from '../visuals/artifacts/design';
import type { Quiz, QuizQuestion } from '../quizzes';
import type { ToolContext } from './tools';

/** proposed → running → done / failed / cancelled. Private lookups also need approval. */
export type ActionState = 'proposed' | 'running' | 'done' | 'failed' | 'cancelled';

/** One thing a finished save made, kept so chat compaction can carry it exactly (see compaction.ts). */
export type CreatedRef = { kind: 'set' | 'note' | 'quiz' | 'deck' | 'folder'; id: string; title: string };

export type ActionRecord = {
  /** The tool call's id. */
  id: string;
  tool: string;
  /** What the learner reads: "Create set “Cells” with 12 cards". */
  summary: string;
  /** A write needs confirmation unless the learner turned on auto-approve for it. */
  write: boolean;
  /** This call requires permission to send saved data to the provider. */
  sharing?: boolean;
  state: ActionState;
  /** What happened, or why not: "Added 4 cards (1 already there)". For a failed validation this is the short plain sentence; the raw error lives in techDetail. */
  detail?: string;
  /** The technical error behind a failed row, kept for a collapsed Details view and never shown by default. */
  techDetail?: string;
  /** Where the thing it made lives, e.g. "#/set/ab12cd34". */
  href?: string;
  /** The learner undid it afterwards. */
  undone?: boolean;
  /** What this call created (finished saves only), for the compaction ledger. */
  created?: CreatedRef[];
  /** When the call started (ms epoch), while it runs or waits. */
  startedAt?: number;
  /** How long the call took once it settled, for the work log. */
  ms?: number;
  /**
   * What the call was about (its title, name or topic, lower-cased), so a
   * failed call only counts as retried when a later call did the same job.
   */
  job?: string;
};

/** A call's job key from its raw arguments (an object or its JSON text); undefined when it names none. */
export function jobKey(args: unknown): string | undefined {
  let value = args;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const r = value as Record<string, unknown>;
  for (const key of ['title', 'name', 'topic']) {
    const v = r[key];
    if (typeof v === 'string' && v.trim()) return v.trim().toLowerCase().slice(0, 120);
  }
  return undefined;
}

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
export const SAVE_TOOLS = ['create_set', 'add_cards', 'create_notes_set', 'create_note', 'create_quiz', 'add_quiz_questions', 'create_presentation', 'create_folder', 'create_study_packs', 'move_to_folder', 'create_set_from_note', 'create_set_from_quiz', 'merge_sets', 'duplicate_item', 'star_cards', 'set_exam_plan', 'set_difficulty', 'set_daily_goal', 'open_screen', 'memory'] as const;
export type SaveTool = (typeof SAVE_TOOLS)[number];

/** What a note, quiz or folder save reports back, enough to link and undo it. */
export type CreatedItem = { id: string; kind: 'note' | 'quiz' | 'deck' | 'folder' };

export const STATE_LABEL: Record<ActionState, string> = {
  proposed: 'Needs your OK',
  running: 'Working…',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled'
};

/** What the model is told when the learner says no. */
export const CANCELLED_RESULT = { cancelled: true, note: 'The learner cancelled this. Do not try it again unless they ask.' } as const;

/** Short learner-facing names for each tool, for rows that have no fuller summary (a failed validation). */
export const TOOL_LABELS: Record<string, string> = {
  list_sets: 'Look at your sets',
  search_sets: 'Search your sets',
  get_set: 'Read a set',
  get_progress: 'Check your progress',
  get_dashboard: 'Check your progress',
  list_library: 'Look at what you have saved',
  read_note: 'Read a note',
  search: 'Search your notes and sets',
  create_set: 'Make a set',
  add_cards: 'Add cards',
  create_notes_set: 'Make a notes set',
  create_folder: 'Make a folder',
  create_note: 'Save a note',
  create_quiz: 'Make a quiz',
  add_quiz_questions: 'Add quiz questions',
  create_study_packs: 'Make study packs',
  move_to_folder: 'Move an item',
  list_cards: 'List cards',
  read_quiz: 'Read a quiz',
  list_due: 'Check what is due',
  get_weak_spots: 'Find weak spots',
  create_set_from_note: 'Make a set from a note',
  // Retired: named only so saved chats still read properly.
  create_set_from_quiz: 'Make cards from a quiz',
  open_screen: 'Open a screen',
  offer_choices: 'Offer choices',
  star_cards: 'Star cards',
  set_exam_plan: 'Set an exam plan',
  set_difficulty: 'Set difficulty',
  set_daily_goal: 'Set your daily goal',
  merge_sets: 'Merge sets',
  duplicate_item: 'Copy an item',
  create_presentation: 'Make a presentation',
  read_presentation: 'Read a presentation',
  memory: 'Update memory',
  search_past_chats: 'Search past chats'
};

/** The friendly name for a tool row: its label, or its id with underscores turned into words. */
export function toolLabel(tool: string): string {
  const known = TOOL_LABELS[tool];
  if (known) return known;
  const words = tool.replace(/_/g, ' ').trim();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : 'Do a step';
}

const DOING: Readonly<Record<string, string>> = {
  Add: 'Adding', Check: 'Checking', Copy: 'Copying', Create: 'Creating', Find: 'Finding', List: 'Listing', Look: 'Looking',
  Make: 'Making', Merge: 'Merging', Move: 'Moving', Offer: 'Offering', Open: 'Opening', Read: 'Reading', Save: 'Saving',
  Search: 'Searching', Set: 'Setting', Star: 'Starring', Update: 'Updating'
};

/** A step as it happens, for the live status: "Make study packs" reads "Making study packs…". */
export function doingText(summary: string): string {
  const text = summary.trim() || 'Working';
  const space = text.indexOf(' ');
  const verb = space < 0 ? text : text.slice(0, space);
  const doing = DOING[verb];
  return `${doing ? `${doing}${space < 0 ? '' : text.slice(space)}` : text}…`;
}

/** What a failed first try shows once a later call in the same turn succeeds at the same job. */
export const RETRIED_MESSAGE = 'Didn’t work first time, so the AI tried again.';

/**
 * What a failed row shows the learner: a short plain sentence, with any raw
 * tool error kept aside as tech for a collapsed Details view. Records saved
 * before techDetail existed carry the raw error in detail; those are
 * recognised and turned into the plain sentence here.
 */
export function failureText(a: ActionRecord): { message: string; tech?: string } {
  const raw = a.detail ?? '';
  const tech = a.techDetail ?? (/^(Invalid arguments for|There is no tool called)/.test(raw) ? raw : undefined);
  if (!tech) return { message: raw };
  if (a.techDetail) return { message: raw || 'The AI sent this in the wrong shape, so it did not run.', tech };
  const message = tech.startsWith('There is no tool called')
    ? 'The AI asked for a tool that is not available, so nothing ran.'
    : 'The AI sent this in the wrong shape, so it did not run.';
  return { message, tech };
}

const STATES: readonly ActionState[] = ['proposed', 'running', 'done', 'failed', 'cancelled'];
const CREATED_KINDS: readonly CreatedRef['kind'][] = ['set', 'note', 'quiz', 'deck', 'folder'];

/** The `created` list of a saved record, checked field by field. */
export function parseCreated(value: unknown): CreatedRef[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: CreatedRef[] = [];
  for (const raw of value.slice(0, MAX_ACTIONS)) {
    if (!raw || typeof raw !== 'object') continue;
    const r = raw as Record<string, unknown>;
    const id = typeof r.id === 'string' && r.id.trim() ? r.id.slice(0, 64) : null;
    const kind = CREATED_KINDS.find((k) => k === r.kind);
    if (!id || !kind) continue;
    out.push({ kind, id, title: typeof r.title === 'string' ? r.title.replace(/\s+/g, ' ').trim().slice(0, 200) : '' });
  }
  return out.length ? out : undefined;
}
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
    const techDetail = interrupted ? undefined : text(r.techDetail, 1200);
    const href = typeof r.href === 'string' && r.href.startsWith('#/') ? r.href.slice(0, 80) : undefined;
    const created = interrupted ? undefined : parseCreated(r.created);
    const startedAt = typeof r.startedAt === 'number' && Number.isFinite(r.startedAt) && r.startedAt > 0 ? r.startedAt : undefined;
    const ms =
      !interrupted && typeof r.ms === 'number' && Number.isFinite(r.ms) && r.ms >= 0 && r.ms < 3_600_000 ? Math.round(r.ms) : undefined;
    const job = text(r.job, 120);
    out.push({
      id,
      tool,
      summary,
      write: r.write === true,
      ...(r.sharing === true ? { sharing: true } : {}),
      state: interrupted ? 'cancelled' : state,
      ...(detail ? { detail } : {}),
      ...(techDetail ? { techDetail } : {}),
      ...(href ? { href } : {}),
      ...(r.undone === true ? { undone: true } : {}),
      ...(job ? { job } : {}),
      ...(created ? { created } : {}),
      ...(startedAt ? { startedAt } : {}),
      ...(ms !== undefined ? { ms } : {})
    });
  }
  return out.length ? out : undefined;
}

/**
 * What waits for an OK when the learner chose "Ask me" for looking at saved
 * work, whatever they chose for saves. Operations on existing items can also
 * disclose saved titles, study data or content (for example, star_cards,
 * duplicate_item or create_set_from_note); a new item made from this reply's
 * own data does not need that extra permission.
 */
export function needsSharingApproval(
  tool: { name: string; permission: 'read' | 'write' },
  input: unknown,
  madeHere: ReadonlySet<string>
): boolean {
  if (tool.permission === 'read' && tool.name !== 'offer_choices') return true;
  if (tool.name === 'set_daily_goal' || tool.name === 'memory') return true;
  const record = input as Record<string, unknown>;
  const ids: string[] = [];
  const add = (kind: string, value: unknown) => { if (typeof value === 'string' && value) ids.push(`${kind}:${value}`); };
  for (const kind of ['set', 'note', 'quiz', 'deck', 'folder']) add(kind, record[`${kind}Id`]);
  add('folder', record.parentId);
  // Generic ids come with a validated kind; ids in different stores are not
  // interchangeable, even if their strings happen to match.
  if (typeof record.kind === 'string') add(record.kind, record.id);
  if (Array.isArray(record.setIds)) record.setIds.forEach((id) => add('set', id));
  const route = (value: unknown) => {
    if (typeof value !== 'string') return;
    const [, kind, id] = value.split('/');
    if (kind && ['set', 'folder', 'note', 'quiz', 'deck'].includes(kind)) add(kind, id);
  };
  if (tool.name === 'open_screen') route(record.destination);
  if (tool.name === 'offer_choices' && Array.isArray(record.choices)) {
    for (const choice of record.choices) if (choice && typeof choice === 'object') route(choice.open);
  }
  if (tool.name === 'create_study_packs' && Array.isArray(record.packs)) {
    for (const pack of record.packs) {
      add('folder', pack.folderId);
      add('folder', pack.folder?.parentId);
    }
  }
  return ids.some((id) => !madeHere.has(id));
}

/** One line per action for later requests, so the model knows what already happened. */
export function actionNotes(actions: readonly ActionRecord[] | undefined): string {
  if (!actions?.length) return '';
  return actions
    .map((a) => a.sharing && a.state !== 'done'
      ? `(Action: ${toolLabel(a.tool)}: not shared)`
      : `(Action: ${a.summary}: ${a.undone ? 'done, then undone by the learner' : STATE_LABEL[a.state].toLowerCase()}${a.detail && !a.undone ? `. ${a.detail}` : ''}${a.href && !a.undone ? ` ${a.href}` : ''})`)
    .join('\n');
}

/** What adding cards changed, so Undo can put the set back exactly. */
export type AddResult = { added: number; skipped: number; overflow?: number; decoys?: number; topics?: number; before: CardEdits; after: CardEdits };

/**
 * What App gives the assistant: the tool context, with writes that also
 * report what Undo needs, and the two undo paths. An undo returns false
 * when it would touch anything the learner has done since.
 */
export type AppTools = Omit<
  ToolContext,
  'createSet' | 'addCards' | 'createNotesSet' | 'moveSet' | 'folders' | 'notes' | 'quizzes' | 'decks' | 'createFolder' | 'createNote' | 'createQuiz' | 'createDeck' | 'moveItem' | 'undoItem'
> & {
  createSet: (cards: CardPair[], title: string, folderId?: string | null) => Promise<{ setId: string; created: boolean }>;
  addCards: (setId: string, cards: CardPair[]) => Promise<AddResult>;
  createNotesSet: (markdown: string, folderId?: string | null, extras?: Pick<CardEdits, 'decoys' | 'topics'>) => Promise<{ setId: string; created: boolean }>;
  /** Put a set in a folder (or take it out, with null). */
  moveSet: (id: string, folderId: string | null) => Promise<boolean> | boolean;
  /** The folders, notes and quizzes in the library (libraryTools.ts over the stores). */
  folders: () => readonly Folder[];
  notes: () => readonly Note[];
  quizzes: () => readonly Quiz[];
  decks: () => readonly Deck[];
  createFolder: (name: string, parentId?: string | null) => Folder | null;
  createNote: (input: { title: string; markdown: string; folderId?: string | null }) => Note;
  createQuiz: (input: { title: string; questions: QuizQuestion[]; folderId?: string | null }) => Quiz | null;
  createDeck: (input: { spec: SlidesSpec; folderId: string | null }) => Deck | null;
  moveItem: (kind: 'note' | 'quiz' | 'deck', id: string, folderId: string | null, restoreUpdatedAt?: number) => boolean;
  /** Remove a note, quiz, presentation or folder this chat made, only if it is still exactly as made (`at` is its updatedAt, or createdAt for a folder). */
  undoItem: (kind: 'note' | 'quiz' | 'deck' | 'folder', id: string, at: number) => boolean;
  /** Remove a set this chat created, if it's still untouched. */
  undoCreate: (setId: string, sourceMarkdown: string) => boolean;
  /** Put a set's edits back to `before`, if they are still exactly `after`. */
  undoAdd: (setId: string, before: CardEdits, after: CardEdits) => boolean;
  /** Call before an AI star change, and the result after it, so a set this chat made stays undoable unless the learner changed it. */
  trackCreatedSet?: (setId: string) => () => void;
  /** App's recent-list updater, for study-tool settings applied in the lazy chat chunk. */
  applyRecent?: (change: (list: import('../recent').RecentQuiz[]) => import('../recent').RecentQuiz[]) => void;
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
    if (!r.added && typeof r.topics === 'number' && r.topics) return `Added topics to ${count(r.topics, 'card')}.`;
    if (!r.added && typeof r.decoys === 'number' && r.decoys) return `Added wrong answers for ${count(r.decoys, 'card')}.`;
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
  if (tool === 'create_note') return r.existing ? 'That note already existed.' : 'Saved as a note.';
  if (tool === 'create_quiz') return r.existing ? 'That quiz already existed.' : 'Saved as a quiz.';
  if (tool === 'create_presentation') return typeof r.slides === 'number' ? `Saved as a presentation (${count(r.slides, 'slide')}).` : 'Saved as a presentation.';
  if (tool === 'create_folder') return 'Saved as a folder.';
  if (tool === 'move_to_folder') return 'Moved.';
  if (tool === 'add_quiz_questions') return typeof r.added === 'number' ? `Added ${count(r.added, 'question')}.` : 'Questions added.';
  if (tool === 'create_set_from_quiz') return 'Saved as a set.';
  if (tool === 'set_daily_goal') return typeof r.dailyGoal === 'number' ? `Daily goal set to ${r.dailyGoal} answers a day.` : 'Daily goal updated.';
  if (tool === 'create_set_from_note') return r.existing ? 'That set already existed.' : 'Made a blanks set from the note.';
  if (tool === 'merge_sets') return r.existing ? 'That merged set already existed.' : 'Saved the merged set.';
  if (tool === 'duplicate_item') return 'Saved a copy.';
  if (tool === 'star_cards') return r.starred === false ? 'Unstarred.' : 'Starred.';
  if (tool === 'set_exam_plan') return 'Exam plan updated.';
  if (tool === 'set_difficulty') return 'Difficulty updated for next time.';
  if (tool === 'open_screen') return 'Opened.';
  if (tool === 'memory') {
    if (r.duplicate) return 'Already remembered.';
    const label = r.target === 'user' ? 'About you' : 'Memory';
    return typeof r.usage === 'number' && typeof r.limit === 'number' ? `${label}: ${r.usage}/${r.limit} characters.` : 'Saved to memory.';
  }
  if (tool === 'search_past_chats') return Array.isArray(r.matches) ? `${r.matches.length} past ${r.matches.length === 1 ? 'chat' : 'chats'} matched.` : undefined;
  if (tool === 'offer_choices') return 'Choices shown under the reply.';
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
    return packs.length ? '#/notes' : undefined;
  }
  if (tool === 'create_set' || tool === 'create_notes_set' || tool === 'create_set_from_quiz') return id(r.setId) ? `#/set/${r.setId}` : undefined;
  if (tool === 'add_quiz_questions') return id(r.quizId) ? `#/quiz/${r.quizId}` : id(inp.quizId) ? `#/quiz/${inp.quizId}` : undefined;
  if (tool === 'set_daily_goal') return '#/dashboard';
  if (tool === 'add_cards') return id(r.setId) ? `#/set/${r.setId}` : id(inp.setId) ? `#/set/${inp.setId}` : undefined;
  if (tool === 'create_note') return id(r.id) ? `#/note/${r.id}` : undefined;
  if (tool === 'create_quiz') return id(r.id) ? `#/quiz/${r.id}` : undefined;
  if (tool === 'create_presentation') return id(r.id) ? `#/deck/${r.id}` : undefined;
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
    if (kind === 'note') return itemId ? `#/note/${itemId}` : '#/notes';
    if (kind === 'quiz') return itemId ? `#/quiz/${itemId}` : '#/quizzes';
    if (kind === 'deck') return itemId ? `#/deck/${itemId}` : '#/notes';
    return itemId ? `#/set/${itemId}` : '#/sets';
  }
  return undefined;
}

/**
 * What a finished save created, with exact titles, for the compaction ledger.
 * Titles come from the tool result first, then the checked input; a pack's
 * result rows line up with its input packs by index.
 */
export function createdItems(tool: string, result: unknown, input?: unknown): CreatedRef[] {
  const r = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>;
  const inp = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const id = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
  const title = (...candidates: unknown[]): string => {
    for (const c of candidates) if (typeof c === 'string' && c.trim()) return c.replace(/\s+/g, ' ').trim().slice(0, 200);
    return '';
  };
  const one = (kind: CreatedRef['kind'], itemId: string | undefined, ...titles: unknown[]): CreatedRef[] =>
    itemId ? [{ kind, id: itemId, title: title(...titles) }] : [];
  if (tool === 'create_set' || tool === 'create_notes_set' || tool === 'create_set_from_quiz') return one('set', id(r.setId), r.title, inp.title);
  if (tool === 'create_note') return one('note', id(r.id), r.title, inp.title);
  if (tool === 'create_quiz') return one('quiz', id(r.id), r.title, inp.title);
  if (tool === 'create_presentation') return one('deck', id(r.id), r.title, inp.title);
  if (tool === 'create_folder') return one('folder', id(r.id), r.name, inp.name);
  if (tool === 'create_study_packs') {
    const packs = Array.isArray(r.packs) ? (r.packs as Array<Record<string, unknown>>) : [];
    const inputs = Array.isArray(inp.packs) ? (inp.packs as Array<Record<string, unknown>>) : [];
    const out: CreatedRef[] = [];
    packs.forEach((pack, i) => {
      const given = inputs[i] ?? {};
      const noteIn = (given.note && typeof given.note === 'object' ? given.note : {}) as Record<string, unknown>;
      const setIn = (given.set && typeof given.set === 'object' ? given.set : {}) as Record<string, unknown>;
      const quizIn = (given.quiz && typeof given.quiz === 'object' ? given.quiz : {}) as Record<string, unknown>;
      const folderIn = (given.folder && typeof given.folder === 'object' ? given.folder : {}) as Record<string, unknown>;
      // A folder named by id already existed before this chat; only a folder
      // the pack named (or the result names) is recorded as saved here.
      if (id(pack.folderId) && (id(pack.folderName) || Object.keys(folderIn).length)) out.push(...one('folder', id(pack.folderId), pack.folderName, folderIn.name, pack.title));
      out.push(...one('note', id(pack.noteId), noteIn.title, pack.title));
      out.push(...one('set', id(pack.setId), setIn.title, pack.title));
      out.push(...one('quiz', id(pack.quizId), quizIn.title, pack.title));
    });
    return out;
  }
  return [];
}

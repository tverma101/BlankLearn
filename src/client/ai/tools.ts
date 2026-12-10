/**
 * BlankLearn's tools for the AI assistant (AI-5). Each tool has a JSON
 * Schema shown to the model, a zod schema that checks the arguments before
 * anything runs, a permission, a one-line human summary and a handler.
 *
 * Read tools only return what the client already holds: saved sets, their
 * notes, flashcard term/definition pairs from /api/cards (a both-sides,
 * self-graded surface) and stored progress. No tool returns test or learn
 * answer keys (SEC-1). Write tools are thin adapters over the app's own
 * create/add paths, passed in through ToolContext; the assistant confirms
 * them with the learner first (AI-6).
 */
import { z } from 'zod';
import type { StudyCard } from '../../core/facts';
import { snapshotSet, suggestNext, summarizeActivity } from '../activity';
import type { CardPair } from '../cardIO';
import { summarize } from '../progress';
import type { RecentQuiz } from '../recent';
import type { SetProgress } from '../studyStore';

export type ToolPermission = 'read' | 'write';

/** What a tool may touch: the same data and callbacks the screens use. */
export type ToolContext = {
  /** Saved sets, as the library lists them. */
  sets: () => readonly RecentQuiz[];
  progress: (setId: string) => SetProgress;
  /** A set's cards with the learner's edits, from /api/cards. */
  cards: (set: RecentQuiz, progress: SetProgress) => Promise<readonly StudyCard[]>;
  /** Today as a local day number. */
  today: () => number;
  dailyGoal: () => number;
  /** Save cards as a new set (the import path). */
  createSet: (cards: CardPair[], title: string) => Promise<{ setId: string }>;
  /** Add cards to a saved set, skipping ones it has (the add-cards path). */
  addCards: (setId: string, cards: CardPair[]) => Promise<{ added: number; skipped: number }>;
  /** Save notes as a new set (the paste path). */
  createNotesSet: (markdown: string) => Promise<{ setId: string }>;
};

export type RegisteredTool<I = unknown> = {
  name: string;
  description: string;
  /** JSON Schema for the model: only type, properties, required, items, enum and bounds, which every provider accepts. */
  schema: Record<string, unknown>;
  validate: z.ZodType<I>;
  permission: ToolPermission;
  /** One line a learner can read: "Create set “Cells” with 12 cards". Set ids are shown as titles when the context is given. */
  summary: (input: I, context?: Pick<ToolContext, 'sets'>) => string;
  handler: (input: I, context: ToolContext) => Promise<unknown>;
};

/** Bounds that keep a result small enough to send back. */
export const LIMITS = { sets: 50, search: 10, cards: 200, notesChars: 12_000, snippet: 160, newCards: 200, notesBytes: 100 * 1024 } as const;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dateOf = (at: number | null) => (at === null ? null : new Date(at).toISOString().slice(0, 10));
const quote = (s: string) => `“${s.replace(/\s+/g, ' ').trim().slice(0, 80)}”`;
/** A set named for the learner: its title in quotes, or "a set" when the id is unknown. */
const setName = (setId: string, context?: Pick<ToolContext, 'sets'>) => {
  const title = context?.sets().find((s) => s.id === setId)?.title;
  return title ? quote(title) : 'a set';
};

function findSet(context: ToolContext, setId: string): RecentQuiz {
  const set = context.sets().find((s) => s.id === setId);
  if (!set) throw new Error(`No saved set has the id ${setId}. Call list_sets or search_sets for ids.`);
  return set;
}

// --- schemas --------------------------------------------------------------------------

const setIdSchema = z.string().regex(/^[0-9a-z]{1,40}$/, 'a set id from list_sets');
const cardSchema = z.object({ term: z.string().trim().min(1).max(1_000), definition: z.string().trim().min(1).max(1_000) });
const cardsSchema = z.array(cardSchema).min(1).max(LIMITS.newCards);

const SET_ID_JSON = { type: 'string', description: 'A set id from list_sets or search_sets.' };
const CARDS_JSON = {
  type: 'array',
  minItems: 1,
  maxItems: LIMITS.newCards,
  items: {
    type: 'object',
    properties: { term: { type: 'string', maxLength: 1000 }, definition: { type: 'string', maxLength: 1000 } },
    required: ['term', 'definition']
  }
};
const NONE = { type: 'object', properties: {} };

// --- the catalogue --------------------------------------------------------------------

const listSets: RegisteredTool<Record<string, never>> = {
  name: 'list_sets',
  description:
    "List the learner's saved study sets (the 50 most recent; use search_sets to find older ones) with ids, card counts, cards due today, cards memorized and when each was last studied.",
  schema: NONE,
  validate: z.object({}) as unknown as z.ZodType<Record<string, never>>,
  permission: 'read',
  summary: () => 'Look at your sets',
  handler: async (_input, context) => {
    const day = context.today();
    return context
      .sets()
      .slice(0, LIMITS.sets)
      .map((s) => {
        const snap = snapshotSet(s.id, s.title, context.progress(s.id), day);
        return {
          id: s.id,
          title: s.title,
          cards: snap.cards,
          due: snap.due,
          memorized: snap.memorized,
          lastStudied: dateOf(snap.lastStudied),
          recentAccuracy: snap.recentAccuracy,
          testBest: snap.testBest
        };
      });
  }
};

const searchSets: RegisteredTool<{ query: string }> = {
  name: 'search_sets',
  description: 'Find saved sets whose title or notes contain every word of the query. Returns ids, titles and short snippets.',
  schema: { type: 'object', properties: { query: { type: 'string', maxLength: 100, description: 'Words to look for.' } }, required: ['query'] },
  validate: z.object({ query: z.string().trim().min(1).max(100) }),
  permission: 'read',
  summary: ({ query }) => `Search your sets for ${quote(query)}`,
  handler: async ({ query }, context) => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const out: Array<{ id: string; title: string; snippets: string[] }> = [];
    for (const s of context.sets()) {
      const hay = `${s.title}\n${s.sourceMarkdown}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
      const snippets: string[] = [];
      const body = s.sourceMarkdown;
      for (const w of words) {
        const at = body.toLowerCase().indexOf(w);
        if (at < 0 || snippets.length >= 2) continue;
        const start = Math.max(0, at - LIMITS.snippet / 2);
        snippets.push(`${start > 0 ? '…' : ''}${body.slice(start, start + LIMITS.snippet).replace(/\s+/g, ' ').trim()}…`);
      }
      out.push({ id: s.id, title: s.title, snippets });
      if (out.length >= LIMITS.search) break;
    }
    return { matches: out };
  }
};

const getSet: RegisteredTool<{ setId: string; notes?: boolean }> = {
  name: 'get_set',
  description: "One saved set: its title, its notes (Markdown, cut to 12,000 characters) and its flashcards (term and definition, with the learner's edits), up to 200.",
  schema: {
    type: 'object',
    properties: { setId: SET_ID_JSON, notes: { type: 'boolean', description: 'Include the notes (default true).' } },
    required: ['setId']
  },
  validate: z.object({ setId: setIdSchema, notes: z.boolean().optional() }),
  permission: 'read',
  summary: ({ setId }, context) => `Read ${setName(setId, context)}`,
  handler: async ({ setId, notes = true }, context) => {
    const set = findSet(context, setId);
    const progress = context.progress(setId);
    const cards = await context.cards(set, progress);
    const starred = new Set(progress.starred);
    return {
      id: set.id,
      title: set.title,
      ...(notes
        ? { notes: set.sourceMarkdown.slice(0, LIMITS.notesChars), notesCut: set.sourceMarkdown.length > LIMITS.notesChars }
        : {}),
      cardCount: cards.length,
      cards: cards.slice(0, LIMITS.cards).map((c) => ({ term: c.term, definition: c.definition, ...(starred.has(c.id) ? { starred: true } : {}) }))
    };
  }
};

const getProgress: RegisteredTool<{ setId: string }> = {
  name: 'get_progress',
  description: 'How the learner is doing on one set: cards due, memorized and tracked, recent scores by mode, the most-missed cards and the best test score.',
  schema: { type: 'object', properties: { setId: SET_ID_JSON }, required: ['setId'] },
  validate: z.object({ setId: setIdSchema }),
  permission: 'read',
  summary: ({ setId }, context) => `Check your progress on ${setName(setId, context)}`,
  handler: async ({ setId }, context) => {
    const set = findSet(context, setId);
    const progress = context.progress(setId);
    const day = context.today();
    const summary = summarize(progress, await context.cards(set, progress), day);
    return {
      title: set.title,
      due: summary.due,
      memorized: summary.mastered,
      tracked: summary.tracked,
      recent: summary.recent.map((r) => ({ mode: r.mode, percent: r.percent, date: dateOf(r.at) })),
      mostMissed: summary.mostMissed.map((m) => ({ term: m.card.term, misses: m.count })),
      nextDueInDays: summary.nextDue === null ? null : summary.nextDue - day,
      testBest: progress.testBest
    };
  }
};

const getDashboard: RegisteredTool<Record<string, never>> = {
  name: 'get_dashboard',
  description: "The learner's study overview: today's answers against the daily goal, the streak, the last week's accuracy, cards due across all sets and what to study next.",
  schema: NONE,
  validate: z.object({}) as unknown as z.ZodType<Record<string, never>>,
  permission: 'read',
  summary: () => 'Check your dashboard',
  handler: async (_input, context) => {
    const day = context.today();
    const sets = context.sets();
    const progress = sets.map((s) => [s, context.progress(s.id)] as const);
    const activity = summarizeActivity(
      progress.flatMap(([, p]) => p.attempts),
      day
    );
    const rows = progress.map(([s, p]) => snapshotSet(s.id, s.title, p, day));
    const totalDue = rows.reduce((n, r) => n + r.due, 0);
    return {
      todayAnswers: activity.todayAnswers,
      dailyGoal: context.dailyGoal(),
      streak: activity.streak,
      bestStreak: activity.bestStreak,
      weekAnswers: activity.weekAnswers,
      weekAccuracy: activity.weekAccuracy,
      sets: rows.length,
      totalDue,
      next: suggestNext(rows, totalDue).map((s) => ({ text: s.text, ...(s.setId ? { setId: s.setId } : {}) }))
    };
  }
};

const createSet: RegisteredTool<{ title: string; cards: CardPair[] }> = {
  name: 'create_set',
  description: 'Save flashcards as a new study set. The learner reviews and can edit the cards before anything is saved.',
  schema: {
    type: 'object',
    properties: { title: { type: 'string', maxLength: 120, description: 'A short title for the set.' }, cards: CARDS_JSON },
    required: ['title', 'cards']
  },
  validate: z.object({ title: z.string().trim().min(1).max(120), cards: cardsSchema }),
  permission: 'write',
  summary: ({ title, cards }) => `Create set ${quote(title)} with ${plural(cards.length, 'card')}`,
  handler: async ({ title, cards }, context) => {
    const { setId } = await context.createSet(cards, title);
    return { setId, title, cards: cards.length };
  }
};

const addCardsTool: RegisteredTool<{ setId: string; cards: CardPair[] }> = {
  name: 'add_cards',
  description: 'Add flashcards to a saved set. Cards the set already has are skipped. The learner reviews and can edit them first.',
  schema: { type: 'object', properties: { setId: SET_ID_JSON, cards: CARDS_JSON }, required: ['setId', 'cards'] },
  validate: z.object({ setId: setIdSchema, cards: cardsSchema }),
  permission: 'write',
  summary: ({ setId, cards }, context) => `Add ${plural(cards.length, 'card')} to ${setName(setId, context)}`,
  handler: async ({ setId, cards }, context) => {
    const set = findSet(context, setId);
    const { added, skipped } = await context.addCards(setId, cards);
    return { setId, title: set.title, added, skipped };
  }
};

const createNotesSet: RegisteredTool<{ markdown: string }> = {
  name: 'create_notes_set',
  description:
    'Save study notes (Markdown with a # title, key terms in **bold**) as a new set, which BlankLearn turns into fill-in-the-blank practice and flashcards. The learner confirms first.',
  schema: { type: 'object', properties: { markdown: { type: 'string', description: 'The notes, starting with a # title.' } }, required: ['markdown'] },
  validate: z.object({
    markdown: z
      .string()
      .trim()
      .min(1)
      .refine((s) => new TextEncoder().encode(s).length <= LIMITS.notesBytes, 'notes must be under 100 KB')
  }),
  permission: 'write',
  summary: ({ markdown }) => {
    const title = /^#\s+(.+)$/m.exec(markdown)?.[1] ?? 'Untitled notes';
    return `Create a notes set ${quote(title)}`;
  },
  handler: async ({ markdown }, context) => {
    const { setId } = await context.createNotesSet(markdown);
    return { setId };
  }
};

export const TOOLS: readonly RegisteredTool<any>[] = [listSets, searchSets, getSet, getProgress, getDashboard, createSet, addCardsTool, createNotesSet];

export function findTool(name: string): RegisteredTool<unknown> | undefined {
  return TOOLS.find((t) => t.name === name);
}

/** The tools as the model sees them. */
export function toolDefinitions(tools: readonly RegisteredTool<any>[] = TOOLS): Array<{ name: string; description: string; parameters: Record<string, unknown> }> {
  return tools.map((t) => ({ name: t.name, description: t.description, parameters: t.schema }));
}

const describeIssues = (error: z.ZodError) =>
  error.issues
    .slice(0, 5)
    .map((i) => `${i.path.length ? i.path.join('.') : 'arguments'}: ${i.message}`)
    .join('; ');

/** A call checked against the catalogue: the tool, its validated input and its summary; or why it can't run. */
export type PreparedCall = { ok: true; tool: RegisteredTool<unknown>; input: unknown; summary: string } | { ok: false; error: string };

/** Check a call before anything runs: unknown tools and invalid arguments never reach a handler. */
export function prepareCall(name: string, args: unknown, context?: Pick<ToolContext, 'sets'>): PreparedCall {
  const tool = findTool(name);
  if (!tool) return { ok: false, error: `There is no tool called ${name}. Use one of: ${TOOLS.map((t) => t.name).join(', ')}.` };
  const parsed = tool.validate.safeParse(args ?? {});
  if (!parsed.success) return { ok: false, error: `Invalid arguments for ${name}: ${describeIssues(parsed.error)}.` };
  return { ok: true, tool, input: parsed.data, summary: tool.summary(parsed.data, context) };
}

/** Validate and run one call. Errors come back as `{ error }`, so the model can correct itself. */
export async function runTool(name: string, args: unknown, context: ToolContext): Promise<unknown> {
  const prepared = prepareCall(name, args, context);
  if (!prepared.ok) return { error: prepared.error };
  try {
    return await prepared.tool.handler(prepared.input, context);
  } catch (err) {
    return { error: err instanceof Error ? err.message : `${name} failed.` };
  }
}

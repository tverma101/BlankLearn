/**
 * The `memory` and `search_past_chats` tools for Ask AI, modelled on Hermes
 * Agent's built-in memory tool (MIT): bounded stores, substring matching,
 * and an over-budget error that tells the model to consolidate first.
 *
 * Handlers prefer callbacks on the tool context (supplied by Assistant,
 * which registers Undo and enforces the learner's switches); without them
 * they work on the store directly, as in tests. A tool whose switch is off
 * is not offered to the model at all (see visibleTools), and the context
 * callback then refuses as a backstop.
 */

import { z } from 'zod';
import { loadConversations } from './conversations';
import {
  applyMemoryOp,
  entriesOf,
  limitOf,
  loadMemoryState,
  saveMemoryState,
  searchPastChats,
  storeLabel,
  storeUsage,
  type MemoryOp,
  type MemoryOpResult
} from './memory';
import type { RegisteredTool } from './tools';

const quote = (s: string) => `“${(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)}”`;

/** The error text a failed memory write reports: why, how much room to free, and the live entries. */
export function formatMemoryError(result: Extract<MemoryOpResult, { ok: false }>): string {
  const entries = result.entries.length ? result.entries.map((e) => `- ${e}`).join('\n') : '(empty)';
  return `${result.error}\nCurrent entries:\n${entries}`;
}

/** What a successful memory write reports back: usage now, and the live entries so the model can consolidate. */
export function memorySuccess(op: MemoryOp, result: Extract<MemoryOpResult, { ok: true }>): Record<string, unknown> {
  const entries = entriesOf(result.state, op.target);
  return {
    ok: true,
    action: op.action,
    target: op.target,
    ...(result.duplicate ? { duplicate: true } : {}),
    ...(result.removed ? { removed: result.removed } : {}),
    usage: storeUsage(entries),
    limit: limitOf(result.state, op.target),
    entries
  };
}

type MemoryInput = { action: 'add' | 'replace' | 'remove'; target: 'memory' | 'user'; content?: string; oldText?: string };

const memoryTool: RegisteredTool<MemoryInput> = {
  name: 'memory',
  description:
    'Save, update or remove persistent memory. Two stores: target "memory" for study notes (what the learner is studying, what explanations worked) and target "user" for what the learner states about themselves (name to use, level, goals, exam dates, preferences). Actions: add (content), replace (oldText naming the entry to rewrite, content the new text), remove (oldText). oldText is a short phrase that appears in exactly one entry. Entries are one short line each; stores are character-budgeted and a write over budget fails until you consolidate. Saves appear in new chats, not this one.',
  schema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['add', 'replace', 'remove'], description: 'add a new entry, replace one entry, or remove one entry.' },
      target: { type: 'string', enum: ['memory', 'user'], description: '"memory" for study notes, "user" for what the learner states about themselves.' },
      content: { type: 'string', maxLength: 600, description: 'The entry text (add, replace): one short line.' },
      oldText: { type: 'string', maxLength: 600, description: 'A short phrase from the entry to replace or remove; must appear in exactly one entry.' }
    },
    required: ['action', 'target']
  },
  validate: z
    .object({
      action: z.enum(['add', 'replace', 'remove']),
      target: z.enum(['memory', 'user']),
      content: z.string().trim().max(600).optional(),
      oldText: z.string().trim().max(600).optional()
    })
    .refine((v) => v.action !== 'add' || Boolean(v.content), { message: 'content is required when adding' })
    .refine((v) => v.action !== 'replace' || (Boolean(v.content) && Boolean(v.oldText)), { message: 'content and oldText are required when replacing' })
    .refine((v) => v.action !== 'remove' || Boolean(v.oldText), { message: 'oldText is required when removing' }) as unknown as z.ZodType<MemoryInput>,
  permission: 'write',
  summary: ({ action, content, oldText }) =>
    action === 'add' ? `Remembered: ${quote(content ?? '')}` : action === 'replace' ? 'Updated memory' : `Forgot: ${quote(oldText ?? '')}`,
  handler: async (input, context) => {
    const op: MemoryOp = { action: input.action, target: input.target, content: input.content, oldText: input.oldText };
    if (context.memoryApply) return context.memoryApply(op);
    const state = loadMemoryState();
    const result = applyMemoryOp(state, op);
    if (!result.ok) throw new Error(formatMemoryError(result));
    if (!result.duplicate) saveMemoryState(result.state);
    return memorySuccess(op, result);
  }
};

const searchPastChatsTool: RegisteredTool<{ query: string }> = {
  name: 'search_past_chats',
  description:
    'Search the learner\'s saved Ask AI conversations for words they discussed earlier. Returns the best-matching messages as short dated snippets with chat titles. Use it when the learner refers to something from an earlier chat ("like I said last week…").',
  schema: {
    type: 'object',
    properties: { query: { type: 'string', maxLength: 100, description: 'Words to look for in past chats.' } },
    required: ['query']
  },
  validate: z.object({ query: z.string().trim().min(1).max(100) }),
  permission: 'read',
  summary: ({ query }) => `Search your past chats for ${quote(query)}`,
  handler: async ({ query }, context) => {
    const hits = context.searchPastChats ? context.searchPastChats(query) : searchPastChats(loadConversations(), query);
    return { query, matches: hits.map(({ conversationId: _id, score: _score, ...hit }) => hit) };
  }
};

export const MEMORY_TOOLS: readonly RegisteredTool<any>[] = [memoryTool, searchPastChatsTool];
export const MEMORY_TOOL_NAMES: readonly string[] = MEMORY_TOOLS.map((t) => t.name);

/**
 * The tool list to offer the model: every base tool, plus the memory tools
 * the learner's switches (and this chat's toggle) currently allow.
 */
export function visibleTools<T extends { name: string }>(
  base: readonly T[],
  offer: { memory: boolean; search: boolean }
): Array<T | (typeof MEMORY_TOOLS)[number]> {
  const kept = base.filter((t) => !MEMORY_TOOL_NAMES.includes(t.name));
  return [...kept, ...(offer.memory ? [memoryTool] : []), ...(offer.search ? [searchPastChatsTool] : [])];
}

export { storeLabel };

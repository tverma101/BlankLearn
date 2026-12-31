/**
 * Ask AI's persistent memory, modelled on Hermes Agent's built-in memory
 * (Nous Research, MIT): two small bounded stores kept only in this browser.
 *
 * - `memory` — the AI's study notes: what the learner is studying, what
 *   explanations and formats worked, progress context. Default 2,200 chars.
 * - `user` ("About you") — what the learner states about themselves: the
 *   name to use, level, goals, exam dates, preferences. Default 1,375 chars.
 *
 * Entries are short lines. A write that would exceed a budget fails with an
 * error telling the model to consolidate first; nothing is silently dropped
 * and nothing auto-compacts. Both stores are injected into Ask AI's system
 * prompt as a frozen snapshot captured at the start of a chat (the caller
 * keeps it); writes persist at once and appear from the next chat.
 *
 * Storage is one IndexedDB-backed key (`blanklearn:memory:v1`) through
 * clientStorage, so it joins backups and cross-tab sync like every other
 * store. It holds no keys. Recall checks and grading never read it.
 */

import { useSyncExternalStore } from 'react';
import { clientStorage } from '../clientStorage';
import { persist } from '../saveHealth';
import type { Conversation } from './conversations';

export const MEMORY_KEY = 'blanklearn:memory:v1';

export type MemoryTarget = 'memory' | 'user';

export type MemoryState = {
  memory: string[];
  user: string[];
  memoryLimit: number;
  userLimit: number;
  updatedAt: number;
};

export const DEFAULT_MEMORY_LIMIT = 2_200;
export const DEFAULT_USER_LIMIT = 1_375;
/** Sane bounds for the configurable budgets (Settings clamps to these). */
export const MEMORY_LIMIT_RANGE = { min: 500, max: 6_000 } as const;
export const USER_LIMIT_RANGE = { min: 300, max: 4_000 } as const;
/** One entry is one short line. */
export const MAX_ENTRY_CHARS = 600;
const MAX_ENTRIES_PER_STORE = 200;

export const EMPTY_MEMORY: MemoryState = {
  memory: [],
  user: [],
  memoryLimit: DEFAULT_MEMORY_LIMIT,
  userLimit: DEFAULT_USER_LIMIT,
  updatedAt: 0
};

type StoreLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const clampLimit = (value: unknown, fallback: number, range: { min: number; max: number }): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(range.max, Math.max(range.min, Math.round(value))) : fallback;

/** Collapse an entry to one trimmed line, dropping invisible formatting characters. */
export function normalizeEntry(text: string): string {
  return text
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_ENTRY_CHARS);
}

/**
 * Credential-shaped text is refused, never remembered: a key or password
 * typed into a chat could otherwise be written into a store that is then
 * sent to a provider at the start of every chat.
 */
const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}/,
  /\bgh[pousr]_[A-Za-z0-9]{12,}/,
  /\bgithub_pat_\S+/,
  /\bAKIA[0-9A-Z]{16}\b/,
  // Provider key shapes: Gemini, Groq, xAI, Cerebras, Fireworks, Hugging Face, Replicate, Perplexity, NVIDIA.
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\b(?:gsk|fw|hf|r8)_[A-Za-z0-9]{16,}/,
  /\b(?:xai|csk|pplx|nvapi)-[A-Za-z0-9_-]{16,}/,
  // A bare random token (Mistral and others): 32+ characters mixing upper case, lower case and digits.
  /(?<![A-Za-z0-9_-])(?=[A-Za-z0-9_-]*[0-9])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*[A-Z])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/,
  // A bare hex key: 32+ hex digits with both letters and digits.
  /(?<![A-Za-z0-9])(?=[0-9a-fA-F]*[0-9])(?=[0-9a-fA-F]*[a-fA-F])[0-9a-fA-F]{32,}(?![A-Za-z0-9])/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+\S{12,}/,
  /\b(password|passwd|api[_ -]?key|secret|access[_ -]?token)\s*[:=]\s*\S{3,}/i
];

export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((re) => re.test(text));
}

function parseEntries(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of value.slice(0, MAX_ENTRIES_PER_STORE)) {
    if (typeof raw !== 'string') continue;
    const entry = normalizeEntry(raw);
    const key = entry.toLowerCase();
    if (!entry || seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

/** Stored memory, checked field by field. An over-budget store (limit lowered later) is kept whole. */
export function parseMemoryState(raw: string | null): MemoryState {
  let value: unknown = null;
  try {
    value = raw ? JSON.parse(raw) : null;
  } catch {
    value = null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...EMPTY_MEMORY, memory: [], user: [] };
  const v = value as Record<string, unknown>;
  return {
    memory: parseEntries(v.memory),
    user: parseEntries(v.user),
    memoryLimit: clampLimit(v.memoryLimit, DEFAULT_MEMORY_LIMIT, MEMORY_LIMIT_RANGE),
    userLimit: clampLimit(v.userLimit, DEFAULT_USER_LIMIT, USER_LIMIT_RANGE),
    updatedAt: typeof v.updatedAt === 'number' && Number.isFinite(v.updatedAt) && v.updatedAt > 0 ? v.updatedAt : 0
  };
}

// One-entry cache keyed by the stored text, so React snapshots stay stable.
let cachedRaw: string | null | undefined;
let cachedState: MemoryState = EMPTY_MEMORY;

export function loadMemoryState(store: StoreLike | null = clientStorage): MemoryState {
  let raw: string | null = null;
  try {
    raw = store?.getItem(MEMORY_KEY) ?? null;
  } catch {
    raw = null;
  }
  if (raw === cachedRaw) return cachedState;
  cachedRaw = raw;
  cachedState = parseMemoryState(raw);
  return cachedState;
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === MEMORY_KEY || event.key === null) listener();
  };
  if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

/** Save the store now, through the same refused-write path as settings. */
export function saveMemoryState(state: MemoryState, store: StoreLike | null = clientStorage): boolean {
  const saved = persist(MEMORY_KEY, () => JSON.stringify(state), undefined, store);
  notify();
  return saved;
}

/** The live store for React screens, re-rendering on this tab's or another tab's writes. */
export function useMemoryState(): MemoryState {
  return useSyncExternalStore(subscribe, loadMemoryState, loadMemoryState);
}

// --- budgets ------------------------------------------------------------------

/** Characters a store uses in the prompt snapshot: entries joined by the separator the snapshot prints. */
export function storeUsage(entries: readonly string[]): number {
  return entries.length ? entries.join('\n§\n').length : 0;
}

export const entriesOf = (state: MemoryState, target: MemoryTarget): string[] => (target === 'user' ? state.user : state.memory);
export const limitOf = (state: MemoryState, target: MemoryTarget): number => (target === 'user' ? state.userLimit : state.memoryLimit);
export const storeLabel = (target: MemoryTarget): string => (target === 'user' ? 'About you' : 'Memory');

const withEntries = (state: MemoryState, target: MemoryTarget, entries: string[], now: number): MemoryState =>
  target === 'user' ? { ...state, user: entries, updatedAt: now } : { ...state, memory: entries, updatedAt: now };

/** Two stores are the same when both entry lists match exactly (limits and times aside). */
export function sameEntries(a: MemoryState, b: MemoryState): boolean {
  const eq = (x: readonly string[], y: readonly string[]) => x.length === y.length && x.every((entry, i) => entry === y[i]);
  return eq(a.memory, b.memory) && eq(a.user, b.user);
}

// --- matching and operations ----------------------------------------------------

/**
 * Find the one entry `needle` names: a short unique substring. An exact
 * whole-entry match wins; otherwise matching is case-insensitive and must
 * name exactly one entry.
 */
export function matchMemoryEntry(
  entries: readonly string[],
  needle: string
): { ok: true; index: number } | { ok: false; error: string; matches: string[] } {
  const want = needle.replace(/\s+/g, ' ').trim();
  if (!want) return { ok: false, error: 'Give a short phrase from the entry to change or remove.', matches: [] };
  const exact = entries.findIndex((e) => e === want);
  if (exact >= 0) return { ok: true, index: exact };
  const lower = want.toLowerCase();
  const hits = entries.map((e, i) => (e.toLowerCase().includes(lower) ? i : -1)).filter((i) => i >= 0);
  if (hits.length === 1) return { ok: true, index: hits[0]! };
  if (hits.length > 1) {
    return {
      ok: false,
      error: `That matches ${hits.length} entries. Use a longer, more specific phrase that appears in only one.`,
      matches: hits.map((i) => entries[i]!)
    };
  }
  return { ok: false, error: `No entry contains “${want.slice(0, 80)}”.`, matches: closestEntries(entries, want) };
}

/** Entries sharing the most words with `needle`, for a "did you mean" error. */
function closestEntries(entries: readonly string[], needle: string): string[] {
  const words = new Set(needle.toLowerCase().split(/\s+/).filter(Boolean));
  return entries
    .map((entry) => ({ entry, score: [...words].filter((w) => entry.toLowerCase().includes(w)).length }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((r) => r.entry);
}

export type MemoryOp = {
  action: 'add' | 'replace' | 'remove';
  target: MemoryTarget;
  /** New entry text (add, replace). */
  content?: string;
  /** Short unique substring naming the entry (replace, remove). */
  oldText?: string;
};

export type MemoryOpResult =
  | { ok: true; state: MemoryState; duplicate?: boolean; removed?: string }
  | { ok: false; error: string; usage: number; limit: number; entries: string[] };

const formatInt = (n: number): string => n.toLocaleString('en-US');

function overBudget(state: MemoryState, target: MemoryTarget, next: string[]): MemoryOpResult {
  const usage = storeUsage(entriesOf(state, target));
  const limit = limitOf(state, target);
  const over = storeUsage(next) - limit;
  return {
    ok: false,
    error:
      `${storeLabel(target)} is at ${formatInt(usage)}/${formatInt(limit)} characters; this change would exceed the limit by ${formatInt(over)}. ` +
      `Consolidate first: replace or remove entries to free at least ${formatInt(over)} characters, then retry. Nothing was changed.`,
    usage,
    limit,
    entries: [...entriesOf(state, target)]
  };
}

/**
 * Apply one memory operation purely. Add rejects exact duplicates as a
 * no-op success; replace and remove match by short unique substring; any
 * write past the budget fails whole, telling the model to consolidate.
 */
export function applyMemoryOp(state: MemoryState, op: MemoryOp, now = Date.now()): MemoryOpResult {
  const entries = entriesOf(state, op.target);
  const limit = limitOf(state, op.target);
  if (op.action === 'add' || op.action === 'replace') {
    const content = normalizeEntry(op.content ?? '');
    if (!content) return { ok: false, error: 'The entry text is empty. Give one short line to remember.', usage: storeUsage(entries), limit, entries: [...entries] };
    if (looksLikeSecret(content)) {
      return {
        ok: false,
        error: 'That looks like a secret or key, so it was not saved. Memory never holds passwords, keys or tokens.',
        usage: storeUsage(entries),
        limit,
        entries: [...entries]
      };
    }
    if (op.action === 'add') {
      if (entries.some((e) => e.toLowerCase() === content.toLowerCase())) return { ok: true, state, duplicate: true };
      const next = [...entries, content];
      if (storeUsage(next) > limit) return overBudget(state, op.target, next);
      return { ok: true, state: withEntries(state, op.target, next, now) };
    }
    const match = matchMemoryEntry(entries, op.oldText ?? '');
    if (!match.ok) return { ok: false, error: match.error, usage: storeUsage(entries), limit, entries: [...entries] };
    if (entries[match.index]!.toLowerCase() === content.toLowerCase()) return { ok: true, state, duplicate: true };
    if (entries.some((e, i) => i !== match.index && e.toLowerCase() === content.toLowerCase())) {
      return {
        ok: false,
        error: 'Another entry already contains that text. Remove the duplicate entry instead.',
        usage: storeUsage(entries),
        limit,
        entries: [...entries]
      };
    }
    const next = entries.map((e, i) => (i === match.index ? content : e));
    if (storeUsage(next) > limit) return overBudget(state, op.target, next);
    return { ok: true, state: withEntries(state, op.target, next, now) };
  }
  const match = matchMemoryEntry(entries, op.oldText ?? '');
  if (!match.ok) return { ok: false, error: match.error, usage: storeUsage(entries), limit, entries: [...entries] };
  const removed = entries[match.index]!;
  return { ok: true, state: withEntries(state, op.target, entries.filter((_, i) => i !== match.index), now), removed };
}

/** Put a store back to `before`, but only while it is still exactly what `after` was (Undo's guard). */
export function restoreMemoryState(before: MemoryState, after: MemoryState, now = Date.now()): boolean {
  const current = loadMemoryState();
  if (!sameEntries(current, after)) return false;
  // Undo restores entries only; size limits changed after the action stay.
  return saveMemoryState({ ...before, memoryLimit: current.memoryLimit, userLimit: current.userLimit, updatedAt: now });
}

/** Both stores emptied, budgets kept. */
export function clearedMemoryState(state: MemoryState, now = Date.now()): MemoryState {
  return { ...state, memory: [], user: [], updatedAt: now };
}

// --- frozen snapshot and guidance -------------------------------------------------

/** The prompt block for one store, Hermes-style: header with usage, entries split by §. */
function storeBlock(state: MemoryState, target: MemoryTarget): string {
  const entries = entriesOf(state, target);
  if (!entries.length) return '';
  const usage = storeUsage(entries);
  const limit = limitOf(state, target);
  const pct = limit > 0 ? Math.round((usage / limit) * 100) : 100;
  const head = target === 'user' ? `ABOUT YOU (what the learner told you) [${pct}% — ${formatInt(usage)}/${formatInt(limit)} chars]` : `MEMORY (your personal notes) [${pct}% — ${formatInt(usage)}/${formatInt(limit)} chars]`;
  return `${head}\n${entries.join('\n§\n')}`;
}

/** Both stores as the frozen prompt snapshot; empty when both stores are empty. */
export function buildSnapshot(state: MemoryState): string {
  return [storeBlock(state, 'memory'), storeBlock(state, 'user')].filter(Boolean).join('\n\n');
}

export const MEMORY_GUIDANCE = [
  'Memory: two small notebooks persist between chats on this device. MEMORY above holds what helps this learner study (topics, what explanations and formats worked, progress). ABOUT YOU holds what the learner told you (the name to use, level, goals, exam dates, preferences). That snapshot was frozen when this chat started; saves you make now appear from the next chat.'
].join('\n');

export const MEMORY_WRITE_GUIDANCE = [
  'Save with the memory tool when the learner states a durable fact or preference, sets a goal or exam date, corrects how they like to learn, or something clearly worked. Keep each entry one short line. Target "user" for what the learner states about themselves; target "memory" for study notes and what worked.',
  'Do not save one-off task details, anything already in their notes, sets or quizzes, or secrets, passwords or keys. Never save health conditions, diagnoses or other sensitive inferences about the learner; save health-related text only when the learner explicitly asks you to remember that exact thing.',
  'When a store nears its limit, consolidate first: remove stale entries or replace several with one shorter entry, then add. Never say you remembered something until the memory tool result confirms it.'
].join('\n');

export const MEMORY_READONLY_GUIDANCE =
  'Memory is read-only in this chat: the learner edits it in Settings, so use the snapshot above but do not try to save changes.';

/** Guidance plus the frozen snapshot text, in prompt order. */
export function buildMemoryPromptFromSnapshot(snapshot: string, writable: boolean): string {
  const guidance = writable ? `${MEMORY_GUIDANCE}\n${MEMORY_WRITE_GUIDANCE}` : `${MEMORY_GUIDANCE}\n${MEMORY_READONLY_GUIDANCE}`;
  return snapshot ? `${guidance}\n\n${snapshot}` : guidance;
}

/** Guidance plus a fresh snapshot of `state` (the capture a new chat makes). */
export function buildMemoryPrompt(state: MemoryState, writable: boolean): string {
  return buildMemoryPromptFromSnapshot(buildSnapshot(state), writable);
}

/** Characters of memory text a request built from this snapshot carries. */
export function memoryPromptSize(state: MemoryState, writable: boolean): number {
  return buildMemoryPrompt(state, writable).length;
}

// --- past-chat search --------------------------------------------------------------

export const PAST_CHAT_LIMIT = 8;
export const PAST_CHAT_SNIPPET_CHARS = 220;
const PAST_CHAT_SCAN_MSGS = 5_000;

export type PastChatHit = {
  conversationId: string;
  title: string;
  /** Message date, YYYY-MM-DD. */
  date: string;
  role: 'user' | 'assistant';
  snippet: string;
  score: number;
};

// Letters and digits in any script, so "fotosíntesis" or "光合作用" stay whole words.
const tokenize = (query: string): string[] =>
  [...new Set(query.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => [...w].length > 1))].slice(0, 12);

function snippetAround(text: string, words: readonly string[]): string {
  const lower = text.toLowerCase();
  const at = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0));
  const start = Math.max(0, (Number.isFinite(at) ? at : 0) - PAST_CHAT_SNIPPET_CHARS / 2);
  const core = text.slice(start, start + PAST_CHAT_SNIPPET_CHARS).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${core}${start + PAST_CHAT_SNIPPET_CHARS < text.length ? '…' : ''}`;
}

/**
 * Local search over saved Ask AI chats: messages containing every query
 * word, best matches first (word occurrences, then a title bonus, then
 * newest). A plain tokenized scan with hard caps, so thousands of saved
 * messages stay fast and results stay small enough to send back.
 */
export function searchPastChats(conversations: readonly Conversation[], query: string, limit = PAST_CHAT_LIMIT): PastChatHit[] {
  const words = tokenize(query);
  if (!words.length) return [];
  const hits: PastChatHit[] = [];
  let scanned = 0;
  for (const conversation of conversations) {
    const titleLower = conversation.title.toLowerCase();
    const titleBonus = words.filter((w) => titleLower.includes(w)).length * 3;
    for (const message of conversation.messages) {
      if (++scanned > PAST_CHAT_SCAN_MSGS) break;
      const text = message.content.toLowerCase();
      if (!words.every((w) => text.includes(w))) continue;
      let score = titleBonus;
      for (const w of words) {
        let count = 0;
        let at = text.indexOf(w);
        while (at >= 0 && count < 5) {
          count += 1;
          at = text.indexOf(w, at + w.length);
        }
        score += count;
      }
      hits.push({
        conversationId: conversation.id,
        title: conversation.title,
        date: new Date(message.at).toISOString().slice(0, 10),
        role: message.role,
        snippet: snippetAround(message.content, words),
        score
      });
    }
    if (scanned > PAST_CHAT_SCAN_MSGS) break;
  }
  return hits
    .sort((a, b) => b.score - a.score || a.date.localeCompare(b.date) * -1)
    .slice(0, Math.max(1, limit));
}

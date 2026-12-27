/**
 * Ask AI conversations: several saved threads instead of one blob. Version 1
 * lived in `blanklearn:chat:v1`; the first load moves those messages into one
 * conversation without changing them, then removes the v1 key only after the
 * v2 write succeeds. Pure apart from load/save; no network here.
 */

import { clipLength, parseAudioRefs, parseChat, parseDisplay, parseImageRefs, parseReplyExtras, MAX_MESSAGES, type ChatMessage } from './chat';
import { parseActions } from './actions';
import { dropOldestVersions, parseVersions } from './versions';
import { parseSummary, type ChatSummary } from './compaction';
import { clientStorage } from '../clientStorage';
import type { AiChoice } from './connections';
import type { Creation } from './create';
import { ID_PATTERN } from '../collection';
import { CONVERSATIONS_KEY, LEGACY_CHAT_KEY } from './chatKeys';

export { CONVERSATIONS_KEY, LEGACY_CHAT_KEY };

/** Enough threads for a term, without letting storage grow without bound. */
export const MAX_CONVERSATIONS = 60;
/** About 1.5 M UTF-16 characters, small beside IndexedDB capacity. */
export const MAX_CONVERSATIONS_CHARS = 1_500_000;
export const MAX_TITLE_CHARS = 80;

export type Conversation = {
  id: string;
  title: string;
  /** The set this conversation was started from, when there was one. */
  setId?: string;
  createdAt: number;
  updatedAt: number;
  /** A picked model, null to follow Settings, or absent in legacy conversations. */
  model?: AiChoice | null;
  messages: ChatMessage[];
  /** What the AI gets in place of the oldest messages once the chat is long. */
  summary?: ChatSummary;
  /** Explainer style turned off for this conversation ("stop explainer"); absent follows the setting. */
  explainerOff?: boolean;
  /** "Don't use memory in this chat": no snapshot is injected and the memory tools stay off. */
  memoryOff?: boolean;
  /** The memory snapshot frozen at this chat's first send (absent until then; may be empty). */
  memorySnapshot?: string;
};

export type SaveResult = { ok: true; bytes: number } | { ok: false; bytes: number; error: string };

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storage(): Store | null {
  return clientStorage;
}

const isId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/i.test(v);
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
const isChoice = (v: unknown): v is AiChoice =>
  Boolean(v) &&
  typeof v === 'object' &&
  typeof (v as AiChoice).connectionId === 'string' &&
  /^[a-z0-9-]{1,40}$/.test((v as AiChoice).connectionId) &&
  typeof (v as AiChoice).model === 'string' &&
  Boolean((v as AiChoice).model.trim()) &&
  (v as AiChoice).model.length <= 200;

/** A title for a conversation: the first thing the learner asked, shortened. */
export function conversationTitle(messages: readonly ChatMessage[], fallback = 'New conversation'): string {
  const first = messages.find((m) => m.role === 'user' && m.content.trim());
  // A message sent with a suggested prompt or attached passage is titled by what the chat shows, not the pasted text.
  const shown = first?.display ? first.display.text.trim() || first.display.chips[0] || '' : first?.content;
  const text = shown?.replace(/\s+/g, ' ').trim() ?? '';
  return (text || fallback).slice(0, MAX_TITLE_CHARS);
}

/** A stable id for a new conversation. The timestamp keeps saved order readable. */
export function newConversationId(now = Date.now(), random = Math.random): string {
  const suffix = Math.floor(random() * 36 ** 6).toString(36).padStart(6, '0');
  return `c${now.toString(36)}${suffix}`;
}

export function newConversation(input: { setId?: string | null; model?: AiChoice | null; now?: number; id?: string } = {}): Conversation {
  const now = input.now ?? Date.now();
  return {
    id: input.id ?? newConversationId(now),
    title: 'New conversation',
    createdAt: now,
    updatedAt: now,
    messages: [],
    ...(input.setId ? { setId: input.setId } : {}),
    model: input.model ?? null
  };
}

/** A saved message list, message by message. `depth` counts earlier versions inside earlier versions. */
function parseMessages(value: unknown, depth = 0): ChatMessage[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (m): m is ChatMessage =>
        Boolean(m) &&
        typeof m === 'object' &&
        ((m as ChatMessage).role === 'user' || (m as ChatMessage).role === 'assistant') &&
        typeof (m as ChatMessage).content === 'string' &&
        isTime((m as ChatMessage).at)
    )
    .map(({ thinking, model, cut, choices, workMs, quizPlay, actions, images, audio, display, versions, ...m }) => {
      const shown = m.role === 'user' ? parseDisplay(display) : undefined;
      const earlier = m.role === 'user' ? parseVersions(versions, depth, parseMessages) : undefined;
      return {
        ...m,
        content: m.content.slice(0, 40_000),
        ...(m.role === 'assistant' ? { actions: parseActions(actions) } : {}),
        ...(m.role === 'user' ? { images: parseImageRefs(images), audio: parseAudioRefs(audio) } : {}),
        ...(shown ? { display: shown } : {}),
        ...(earlier ? { versions: earlier } : {}),
        ...parseReplyExtras({ thinking, model, cut, choices, workMs, quizPlay })
      };
    })
    .slice(-MAX_MESSAGES);
}

function parseConversation(value: unknown): Conversation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (!isId(v.id) || typeof v.title !== 'string' || !isTime(v.createdAt) || !isTime(v.updatedAt)) return null;
  const messages = parseMessages(v.messages);
  const summary = parseSummary(v.summary);
  return {
    id: v.id,
    title: v.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS) || conversationTitle(messages),
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
    ...(typeof v.setId === 'string' && ID_PATTERN.test(v.setId) ? { setId: v.setId } : {}),
    ...(v.model === null || isChoice(v.model) ? { model: v.model } : {}),
    ...(summary ? { summary } : {}),
    ...(v.explainerOff === true || v.explainerOff === false ? { explainerOff: v.explainerOff } : {}),
    ...(v.memoryOff === true ? { memoryOff: true } : {}),
    ...(typeof v.memorySnapshot === 'string' ? { memorySnapshot: v.memorySnapshot.slice(0, 12_000) } : {}),
    messages
  };
}

/** One conversation from the v1 message list, keeping every message and action. */
function fromLegacy(messages: ChatMessage[], now = Date.now()): Conversation {
  const first = messages[0]?.at ?? now;
  const last = messages[messages.length - 1]?.at ?? first;
  return {
    id: 'legacy',
    title: conversationTitle(messages, 'Earlier conversation'),
    createdAt: first,
    updatedAt: last,
    messages
  };
}

/**
 * Read a v2 list. When there is no v2 key at all, a v1 message list (when
 * present) becomes one conversation. An explicit empty v2 list stays empty.
 */
export function parseConversations(raw: string | null, legacyRaw: string | null = null): Conversation[] {
  let value: unknown = null;
  if (raw !== null) {
    try {
      value = JSON.parse(raw);
    } catch {
      value = null;
    }
    if (Array.isArray(value)) {
      return value
        .map(parseConversation)
        .filter((c): c is Conversation => Boolean(c))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_CONVERSATIONS);
    }
    return [];
  }
  const legacy = parseChat(legacyRaw);
  return legacy.length ? [fromLegacy(legacy)] : [];
}

export function loadConversations(store: Store | null = storage()): Conversation[] {
  try {
    const raw = store?.getItem(CONVERSATIONS_KEY) ?? null;
    const conversations = parseConversations(raw, raw === null ? (store?.getItem(LEGACY_CHAT_KEY) ?? null) : null);
    if (raw === null && conversations.length) {
      // Move the v1 thread to v2 only when the write succeeds; a blocked or
      // full store keeps v1 so the learner loses nothing.
      const saved = saveConversations(conversations, store);
      if (saved.ok) store?.removeItem(LEGACY_CHAT_KEY);
    }
    return conversations;
  } catch {
    return [];
  }
}

export function conversationsText(conversations: readonly Conversation[]): string {
  return JSON.stringify(conversations);
}

/** Save every conversation. A full store first lets go of replaced versions, oldest first; past that it is reported, never silently dropped. */
export function saveConversations(conversations: readonly Conversation[], store: Store | null = storage()): SaveResult {
  let text = conversationsText(conversations);
  if (text.length > MAX_CONVERSATIONS_CHARS) {
    const lists = dropOldestVersions(conversations.map((c) => c.messages), text.length - MAX_CONVERSATIONS_CHARS);
    const smaller = conversationsText(conversations.map((c, i) => ({ ...c, messages: lists[i]! })));
    if (smaller.length <= MAX_CONVERSATIONS_CHARS) text = smaller;
  }
  const bytes = text.length * 2;
  if (text.length > MAX_CONVERSATIONS_CHARS) {
    return {
      ok: false,
      bytes,
      error: `This would use about ${formatStorage(bytes)}, more than the ${formatStorage(MAX_CONVERSATIONS_CHARS * 2)} conversation limit. Export or delete an old conversation.`
    };
  }
  try {
    if (!store) throw new Error('no storage');
    store.setItem(CONVERSATIONS_KEY, text);
    return { ok: true, bytes };
  } catch {
    return {
      ok: false,
      bytes,
      error: `The browser could not save about ${formatStorage(bytes)} of conversations. Export or delete an old conversation.`
    };
  }
}

/** Conversations whose title or any message matches every word of the query, newest first. */
export function searchConversations(conversations: readonly Conversation[], query: string): Conversation[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...conversations].sort((a, b) => b.updatedAt - a.updatedAt);
  return conversations
    .filter((c) => {
      const hay = `${c.title}\n${c.messages.map((m) => m.content).join('\n')}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Markdown for one conversation: order, roles and cards fences kept as written. */
export function conversationToMarkdown(conversation: Conversation, now = new Date()): string {
  const lines = [
    `# ${conversation.title}`,
    '',
    `Exported ${now.toISOString().slice(0, 10)}`,
    ...(conversation.setId ? [`Set: ${conversation.setId}`] : []),
    ''
  ];
  for (const message of conversation.messages) {
    lines.push(message.role === 'user' ? '## You' : '## AI', '', message.content.trim(), '');
    // Chat picture bytes are not in exports or backups (see docs/SECURITY_MODEL.md); the name travels.
    for (const image of message.images ?? []) lines.push(`[Image attached: ${image.name}]`, '');
    for (const clip of message.audio ?? []) lines.push(`[Audio attached: ${clip.name}, ${clipLength(clip.seconds)}]`, '');
  }
  return `${lines.join('\n').trim()}\n`;
}

/**
 * One saved Make reply as a chat message. Markdown replies carry over
 * as written (their ```cards / ```quiz blocks keep the usual Save and Open
 * cards); a structured JSON reply is laid out the same way, so its cards,
 * quiz and slides stay saveable instead of showing raw JSON.
 */
function creationContent(content: string): string {
  let value: unknown;
  try {
    value = JSON.parse(content);
  } catch {
    return content;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return content;
  const r = value as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof r.transcript === 'string' && r.transcript.trim()) parts.push(r.transcript.trim());
  if (typeof r.notes === 'string' && r.notes.trim()) parts.push(r.notes.trim());
  if (Array.isArray(r.cards) && r.cards.length) {
    // One card per line, split at the first " | " when saved: line breaks fold
    // to spaces, and a pipe inside a term becomes "∣" (U+2223), which reads the
    // same but is not a separator, so `|x|` and "A | B" terms survive whole.
    const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();
    const lines = r.cards
      .map((card) => {
        if (typeof card === 'string') return oneLine(card);
        if (!card || typeof card !== 'object') return '';
        const c = card as Record<string, unknown>;
        const term = typeof c.term === 'string' ? c.term : typeof c.front === 'string' ? c.front : '';
        const def = typeof c.definition === 'string' ? c.definition : typeof c.back === 'string' ? c.back : '';
        const cleanTerm = oneLine(term).replace(/\|/g, '\u2223');
        return cleanTerm ? `${cleanTerm} | ${oneLine(def)}` : '';
      })
      .filter(Boolean);
    if (lines.length) parts.push(['```cards', ...lines, '```'].join('\n'));
  }
  if (r.quiz && typeof r.quiz === 'object') parts.push(['```quiz', JSON.stringify(r.quiz), '```'].join('\n'));
  if (r.slides && typeof r.slides === 'object') parts.push(['```slides', JSON.stringify(r.slides), '```'].join('\n'));
  if (typeof r.tricks === 'string' && r.tricks.trim()) parts.push(r.tricks.trim());
  return parts.length ? parts.join('\n\n') : content;
}

/** The chat id a migrated creation gets; deterministic, so a second run adds nothing. */
export function migratedCreationId(creation: Creation): string {
  return `made-${creation.id}`.slice(0, 64);
}

/** One saved Make creation as an Ask AI conversation, turns and all. */
export function conversationFromCreation(creation: Creation): Conversation {
  const base = creation.createdAt > 0 ? creation.createdAt : Date.now();
  const turns = creation.state.turns ?? [];
  const messages: ChatMessage[] = turns.length
    ? turns.map((turn, i) => ({
        role: turn.role,
        content: turn.role === 'assistant' ? creationContent(turn.content) : turn.content,
        at: base + i * 1000
      }))
    : [{ role: 'user', content: creation.state.topic.trim() || creation.title, at: base }];
  return {
    id: migratedCreationId(creation),
    title: `Made with AI: ${creation.title}`.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS),
    ...(creation.state.setId ? { setId: creation.state.setId } : {}),
    createdAt: base,
    updatedAt: Math.max(creation.updatedAt > 0 ? creation.updatedAt : base, messages[messages.length - 1]?.at ?? base),
    messages
  };
}

/**
 * Saved Make creations folded into the chat list, newest first. Creations
 * whose chat already exists are skipped, so running this on every Ask AI
 * open is safe; the caller clears the creation keys once the merged list
 * has saved. Returns the same list when nothing was added.
 */
export function migrateCreations(existing: readonly Conversation[], creations: readonly Creation[]): Conversation[] {
  if (!creations.length) return [...existing];
  const known = new Set(existing.map((c) => c.id));
  const added = creations.filter((c) => !known.has(migratedCreationId(c))).map(conversationFromCreation);
  if (!added.length) return [...existing];
  return [...added, ...existing].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_CONVERSATIONS);
}

export function formatStorage(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

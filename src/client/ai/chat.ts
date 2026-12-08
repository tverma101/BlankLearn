/**
 * The Ask AI assistant: prompts, the saved conversation, links into the app
 * and reading cards out of a reply. Pure apart from load/save; no network here.
 */

import { parseRoute, routeHash } from '../route';
import type { CardPair } from '../cardIO';
import type { ChatTurn } from './providers';
import type { AiChoice } from './connections';

export const CHAT_KEY = 'blanklearn:chat:v1';
export const MAX_MESSAGES = 100;
const MAX_MESSAGE_CHARS = 40_000;

export type ChatMessage = ChatTurn & { at: number };

export const SYSTEM_PROMPT = [
  'You are the study assistant inside BlankLearn, an open-source app for memorizing notes with cloze blanks, flashcards, learn rounds, practice tests, a matching game and spaced review.',
  'Help the learner understand and remember their own material. Be accurate, concise and concrete; say so when you are unsure.',
  'Write Markdown. Write math as $inline$ or $$display$$ LaTeX.',
  'Whenever you give flashcards, put them in one fenced code block whose language is `cards`, one card per line as `term | definition`, with no header row and no numbering. The app turns that block into a study set.'
].join('\n');

export type AttachedNotes = { title: string; sourceMarkdown: string };

export type SetRef = { id: string; title: string };

/** Sets named to the AI, so it can link to them. Titles only, never notes. */
const MAX_LINKED_SETS = 40;

/**
 * How the AI can send the learner somewhere: a Markdown link to an address
 * inside the app. The chat shows those links as buttons and follows only
 * addresses the app itself would make (see internalRoute).
 */
export function appGuide(sets: readonly SetRef[]): string {
  const lines = [
    'You can send the learner to a screen with a Markdown link to one of these addresses, e.g. [Practise with flashcards](#/set/1a2b3c4d/flashcards). Use only these addresses:',
    '- #/set/<id> (the notes as fill-in blanks), #/set/<id>/flashcards, #/set/<id>/learn, #/set/<id>/test, #/set/<id>/match',
    '- #/review (cards due from every set), #/dashboard (streak and progress), #/library (all sets), #/create (make cards or notes with AI), #/ (paste new notes)'
  ];
  if (sets.length) {
    lines.push("The learner's sets (title, then id):");
    for (const set of sets.slice(0, MAX_LINKED_SETS)) lines.push(`- ${set.title.replace(/\s+/g, ' ').slice(0, 80)}: ${set.id}`);
  }
  return lines.join('\n');
}

/** The system prompt, with the app guide and the learner's notes when they chose to attach them. */
export function systemPrompt(notes: AttachedNotes | null, sets: readonly SetRef[] = []): string {
  const base = sets.length ? `${SYSTEM_PROMPT}\n\n${appGuide(sets)}` : SYSTEM_PROMPT;
  if (!notes) return base;
  return `${base}\n\nThe learner attached their notes, titled "${notes.title}". Base your answers on them:\n<notes>\n${notes.sourceMarkdown}\n</notes>`;
}

/** The app address a link names, or null when it isn't one the app would make itself. */
export function internalRoute(href: string | undefined): string | null {
  if (!href || !href.startsWith('#/')) return null;
  const hash = routeHash(parseRoute(href));
  return hash === href || `${hash}/` === href ? hash : null;
}

/** About four characters a token: enough to warn before sending long notes. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
}

const strip = (s: string) =>
  s
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .trim();

function splitLine(line: string): CardPair | null {
  const text = strip(line);
  if (!text) return null;
  for (const sep of [' | ', '\t', ' :: ', '|']) {
    const at = text.indexOf(sep);
    if (at > 0) {
      const term = text.slice(0, at).replace(/\*\*/g, '').trim();
      const definition = text.slice(at + sep.length).trim();
      if (term && definition && term.length <= 1_000 && definition.length <= 1_000) return { term, definition };
    }
  }
  return null;
}

/**
 * Cards in a reply: a ```cards block first; failing that, a two-column
 * Markdown table. Duplicates by term are dropped; at most 200.
 */
export function cardsFromReply(text: string): CardPair[] {
  const lines: string[] = [];
  const fence = /```cards[^\n]*\n([\s\S]*?)(?:```|$)/g;
  for (let m = fence.exec(text); m; m = fence.exec(text)) lines.push(...(m[1] ?? '').split('\n'));
  if (!lines.length) {
    const table = text.split('\n').filter((l) => /^\s*\|.*\|\s*$/.test(l));
    // Skip the header and the |---| rule.
    if (table.length >= 3 && /^\s*\|[\s:|-]+\|\s*$/.test(table[1] ?? '')) {
      lines.push(...table.slice(2).map((row) => row.split('|').slice(1, 3).join(' | ')));
    }
  }
  const seen = new Set<string>();
  const out: CardPair[] = [];
  for (const line of lines) {
    const card = splitLine(line);
    const key = card?.term.toLowerCase();
    if (!card || !key || seen.has(key)) continue;
    seen.add(key);
    out.push(card);
  }
  return out.slice(0, 200);
}

/** Cards in a reply that is still arriving: only lines that have ended, so a half-written row never shows. */
export function cardsSoFar(text: string): CardPair[] {
  const end = text.lastIndexOf('\n');
  return end < 0 ? [] : cardsFromReply(text.slice(0, end + 1));
}

const isMessage = (v: unknown): v is ChatMessage =>
  Boolean(v) &&
  typeof v === 'object' &&
  ((v as ChatMessage).role === 'user' || (v as ChatMessage).role === 'assistant') &&
  typeof (v as ChatMessage).content === 'string' &&
  typeof (v as ChatMessage).at === 'number';

export function parseChat(raw: string | null): ChatMessage[] {
  try {
    const value: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(value)
      ? value
          .filter(isMessage)
          .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS), at: m.at }))
          .slice(-MAX_MESSAGES)
      : [];
  } catch {
    return [];
  }
}

export function loadChat(): ChatMessage[] {
  try {
    return parseChat(globalThis.localStorage?.getItem(CHAT_KEY) ?? null);
  } catch {
    return [];
  }
}

/** The model this conversation uses, if the learner picked one; Settings keeps the default. */
export const CHAT_MODEL_KEY = 'blanklearn:chat-model:v1';

export function parseChatChoice(raw: string | null): AiChoice | null {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (!v || typeof v !== 'object') return null;
    const { connectionId, model } = v as Record<string, unknown>;
    if (typeof connectionId !== 'string' || !/^[a-z0-9-]{1,40}$/.test(connectionId)) return null;
    if (typeof model !== 'string' || !model.trim() || model.length > 200) return null;
    return { connectionId, model: model.trim() };
  } catch {
    return null;
  }
}

export function loadChatChoice(): AiChoice | null {
  try {
    return parseChatChoice(globalThis.localStorage?.getItem(CHAT_MODEL_KEY) ?? null);
  } catch {
    return null;
  }
}

export function saveChatChoice(choice: AiChoice | null): void {
  try {
    if (choice) globalThis.localStorage?.setItem(CHAT_MODEL_KEY, JSON.stringify(choice));
    else globalThis.localStorage?.removeItem(CHAT_MODEL_KEY);
  } catch {
    // Blocked storage: the choice lasts for this visit.
  }
}

export function saveChat(messages: readonly ChatMessage[]): void {
  try {
    if (messages.length) globalThis.localStorage?.setItem(CHAT_KEY, JSON.stringify(messages.slice(-MAX_MESSAGES)));
    else globalThis.localStorage?.removeItem(CHAT_KEY);
  } catch {
    // Storage full or blocked: the chat lasts for this visit.
  }
}

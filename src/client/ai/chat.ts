/**
 * The AI study chat: prompts, the saved conversation, and reading cards out
 * of a reply. Pure apart from load/save; no network here.
 */

import type { CardPair } from '../cardIO';
import type { ChatTurn } from './providers';

export const CHAT_KEY = 'blanklearn:chat:v1';
export const MAX_MESSAGES = 100;
const MAX_MESSAGE_CHARS = 40_000;

export type ChatMessage = ChatTurn & { at: number };

export const SYSTEM_PROMPT = [
  'You are the study assistant inside BlankLearn, an open-source app for memorizing notes with cloze blanks, flashcards, tests and spaced review.',
  'Help the learner understand and remember their own material. Be accurate, concise and concrete; say so when you are unsure.',
  'Write Markdown. Write math as $inline$ or $$display$$ LaTeX.',
  'Whenever you give flashcards, put them in one fenced code block whose language is `cards`, one card per line as `term | definition`, with no header row and no numbering. The app turns that block into a study set.'
].join('\n');

export type AttachedNotes = { title: string; sourceMarkdown: string };

/** The system prompt, with the learner's notes when they chose to attach them. */
export function systemPrompt(notes: AttachedNotes | null): string {
  if (!notes) return SYSTEM_PROMPT;
  return `${SYSTEM_PROMPT}\n\nThe learner attached their notes, titled "${notes.title}". Base your answers on them:\n<notes>\n${notes.sourceMarkdown}\n</notes>`;
}

export type ToolId = 'flashcards' | 'explain' | 'mnemonics' | 'quiz';

export const TOOLS: ReadonlyArray<{ id: ToolId; label: string; needsNotes: boolean }> = [
  { id: 'flashcards', label: 'Make flashcards', needsNotes: true },
  { id: 'explain', label: 'Explain simply', needsNotes: true },
  { id: 'mnemonics', label: 'Memory tricks', needsNotes: true },
  { id: 'quiz', label: 'Quiz me', needsNotes: true }
];

/** The message a one-click tool sends. `missed` are cards the learner keeps getting wrong. */
export function toolPrompt(tool: ToolId, missed: readonly CardPair[] = []): string {
  switch (tool) {
    case 'flashcards':
      return 'Make flashcards from my notes. Cover every key term, fact and formula once. Keep each definition under 25 words.';
    case 'explain':
      return 'Explain the main ideas of my notes simply, as a short study guide with headings. End with the three things people most often get wrong.';
    case 'mnemonics':
      return missed.length
        ? `I keep missing these cards. Give each one a short mnemonic, vivid image or story that makes it stick:\n${missed
            .map((c) => `- ${c.term}: ${c.definition}`)
            .join('\n')}`
        : 'Pick the five ideas in my notes that are hardest to remember and give each a short mnemonic, vivid image or story that makes it stick.';
    case 'quiz':
      return 'Quiz me on my notes. Ask one question at a time and wait for my answer. Tell me if I was right and why, then ask the next one. Mix recall with applying the ideas.';
  }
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

export function saveChat(messages: readonly ChatMessage[]): void {
  try {
    if (messages.length) globalThis.localStorage?.setItem(CHAT_KEY, JSON.stringify(messages.slice(-MAX_MESSAGES)));
    else globalThis.localStorage?.removeItem(CHAT_KEY);
  } catch {
    // Storage full or blocked: the chat lasts for this visit.
  }
}

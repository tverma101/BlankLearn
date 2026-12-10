/**
 * Create with AI: what the learner can make, the prompt for each, and the
 * last creation (kept so leaving the screen doesn't lose it). Pure apart
 * from load/save; no network here.
 */

import type { CardPair } from '../cardIO';
import type { ChatTurn } from './providers';
import type { SaveResult } from './conversations';
import { STUDY_MODE_LABELS, STUDY_MODES, type StudyMode } from './prepare';
import type { AiReference } from './references';

export const CREATE_KEY = 'blanklearn:create:v1';
export const CREATIONS_KEY = 'blanklearn:create:v2';
export const MAX_CREATIONS = 40;
/** About 900 K UTF-16 characters: creations are small task artifacts. */
export const MAX_CREATIONS_CHARS = 900_000;

export type CreateKind = 'complete' | 'flashcards' | 'questions' | 'notes' | 'tricks';

export const KINDS: ReadonlyArray<{ id: CreateKind; label: string; hint: string; makesCards: boolean }> = [
  { id: 'complete', label: 'Complete study set', hint: 'Notes and cards checked for every mode', makesCards: false },
  { id: 'flashcards', label: 'Flashcards', hint: 'Term and definition cards', makesCards: true },
  { id: 'questions', label: 'Practice questions', hint: 'Question and answer cards', makesCards: true },
  { id: 'notes', label: 'Study notes', hint: 'Notes that become a fill-in-the-blank set', makesCards: false },
  { id: 'tricks', label: 'Memory tricks', hint: 'Mnemonics and images for hard ideas', makesCards: false }
];

export const COUNTS = [10, 20, 40] as const;

export function kindInfo(kind: CreateKind) {
  return KINDS.find((k) => k.id === kind) ?? (KINDS[0] as (typeof KINDS)[number]);
}

export type CreateInput = {
  kind: CreateKind;
  count: number;
  /** What to cover: a topic, a focus within the notes, or pasted text. */
  topic: string;
  /** The attached set's title, when notes are attached (the notes go in the system prompt). */
  notesTitle: string | null;
  /** Cards the learner keeps missing in the attached set. */
  missed?: readonly CardPair[];
  /** Modes a complete study set should be usable in. */
  modes?: readonly StudyMode[];
  /** Explicit materials sent with this creation; ephemeral. */
  references?: readonly AiReference[];
};

function source({ topic, notesTitle, references }: CreateInput): string {
  const focus = topic.trim();
  if (references?.length) {
    const from = notesTitle ? `from my notes "${notesTitle}" and the attached references` : 'from the attached references';
    return focus ? `${from}, focusing on: ${focus}` : from;
  }
  if (notesTitle) return focus ? `from my notes "${notesTitle}", focusing on: ${focus}` : `from my notes "${notesTitle}"`;
  return focus.length > 300 ? `from this text:\n\n${focus}` : `about: ${focus}`;
}

/** The first message of a creation. */
export function createPrompt(input: CreateInput): string {
  const from = source(input);
  switch (input.kind) {
    case 'flashcards':
      return `Make ${input.count} flashcards ${from}. Cover the most important terms, facts and formulas, each once. Keep each definition under 25 words. Reply with only the cards block.`;
    case 'questions':
      return `Write ${input.count} practice questions ${from}, as cards with the question as the term and a short model answer as the definition. Mix recall with applying the ideas. Reply with only the cards block.`;
    case 'notes':
      return `Write study notes ${from}. Use Markdown: a # title, ## sections, short paragraphs and bullet lists. Put each key term in **bold** where it is defined, and keep each fact in one plain sentence. Stay under 900 words. Reply with only the notes.`;
    case 'complete': {
      const modes = (input.modes?.length ? input.modes : (['blanks', 'flashcards', 'learn', 'test', 'match', 'recall', 'review'] as const))
        .map((mode) => STUDY_MODE_LABELS[mode])
        .join(', ');
      return `Write complete study notes ${from} for these modes: ${modes}. Use Markdown: a # title, ## sections, short paragraphs and bullet lists. Put every key term in **bold** where it is defined, keep each fact in one plain sentence, and give every card one distinct definition. Stay under 900 words. Reply with only the notes.`;
    }
    case 'tricks': {
      const missed = input.missed ?? [];
      return missed.length
        ? `I keep missing these cards. Give each one a short mnemonic, vivid image or story that makes it stick:\n${missed
            .map((c) => `- ${c.term}: ${c.definition}`)
            .join('\n')}`
        : `Pick the ideas ${from} that are hardest to remember (at most ${Math.min(input.count, 10)}) and give each a short mnemonic, vivid image or story that makes it stick. Use a ## heading per idea.`;
    }
  }
}

const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Notes from a reply: the text, without one outer ```markdown fence if the
 * model wrapped the whole reply in it. Code blocks inside the notes, and
 * replies that only start and end with separate code blocks, are kept as is.
 */
export function notesFromReply(reply: string): string {
  const text = reply.replace(/\r\n?/g, '\n');
  const lines = text.trim().split('\n');
  const open = FENCE.exec(lines[0] ?? '');
  const close = FENCE.exec(lines[lines.length - 1] ?? '');
  if (lines.length < 2 || !open || !close) return text.trim();
  const [, marks = '', info = ''] = open;
  const lang = info.trim().toLowerCase();
  if (lang !== '' && lang !== 'markdown' && lang !== 'md') return text.trim();
  const closes = (line: string, fence: string) => {
    const m = FENCE.exec(line);
    return Boolean(m && m[1]?.[0] === fence[0] && (m[1]?.length ?? 0) >= fence.length && !m[2]?.trim());
  };
  if (!closes(lines[lines.length - 1] ?? '', marks)) return text.trim();
  const inner = lines.slice(1, -1);
  // A bare outer fence must not close early (CommonMark). A ```markdown wrapper may
  // hold whole code blocks, as models often write, as long as they all close.
  let inside: string | null = null;
  for (const line of inner) {
    if (inside) {
      if (closes(line, inside)) inside = null;
    } else if (lang === '' ? closes(line, marks) : FENCE.test(line)) {
      if (lang === '') return text.trim();
      inside = FENCE.exec(line)?.[1] ?? null;
    }
  }
  return inside ? text.trim() : inner.join('\n').trim();
}

export type CreateState = {
  kind: CreateKind;
  count: number;
  topic: string;
  setId: string | null;
  /** The creation's conversation: the request, the result, then any refinements. */
  turns: ChatTurn[];
  /** Modes a complete study set is requested and checked for; all of them when absent (older saves). */
  modes?: StudyMode[];
};

export const EMPTY_CREATE: CreateState = { kind: 'flashcards', count: 20, topic: '', setId: null, turns: [] };

const MAX_TURNS = 20;
const MAX_CHARS = 60_000;

export function parseCreate(raw: string | null): CreateState {
  try {
    const v: unknown = raw ? JSON.parse(raw) : null;
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ...EMPTY_CREATE };
    const r = v as Record<string, unknown>;
    const kind = KINDS.some((k) => k.id === r.kind) ? (r.kind as CreateKind) : EMPTY_CREATE.kind;
    const count = COUNTS.includes(r.count as (typeof COUNTS)[number]) ? (r.count as number) : EMPTY_CREATE.count;
    const turns = Array.isArray(r.turns)
      ? r.turns
          .filter(
            (t): t is ChatTurn =>
              Boolean(t) && typeof t === 'object' && (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string'
          )
          .map((t) => ({ role: t.role, content: t.content.slice(0, MAX_CHARS) }))
          .slice(-MAX_TURNS)
      : [];
    const modes = Array.isArray(r.modes) ? STUDY_MODES.filter((mode) => (r.modes as unknown[]).includes(mode)) : [];
    return {
      kind,
      count,
      topic: typeof r.topic === 'string' ? r.topic.slice(0, 20_000) : '',
      setId: typeof r.setId === 'string' && /^[0-9a-f]{8}$/.test(r.setId) ? r.setId : null,
      turns,
      ...(modes.length ? { modes } : {})
    };
  } catch {
    return { ...EMPTY_CREATE };
  }
}

export function loadCreate(): CreateState {
  try {
    return parseCreate(globalThis.localStorage?.getItem(CREATE_KEY) ?? null);
  } catch {
    return { ...EMPTY_CREATE };
  }
}

export function saveCreate(state: CreateState): void {
  try {
    globalThis.localStorage?.setItem(CREATE_KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: the creation lasts for this visit.
  }
}

/** One creation in the recent list, with the state needed to reopen it. */
export type Creation = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  state: CreateState;
};

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function storage(): Store | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

const isId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/i.test(v);

export function creationTitle(state: CreateState): string {
  const topic = state.topic.trim().split('\n')[0]?.replace(/\s+/g, ' ').slice(0, 60) ?? '';
  return topic || `${kindInfo(state.kind).label}${state.setId ? ' from a set' : ''}`;
}

export function newCreation(state: CreateState, input: { id?: string; now?: number } = {}): Creation {
  const now = input.now ?? Date.now();
  return {
    id: input.id ?? `k${now.toString(36)}${Math.floor(Math.random() * 36 ** 6).toString(36).padStart(6, '0')}`,
    title: creationTitle(state),
    createdAt: now,
    updatedAt: now,
    state
  };
}

function parseCreation(value: unknown): Creation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (!isId(v.id) || typeof v.title !== 'string' || typeof v.createdAt !== 'number' || typeof v.updatedAt !== 'number') return null;
  const state = parseCreate(JSON.stringify(v.state ?? null));
  return {
    id: v.id,
    title: v.title.replace(/\s+/g, ' ').trim().slice(0, 80) || creationTitle(state),
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
    state
  };
}

/** Read a v2 creation list; with no v2 key, a v1 creation becomes the first entry. */
export function parseCreations(raw: string | null, legacyRaw: string | null = null): Creation[] {
  if (raw !== null) {
    try {
      const value: unknown = JSON.parse(raw);
      if (!Array.isArray(value)) return [];
      return value
        .map(parseCreation)
        .filter((c): c is Creation => Boolean(c))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, MAX_CREATIONS);
    } catch {
      return [];
    }
  }
  if (!legacyRaw) return [];
  const state = parseCreate(legacyRaw);
  if (!state.turns.length && !state.topic.trim() && !state.setId) return [];
  const at = Date.now();
  return [{ id: 'legacy', title: creationTitle(state), createdAt: at, updatedAt: at, state }];
}

export function loadCreations(store: Store | null = storage()): Creation[] {
  try {
    const raw = store?.getItem(CREATIONS_KEY) ?? null;
    const creations = parseCreations(raw, raw === null ? (store?.getItem(CREATE_KEY) ?? null) : null);
    if (raw === null && creations.length) {
      const saved = saveCreations(creations, store);
      if (saved.ok) store?.removeItem(CREATE_KEY);
    }
    return creations;
  } catch {
    return [];
  }
}

export function saveCreations(creations: readonly Creation[], store: Store | null = storage()): SaveResult {
  const text = JSON.stringify(creations);
  const bytes = text.length * 2;
  if (text.length > MAX_CREATIONS_CHARS) {
    return {
      ok: false,
      bytes,
      error: `This would use about ${formatBytes(bytes)}, more than the ${formatBytes(MAX_CREATIONS_CHARS * 2)} creation limit. Delete an old creation.`
    };
  }
  try {
    if (!store) throw new Error('no storage');
    store.setItem(CREATIONS_KEY, text);
    return { ok: true, bytes };
  } catch {
    return { ok: false, bytes, error: `The browser could not save about ${formatBytes(bytes)} of creations. Delete an old creation.` };
  }
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

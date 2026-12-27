/**
 * Earlier versions of a question in Ask AI. Asking again, or editing a
 * question, starts the chat afresh from there; what it replaces (the old
 * question and everything after it) is kept on the new question, so the
 * learner can flip back. Only the version on screen is ever sent to a model.
 */
import type { ChatMessage } from './chat';

/** The versions of a question that are not on screen, oldest first, and where the one on screen falls among them. */
export type MessageVersions = { index: number; others: ChatMessage[][] };

/** The versions one question keeps, the one on screen included. */
export const MAX_VERSIONS = 10;
/** Characters of earlier versions one question keeps; the oldest go first, the one being replaced always stays. */
export const MAX_VERSION_CHARS = 200_000;
/** Versions can sit inside versions (a later question edited, then an earlier one). */
const MAX_DEPTH = 12;

export const versionCount = (question: ChatMessage | undefined): number => (question?.versions?.others.length ?? 0) + 1;

/** Every version that starts at `tail`'s question, in order, `tail` itself included. */
function allVersions(tail: readonly ChatMessage[]): ChatMessage[][] {
  const [first, ...rest] = tail;
  if (!first) return [];
  const { versions, ...question } = first;
  const others = versions?.others ?? [];
  const at = versions?.index ?? 0;
  return [...others.slice(0, at), [question, ...rest], ...others.slice(at)];
}

/** `question`, carrying the versions it replaces: `tail` is the chat from the old question on. */
export function replacing(question: ChatMessage, tail: readonly ChatMessage[]): ChatMessage {
  if (tail[0]?.role !== 'user') return question;
  // A question that got no reply is not a version worth flipping back to.
  const all = allVersions(tail);
  const shown = all[tail[0]?.versions?.index ?? 0];
  const others = all.filter((version) => version.some((m) => m.role === 'assistant'));
  while (others.length > 1 && (others.length >= MAX_VERSIONS || JSON.stringify(others).length > MAX_VERSION_CHARS)) others.splice(others[0] === shown ? 1 : 0, 1);
  return others.length ? { ...question, versions: { index: others.length, others } } : question;
}

/** The chat with another version of the question at `at` on screen. */
export function showVersion(messages: readonly ChatMessage[], at: number, to: number): ChatMessage[] {
  const all = allVersions(messages.slice(at));
  const shown = all[to];
  if (!shown?.[0] || all.length < 2) return [...messages];
  const others = all.filter((_, i) => i !== to);
  return [...messages.slice(0, at), { ...shown[0], versions: { index: to, others } }, ...shown.slice(1)];
}

/**
 * The messages without the versions replaced longest ago, across every question
 * in `lists`, until about `chars` characters are gone. A question's latest
 * version was never replaced, so it stays even while an earlier one is on screen.
 */
export function dropOldestVersions(lists: readonly ChatMessage[][], chars: number): ChatMessage[][] {
  const drop = new Set<ChatMessage[]>();
  const lastAt = (version: ChatMessage[]) => version.at(-1)?.at ?? 0;
  const oldest = lists
    .flat()
    .flatMap(({ versions: v }) => (v ? v.others.slice(0, v.index < v.others.length ? -1 : undefined) : []))
    .sort((a, b) => lastAt(a) - lastAt(b));
  for (const version of oldest) {
    if (chars <= 0) break;
    drop.add(version);
    chars -= JSON.stringify(version).length;
  }
  return lists.map((messages) =>
    messages.map((m) => {
      if (!m.versions?.others.some((version) => drop.has(version))) return m;
      const { versions, ...question } = m;
      const others = versions.others.filter((version) => !drop.has(version));
      const index = versions.others.slice(0, versions.index).filter((version) => !drop.has(version)).length;
      return others.length ? { ...question, versions: { index, others } } : question;
    })
  );
}

/** Saved versions, checked; `parse` reads one saved message list the way the chat itself is read. */
export function parseVersions(value: unknown, depth: number, parse: (list: unknown, depth: number) => ChatMessage[]): MessageVersions | undefined {
  if (depth >= MAX_DEPTH || !value || typeof value !== 'object') return undefined;
  const v = value as { index?: unknown; others?: unknown };
  if (!Array.isArray(v.others)) return undefined;
  const others = v.others
    .slice(0, MAX_VERSIONS - 1)
    .map((list) => parse(list, depth + 1))
    .filter((list) => list[0]?.role === 'user');
  if (!others.length) return undefined;
  const index = typeof v.index === 'number' && Number.isInteger(v.index) ? Math.min(Math.max(v.index, 0), others.length) : others.length;
  return { index, others };
}

/** The ids of every picture and clip in a chat, earlier versions included. */
export function mediaIds(messages: readonly ChatMessage[], ids = new Set<string>()): Set<string> {
  for (const m of messages) {
    m.images?.forEach((image) => ids.add(image.id));
    m.audio?.forEach((clip) => ids.add(clip.id));
    m.versions?.others.forEach((list) => mediaIds(list, ids));
  }
  return ids;
}

import { MAX_SOURCE_CHARS } from './appShared';
import { clientStorage } from './clientStorage';
import { effectiveParentIds, type Folder } from './folders';
import { noteMarkdown, noteTitle, type Note } from './notes';
import type { RecentQuiz } from './recent';

/**
 * Studying more than one item at once, from the Study page: a whole folder
 * (with its subfolders) or notes and sets picked by hand. The pick becomes
 * one study set made from their notes put together, remembered by what was
 * picked so the next time refreshes that same set (and keeps its progress)
 * instead of saving another one.
 */

export type StudyPick = { kind: 'note' | 'set'; id: string };
export type MixSource = { kind: 'folder'; folderId: string } | { kind: 'picks'; picks: readonly StudyPick[] };

const MIX_KEY = 'blanklearn:study-mixes:v1';
/** Most remembered mixes kept; the oldest is forgotten first (its set stays in the library). */
const MAX_MIXES = 200;

export const mixKey = (source: MixSource): string =>
  source.kind === 'folder'
    ? `folder:${source.folderId}`
    : `picks:${source.picks
        .map((pick) => `${pick.kind}:${pick.id}`)
        .sort()
        .join(',')}`;

export function loadMixes(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(clientStorage.getItem(MIX_KEY) ?? '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  } catch {
    return {};
  }
}

export function rememberMix(source: MixSource, setId: string): void {
  const key = mixKey(source);
  const rest = Object.entries(loadMixes()).filter(([k]) => k !== key);
  const next = Object.fromEntries([...rest, [key, setId]].slice(-MAX_MIXES));
  try {
    clientStorage.setItem(MIX_KEY, JSON.stringify(next));
  } catch {
    // Not remembered: the next pick of the same items makes the set again.
  }
}

/** The folder and every folder under it. */
export function folderAndBelow(folders: readonly Folder[], folderId: string): Set<string> {
  const parents = effectiveParentIds(folders);
  const inside = new Set([folderId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const folder of folders) {
      const parent = parents.get(folder.id);
      if (!inside.has(folder.id) && parent && inside.has(parent)) {
        inside.add(folder.id);
        grew = true;
      }
    }
  }
  return inside;
}

export type MixItems = { notes: Note[]; sets: RecentQuiz[] };

/**
 * The notes and sets a mix studies. Sets made by earlier mixes are left
 * out, and so is a set made from a note that is already in, so nothing is
 * studied twice.
 */
export function mixItems(source: MixSource, notes: readonly Note[], sets: readonly RecentQuiz[], folders: readonly Folder[]): MixItems {
  const mixSets = new Set(Object.values(loadMixes()));
  let pickedNotes: Note[];
  let pickedSets: RecentQuiz[];
  if (source.kind === 'folder') {
    const inside = folderAndBelow(folders, source.folderId);
    pickedNotes = notes.filter((note) => note.folderId && inside.has(note.folderId));
    pickedSets = sets.filter((set) => set.folderId && inside.has(set.folderId) && !mixSets.has(set.id));
  } else {
    const noteIds = new Set(source.picks.filter((p) => p.kind === 'note').map((p) => p.id));
    const setIds = new Set(source.picks.filter((p) => p.kind === 'set').map((p) => p.id));
    pickedNotes = notes.filter((note) => noteIds.has(note.id));
    pickedSets = sets.filter((set) => setIds.has(set.id));
  }
  const fromNotes = new Set(pickedNotes.map((note) => note.setId).filter((id): id is string => Boolean(id)));
  return {
    notes: pickedNotes.filter((note) => noteMarkdown(note).trim()),
    sets: pickedSets.filter((set) => !fromNotes.has(set.id) && !(set.legacyId && fromNotes.has(set.legacyId)) && set.sourceMarkdown.trim())
  };
}

export const mixSize = (items: MixItems): number => items.notes.length + items.sets.length;

/** The mix's name: the folder's, or the picks' titles (two, then how many more). */
export function mixTitle(source: MixSource, items: MixItems, folders: readonly Folder[]): string {
  if (source.kind === 'folder') return `${folders.find((f) => f.id === source.folderId)?.name ?? 'Folder'} (whole folder)`;
  const titles = [...items.notes.map(noteTitle), ...items.sets.map((set) => set.title)];
  if (!titles.length) return 'Mix';
  return titles.length <= 2 ? titles.join(' + ') : `${titles.slice(0, 2).join(', ')} + ${titles.length - 2} more`;
}

/** The notes of every item, under one heading, or why they cannot be studied together. */
export function mixMarkdown(title: string, items: MixItems): { markdown: string } | { error: string } {
  if (mixSize(items) === 0) return { error: 'There are no notes or sets with text in that pick yet.' };
  const parts = [...items.notes.map((note) => noteMarkdown(note).trim()), ...items.sets.map((set) => set.sourceMarkdown.trim())];
  const markdown = [`# ${title}`, ...parts].join('\n\n');
  if (markdown.length > MAX_SOURCE_CHARS) {
    return { error: `Those notes are too long to study together (${Math.round(markdown.length / 1000)}k of ${MAX_SOURCE_CHARS / 1000}k characters). Pick fewer.` };
  }
  return { markdown };
}

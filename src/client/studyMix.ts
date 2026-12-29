import { useSyncExternalStore } from 'react';
import { clientStorage } from './clientStorage';
import type { StudySource } from './components/StudySourcePicker';
import { effectiveParentIds, type Folder } from './folders';
import { partsToJoin } from './joinNotes';
import { isPhotoOnly, noteMarkdown, noteTitle, noteWords, type Note } from './notes';
import { byteLength, MAX_SOURCE_BYTES } from './readNotes';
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

/** What the learner last chose to study, kept while the tab is open: the Study page shows it, and adding sources sets it. */
let chosen: StudySource | null = null;
const chosenListeners = new Set<() => void>();
export function chooseStudySource(source: StudySource | null): void {
  chosen = source;
  chosenListeners.forEach((listener) => listener());
}
export const useChosenStudySource = (): StudySource | null =>
  useSyncExternalStore(
    (listener) => {
      chosenListeners.add(listener);
      return () => chosenListeners.delete(listener);
    },
    () => chosen
  );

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

/** Every note in a folder (and below) or a hand-made pick. */
function notesIn(source: MixSource, notes: readonly Note[], folders: readonly Folder[]): Note[] {
  if (source.kind === 'folder') {
    const inside = folderAndBelow(folders, source.folderId);
    return notes.filter((note) => note.folderId && inside.has(note.folderId));
  }
  const ids = new Set(source.picks.filter((p) => p.kind === 'note').map((p) => p.id));
  return notes.filter((note) => ids.has(note.id));
}

/** The photos and scans in what is being studied that have no text yet, so nothing can be made from them. */
export function unreadPhotos(source: StudySource, notes: readonly Note[], folders: readonly Folder[]): Note[] {
  if (source.kind !== 'item') return notesIn(source, notes, folders).filter(isPhotoOnly);
  return source.choice.kind === 'note' ? notes.filter((note) => note.id === source.choice.id && isPhotoOnly(note)) : [];
}

/**
 * The notes and sets a mix studies. Sets made by earlier mixes are left
 * out, and so is a set made from a note that is already in, so nothing is
 * studied twice.
 */
export function mixItems(source: MixSource, notes: readonly Note[], sets: readonly RecentQuiz[], folders: readonly Folder[]): MixItems {
  const mixSets = new Set(Object.values(loadMixes()));
  // A title or image is not study text and cannot stand in for a linked set.
  const pickedNotes = notesIn(source, notes, folders).filter((note) => noteWords(note));
  let pickedSets: RecentQuiz[];
  if (source.kind === 'folder') {
    const inside = folderAndBelow(folders, source.folderId);
    pickedSets = sets.filter((set) => set.folderId && inside.has(set.folderId) && !mixSets.has(set.id));
  } else {
    const setIds = new Set(source.picks.filter((p) => p.kind === 'set').map((p) => p.id));
    pickedSets = sets.filter((set) => setIds.has(set.id));
  }
  const fromNotes = new Set(pickedNotes.map((note) => note.setId).filter((id): id is string => Boolean(id)));
  return {
    notes: pickedNotes,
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

/**
 * The notes of every item, under one heading. One set holds 100 KB, so a
 * bigger pick studies the items that fit, in order, and `left` says how many
 * did not; it is refused only when not even one fits.
 */
export function mixMarkdown(title: string, items: MixItems): { markdown: string; left: number } | { error: string } {
  if (mixSize(items) === 0) return { error: 'There are no notes or sets with text in that pick yet.' };
  const parts = partsToJoin([
    ...items.notes.map((note) => ({ title: noteTitle(note), markdown: noteMarkdown(note) })),
    ...items.sets.map((set) => ({ title: set.title, markdown: set.sourceMarkdown }))
  ]);
  const kept = [`# ${title}`];
  let bytes = byteLength(kept[0] as string);
  for (const part of parts) {
    const size = byteLength(part) + 2;
    if (bytes + size > MAX_SOURCE_BYTES) continue;
    bytes += size;
    kept.push(part);
  }
  if (kept.length === 1) return { error: 'That is too long to study as one set (over 100 KB). Split the note into parts first.' };
  return { markdown: kept.join('\n\n'), left: parts.length + 1 - kept.length };
}

/** What the learner is told when only part of a pick fits; null when it all does. */
export const mixLeftText = (size: number, left: number): string | null =>
  left > 0 ? `Studying ${size - left} of ${size}: one set holds 100 KB of notes. Choose the other ${left} next.` : null;

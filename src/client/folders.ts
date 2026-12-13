/** Folders (a class, a unit, anything): optional homes for notes, sets and quizzes. Nothing has to be in one. */

import { createCollection, ID_PATTERN, newId, type Collection } from './collection';
import { validExamCapacity, validExamDate } from './exam';

export const FOLDERS_KEY = 'blanklearn:folders:v1';
export const MAX_FOLDER_NAME = 60;
/** A folder may hold folders (a class and its units); those hold no more. */
export const MAX_FOLDER_DEPTH = 2;
export const FOLDER_COLORS = ['cobalt', 'mint', 'violet', 'amber', 'coral', 'lime'] as const;
export type FolderColor = (typeof FOLDER_COLORS)[number];

export type Folder = {
  id: string;
  name: string;
  color: FolderColor;
  /** The folder this one is in; null at the top. */
  parentId: string | null;
  createdAt: number;
  /** Epoch milliseconds of the last change (#275: every stored item carries one for future sync). */
  updatedAt: number;
  /** Optional exam date and daily review capacity inherited by sets inside. */
  examDate?: string;
  examCapacity?: number;
};

const cleanName = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, MAX_FOLDER_NAME);
/** A stored folder id, or null when missing or malformed. */
export const folderIdOf = (value: unknown): string | null => (typeof value === 'string' && ID_PATTERN.test(value) ? value : null);

export function parseFolder(value: unknown): Folder | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const id = folderIdOf(v.id);
  const name = typeof v.name === 'string' ? cleanName(v.name) : '';
  if (!id || !name) return null;
  const examDate = validExamDate(v.examDate);
  const examCapacity = validExamCapacity(v.examCapacity);
  const createdAt = typeof v.createdAt === 'number' && Number.isFinite(v.createdAt) ? v.createdAt : 0;
  return {
    id,
    name,
    color: FOLDER_COLORS.find((c) => c === v.color) ?? 'cobalt',
    parentId: folderIdOf(v.parentId),
    createdAt,
    // Folders saved before this field existed count as changed when made.
    updatedAt: typeof v.updatedAt === 'number' && Number.isFinite(v.updatedAt) ? v.updatedAt : createdAt,
    ...(examDate ? { examDate } : {}),
    ...(examCapacity ? { examCapacity } : {})
  };
}

const folderRows = createCollection<Folder>(FOLDERS_KEY, parseFolder);
/**
 * The folder list. Every change (rename, colour, move, exam plan, an AI move)
 * stamps `updatedAt` here, so no caller can forget it (#275, for future sync).
 */
export const folderStore: Collection<Folder> = {
  ...folderRows,
  change: (id, change) =>
    folderRows.change(id, (folder) => {
      const next = change(folder);
      return next === folder ? folder : { ...next, updatedAt: Date.now() };
    })
};

const byName = (a: Folder, b: Folder) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

/**
 * The parent each folder effectively sits in. Restored rows can name a parent
 * cycle (or a folder can name itself): folders on a cycle count as top-level,
 * while folders leading into one keep their parent, so nothing restored
 * disappears from the library. A missing parent already counted as top-level.
 */
function effectiveParentIds(folders: readonly Folder[]): Map<string, string | null> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const effective = new Map(folders.map((f) => [f.id, f.parentId && byId.has(f.parentId) ? f.parentId : null] as const));
  for (const folder of folders) {
    const path: string[] = [];
    const seenAt = new Map<string, number>();
    for (let at: string | null = folder.id; at; ) {
      const repeat = seenAt.get(at);
      if (repeat !== undefined) {
        for (const id of path.slice(repeat)) effective.set(id, null);
        break;
      }
      seenAt.set(at, path.length);
      path.push(at);
      const row = byId.get(at);
      at = row?.parentId && byId.has(row.parentId) ? row.parentId : null;
    }
  }
  return effective;
}

/** Folders directly inside one (null: the top), by name. A folder whose parent is gone counts as top-level. */
export function childFolders(folders: readonly Folder[], parentId: string | null): Folder[] {
  const parents = effectiveParentIds(folders);
  return folders.filter((f) => (parents.get(f.id) ?? null) === parentId).sort(byName);
}

/** A folder and everything above it, top first; empty when it doesn't exist. */
export function folderPath(folders: readonly Folder[], id: string | null): Folder[] {
  const parents = effectiveParentIds(folders);
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path: Folder[] = [];
  for (let at = id; at; ) {
    const folder = byId.get(at);
    if (!folder || path.includes(folder)) break;
    path.unshift(folder);
    at = parents.get(at) ?? null;
  }
  return path;
}

/** Every folder in reading order with its full name ("Biology / Unit 1"), for pickers. */
export function folderOptions(folders: readonly Folder[]): Array<{ id: string; label: string; depth: number }> {
  const walk = (parentId: string | null, prefix: string, depth: number): Array<{ id: string; label: string; depth: number }> =>
    depth > MAX_FOLDER_DEPTH ? [] : childFolders(folders, parentId).flatMap((f) => [{ id: f.id, label: prefix + f.name, depth }, ...walk(f.id, `${prefix}${f.name} / `, depth + 1)]);
  return walk(null, '', 0);
}

/** Make a folder; the existing one when that name is already taken in the same place. Null for an empty name. */
export function createFolder(name: string, parentId: string | null = null, color?: FolderColor): Folder | null {
  const clean = cleanName(name);
  if (!clean) return null;
  const folders = folderStore.all();
  // Too deep (or gone): put it at the top instead of refusing.
  const depth = folderPath(folders, parentId).length;
  const parent = parentId && depth > 0 && depth < MAX_FOLDER_DEPTH ? parentId : null;
  const same = childFolders(folders, parent).find((f) => f.name.toLowerCase() === clean.toLowerCase());
  if (same) return same;
  const now = Date.now();
  const folder: Folder = {
    id: newId(),
    name: clean,
    color: color ?? FOLDER_COLORS[folders.length % FOLDER_COLORS.length] ?? 'cobalt',
    parentId: parent,
    createdAt: now,
    updatedAt: now
  };
  folderStore.put(folder);
  return folder;
}

/**
 * The folder at the end of a path ("Biology / Unit 1"), creating each level
 * (reusing a same-named folder in the same place) — how an imported deck or
 * vault hierarchy becomes folders. Deeper paths fold their middle into the
 * second level's name, because folders nest at most MAX_FOLDER_DEPTH deep.
 * Null when the path has no names.
 */
export function createFolderPath(names: readonly string[]): string | null {
  const parts = names.map((name) => cleanName(name)).filter(Boolean);
  if (!parts.length) return null;
  const path = parts.length > MAX_FOLDER_DEPTH ? [parts[0] as string, parts.slice(1).join(' / ')] : parts;
  let parentId: string | null = null;
  for (const name of path) {
    const folder = createFolder(name, parentId);
    if (!folder) return parentId;
    parentId = folder.id;
  }
  return parentId;
}

/** Rename a folder; false (and no change) for a blank name, a missing folder, or a sibling already using that name. */
export function renameFolder(id: string, name: string): boolean {
  const clean = cleanName(name);
  if (!clean) return false;
  const folders = folderStore.all();
  const folder = folders.find((f) => f.id === id);
  if (!folder) return false;
  const parent = effectiveParentIds(folders).get(id) ?? null;
  if (childFolders(folders, parent).some((f) => f.id !== id && f.name.toLowerCase() === clean.toLowerCase())) return false;
  folderStore.change(id, (f) => ({ ...f, name: clean }));
  return true;
}

export function colorFolder(id: string, color: FolderColor): void {
  folderStore.change(id, (f) => ({ ...f, color }));
}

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
 *
 * Computed once per folder list, in linear time, and memoised by the list's
 * identity (W3-09): peeling childless folders away leaves exactly the cycle
 * members, whose effective parent is null. The stores hand back the same
 * array until the list changes, so render paths reuse the one computation.
 */
const effectiveParentsCache = new WeakMap<readonly Folder[], Map<string, string | null>>();

export function effectiveParentIds(folders: readonly Folder[]): Map<string, string | null> {
  const cached = effectiveParentsCache.get(folders);
  if (cached) return cached;
  const byId = new Map(folders.map((f) => [f.id, f]));
  const effective = new Map(folders.map((f) => [f.id, f.parentId && byId.has(f.parentId) ? f.parentId : null] as const));
  // Kahn peeling: a folder nobody points at cannot be on a cycle; removing
  // it may free its parent. What remains unpeeled is on a cycle.
  const childCount = new Map<string, number>(folders.map((f) => [f.id, 0]));
  for (const folder of folders) {
    const parent = effective.get(folder.id);
    if (parent) childCount.set(parent, (childCount.get(parent) ?? 0) + 1);
  }
  const queue = folders.filter((f) => !childCount.get(f.id)).map((f) => f.id);
  const peeled = new Set<string>();
  for (let head = 0; head < queue.length; head += 1) {
    const id = queue[head] as string;
    if (peeled.has(id)) continue;
    peeled.add(id);
    const parent = effective.get(id);
    if (parent) {
      const remaining = (childCount.get(parent) ?? 0) - 1;
      childCount.set(parent, remaining);
      if (remaining === 0) queue.push(parent);
    }
  }
  for (const folder of folders) {
    if (!peeled.has(folder.id)) effective.set(folder.id, null);
  }
  effectiveParentsCache.set(folders, effective);
  return effective;
}

/**
 * One folder's effective parent (W3-10): the folder it sits in once cycles
 * are repaired, or null at the top level, for a missing folder, or on a
 * cycle. Every consumer that walks parents should take this instead of the
 * raw `parentId`, which restored rows can leave pointing into a cycle.
 */
export function effectiveParentOf(folders: readonly Folder[], id: string | null): string | null {
  if (!id) return null;
  return effectiveParentIds(folders).get(id) ?? null;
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
export function folderOptions(folders: readonly Folder[]): Array<{ id: string; label: string; depth: number; color: string }> {
  // Group children once (one effective-parent computation for the whole
  // list) instead of filtering the list at every node: a restored library
  // with thousands of folders stays linear however they nest (W3-09).
  const parents = effectiveParentIds(folders);
  const children = new Map<string | null, Folder[]>();
  for (const folder of folders) {
    const parent = parents.get(folder.id) ?? null;
    const siblings = children.get(parent);
    if (siblings) siblings.push(folder);
    else children.set(parent, [folder]);
  }
  children.forEach((siblings) => siblings.sort(byName));
  const out: Array<{ id: string; label: string; depth: number; color: string }> = [];
  const walk = (parentId: string | null, prefix: string, depth: number): void => {
    if (depth > MAX_FOLDER_DEPTH) return;
    for (const folder of children.get(parentId) ?? []) {
      out.push({ id: folder.id, label: prefix + folder.name, depth, color: `c-${folder.color}` });
      walk(folder.id, `${prefix}${folder.name} / `, depth + 1);
    }
  };
  walk(null, '', 0);
  return out;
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
 * Whether another folder can go inside `parentId`: folders nest at most
 * MAX_FOLDER_DEPTH deep, and createFolder would otherwise silently put a
 * deeper one at the top level (#365).
 */
export function canNestFolder(parentId: string | null): boolean {
  return !parentId || folderPath(folderStore.all(), parentId).length < MAX_FOLDER_DEPTH;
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

/** Notes: pages the learner writes or keeps. A note is never turned into anything until they ask. */

import { createCollection, ID_PATTERN, newId } from './collection';
import { folderIdOf } from './folders';
import { firstMediaReference } from './media';

export const NOTES_KEY = 'blanklearn:notes:v1';
export const MAX_NOTE_TITLE = 120;

export type Note = {
  id: string;
  title: string;
  /** Markdown. */
  body: string;
  folderId: string | null;
  createdAt: number;
  updatedAt: number;
  /** The study set last made from this note. */
  setId: string | null;
};

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const cleanTitle = (title: string) => title.replace(/\s+/g, ' ').slice(0, MAX_NOTE_TITLE);

export function parseNote(value: unknown): Note | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const id = folderIdOf(v.id);
  if (!id || typeof v.body !== 'string') return null;
  return {
    id,
    title: typeof v.title === 'string' ? cleanTitle(v.title) : '',
    body: v.body,
    folderId: folderIdOf(v.folderId),
    createdAt: num(v.createdAt),
    updatedAt: num(v.updatedAt),
    setId: typeof v.setId === 'string' && ID_PATTERN.test(v.setId) ? v.setId : null
  };
}

export const noteStore = createCollection<Note>(NOTES_KEY, parseNote);

export const noteTitle = (note: Pick<Note, 'title'>) => note.title.trim() || 'Untitled note';

/** The title Add sources gave before it kept "#" ("C#" was "C"), so what it saved then still counts as saved. */
export const olderSourceTitle = (title: string): string => title.replace(/#/g, ' ').replace(/\s+/g, ' ').trim();

type NoteInput = { title?: string; body?: string; folderId?: string | null };

/** A note's leading "# title" line. A closing # sequence needs whitespace before it; "# C#" is the title C#. */
export const NOTE_HEADING = /^\s*#\s+(.+?)(?:\s+#+)?\s*(?:\n|$)/;

function makeNote(input: NoteInput, now = Date.now()): Note {
  let body = input.body ?? '';
  let title = input.title?.trim() ?? '';
  const heading = NOTE_HEADING.exec(body);
  if (heading && (!title || title === heading[1])) {
    title = heading[1] ?? '';
    body = body.slice(heading[0].length).replace(/^\n+/, '');
  }
  return { id: newId(now), title: cleanTitle(title), body, folderId: input.folderId ?? null, createdAt: now, updatedAt: now, setId: null };
}

/** Make a note. With no title, a leading "# heading" in the body becomes it. */
export function createNote(input: NoteInput = {}): Note {
  const note = makeNote(input);
  noteStore.put(note);
  return note;
}

/**
 * Make many notes in one storage write. Importing a zip of hundreds of notes
 * one by one rewrote the whole notes list (and queued a whole-list IndexedDB
 * write) per note, so a reload could keep only the prefix that had committed.
 */
export function createNotes(inputs: readonly NoteInput[]): Note[] {
  // Thousands of notes made in one millisecond share the time part of their
  // ids, so re-roll any random-part clash rather than let one replace another.
  const seen = new Set<string>();
  const now = Date.now();
  const notes = inputs.map((input) => {
    const note = makeNote(input, now);
    while (seen.has(note.id)) note.id = newId(note.createdAt);
    seen.add(note.id);
    return note;
  });
  if (notes.length) noteStore.put(...notes);
  return notes;
}

export function editNote(id: string, patch: Partial<Pick<Note, 'title' | 'body'>>): void {
  noteStore.change(id, (n) => ({ ...n, ...patch, title: cleanTitle(patch.title ?? n.title), updatedAt: Date.now() }));
}

/** The note as one Markdown document: its title as a heading, then its text. */
export function noteMarkdown(note: Pick<Note, 'title' | 'body'>): string {
  const title = note.title.trim();
  // A note that opens with an indented code block keeps that indentation. Any
  // other is trimmed as before, so it still matches the set saved from it.
  const code = /^(?:[ \t]*\r?\n)*(?=(?: {4}| {0,3}\t)[ \t]*\S)/.exec(note.body);
  const body = code ? note.body.slice(code[0].length).trimEnd() : note.body.trim();
  return title ? `# ${title}\n\n${body}` : body;
}

const PICTURES = /!\[[^\]]*\]\([^)]*\)/g;

/** The note's text without its pictures. */
export const noteWords = (note: Pick<Note, 'body'>): string => note.body.replace(PICTURES, ' ').trim();

/** The picture a photo or scan opens with, as a stored media id; null for a note that starts with words. */
export const notePicture = (note: Pick<Note, 'body'>): string | null =>
  /^\s*!\[/.test(note.body) ? (firstMediaReference(note.body.slice(0, 600))?.id ?? null) : null;

/** A photo or scan nobody has typed or read the text of yet: there is nothing in it to study. */
export const isPhotoOnly = (note: Pick<Note, 'body'>): boolean => notePicture(note) !== null && !noteWords(note);

/** The first words of a note, without Markdown marks, for lists. */
export function notePreview(note: Pick<Note, 'body'>, max = 140): string {
  const plain = note.body
    .slice(0, max * 4)
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(PICTURES, ' ')
    .replace(/^\s*(?:[#>]+|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/[*_`~]/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > max ? `${plain.slice(0, max - 1).trimEnd()}…` : plain;
}

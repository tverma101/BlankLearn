/**
 * The library half of AppTools, over the browser stores: folders,
 * notes and quizzes the AI can list, make, move and undo (AI-6). App
 * spreads this into its tools object; the set paths stay with App.
 * Nothing here deletes anything the learner made before this chat:
 * undoItem only removes an item still exactly as this chat left it.
 */

import { folderStore, createFolder as makeFolder } from '../folders';
import { noteStore, createNote as makeNote } from '../notes';
import { quizStore, createQuiz as makeQuiz } from '../quizzes';
import { loadRecent } from '../recent';
import type { AppTools } from './actions';

export const libraryTools: Pick<AppTools, 'folders' | 'notes' | 'quizzes' | 'createFolder' | 'createNote' | 'createQuiz' | 'moveItem' | 'undoItem'> = {
  folders: () => folderStore.all(),
  notes: () => noteStore.all(),
  quizzes: () => quizStore.all(),
  createFolder: (name, parentId) => {
    const before = new Set(folderStore.all().map((f) => f.id));
    const folder = makeFolder(name, parentId ?? null);
    return folder ? { ...folder, createdNew: !before.has(folder.id) } : null;
  },
  createNote: (input) => makeNote({ title: input.title, body: input.markdown, folderId: input.folderId ?? null }),
  createQuiz: (input) => makeQuiz({ title: input.title, questions: input.questions, folderId: input.folderId ?? null }),
  moveItem: (kind, id, folderId) => {
    if (kind === 'note') {
      if (!noteStore.get(id)) return false;
      noteStore.change(id, (n) => ({ ...n, folderId, updatedAt: Date.now() }));
      return true;
    }
    if (!quizStore.get(id)) return false;
    quizStore.change(id, (q) => ({ ...q, folderId, updatedAt: Date.now() }));
    return true;
  },
  undoItem: (kind, id, at) => {
    if (kind === 'note') {
      const note = noteStore.get(id);
      if (!note || note.updatedAt !== at) return false;
      noteStore.remove(id);
      return true;
    }
    if (kind === 'quiz') {
      const quiz = quizStore.get(id);
      if (!quiz || quiz.updatedAt !== at) return false;
      quizStore.remove(id);
      return true;
    }
    const folder = folderStore.get(id);
    if (!folder || folder.createdAt !== at) return false;
    // A folder that has gained anything since — a subfolder, a note, a quiz
    // or a set — is no longer exactly as the chat made it: removing it would
    // strand those items outside it, so Undo says it cannot.
    const holds =
      folderStore.all().some((f) => f.parentId === id) ||
      noteStore.all().some((n) => n.folderId === id) ||
      quizStore.all().some((q) => q.folderId === id) ||
      loadRecent().some((s) => s.folderId === id);
    if (holds) return false;
    folderStore.remove(id);
    return true;
  }
};

/**
 * The library half of AppTools, over the browser stores: folders,
 * notes, quizzes and presentations the AI can list, make, move and undo (AI-6). The
 * Ask AI panel adds these to the set paths App hands it, so they load with the panel.
 * Nothing here deletes anything the learner made before this chat:
 * undoItem only removes an item still exactly as this chat left it.
 */

import { folderStore, createFolder as makeFolder } from '../folders';
import { noteStore, createNote as makeNote } from '../notes';
import { MAX_QUESTIONS, parseQuestions, quizStore, createQuiz as makeQuiz, type QuizQuestion } from '../quizzes';
import { deckStore, createDeck as makeDeck } from '../decks';
import { loadRecent } from '../recent';
import type { AppTools } from './actions';

const sameQuestion = (a: QuizQuestion, b: QuizQuestion): boolean =>
  a.prompt === b.prompt &&
  a.answer === b.answer &&
  (a.why ?? '') === (b.why ?? '') &&
  a.choices.length === b.choices.length &&
  a.choices.every((choice, i) => choice === b.choices[i]);

export const libraryTools: Pick<
  AppTools,
  'folders' | 'notes' | 'quizzes' | 'decks' | 'createFolder' | 'createNote' | 'createQuiz' | 'createDeck' | 'moveItem' | 'undoItem' | 'appendQuizQuestions' | 'undoAppendQuizQuestions'
> = {
  folders: () => folderStore.all(),
  notes: () => noteStore.all(),
  quizzes: () => quizStore.all(),
  decks: () => deckStore.all(),
  createFolder: (name, parentId) => {
    const before = new Set(folderStore.all().map((f) => f.id));
    const folder = makeFolder(name, parentId ?? null);
    return folder ? { ...folder, createdNew: !before.has(folder.id) } : null;
  },
  createNote: (input) => makeNote({ title: input.title, body: input.markdown, folderId: input.folderId ?? null }),
  createQuiz: (input) => makeQuiz({ title: input.title, questions: input.questions, folderId: input.folderId ?? null }),
  appendQuizQuestions: (quizId, questions) => {
    const quiz = quizStore.get(quizId);
    if (!quiz) return null;
    const fresh = parseQuestions(questions);
    if (!fresh.length || quiz.questions.length + fresh.length > MAX_QUESTIONS) return null;
    quizStore.change(quizId, (q) => ({ ...q, questions: [...q.questions, ...fresh], best: null, last: null, updatedAt: Date.now() }));
    const saved = quizStore.get(quizId);
    if (!saved) return null;
    return { quizId, title: saved.title, added: fresh.length, total: saved.questions.length, appended: saved.questions.slice(-fresh.length) };
  },
  undoAppendQuizQuestions: (quizId, appended) => {
    if (!appended.length) return false;
    const quiz = quizStore.get(quizId);
    if (!quiz || quiz.questions.length < appended.length) return false;
    const keep = quiz.questions.length - appended.length;
    // Undo may only take back the tail this call added, and only while the
    // quiz still ends with exactly those questions; anything after them (or
    // a changed tail) means the learner has moved on, so say it can't.
    if (keep < 1) return false;
    const tail = quiz.questions.slice(keep);
    if (!tail.every((q, i) => sameQuestion(q, appended[i]!))) return false;
    quizStore.change(quizId, (q) => ({
      ...q,
      questions: q.questions.slice(0, keep),
      review: Object.fromEntries(Object.entries(q.review ?? {}).filter(([key]) => Number(key) < keep)),
      best: null,
      last: null,
      updatedAt: Date.now()
    }));
    return true;
  },
  createDeck: (input) => makeDeck(input),
  moveItem: (kind, id, folderId, restoreUpdatedAt) => {
    if (kind === 'note') {
      if (!noteStore.get(id)) return false;
      noteStore.change(id, (n) => ({ ...n, folderId, updatedAt: restoreUpdatedAt ?? Date.now() }));
      return true;
    }
    if (kind === 'deck') {
      if (!deckStore.get(id)) return false;
      deckStore.change(id, (d) => ({ ...d, folderId, updatedAt: restoreUpdatedAt ?? Date.now() }));
      return true;
    }
    if (!quizStore.get(id)) return false;
    quizStore.change(id, (q) => ({ ...q, folderId, updatedAt: restoreUpdatedAt ?? Date.now() }));
    return true;
  },
  undoItem: (kind, id, at) => {
    if (kind === 'note') {
      const note = noteStore.get(id);
      if (!note || note.updatedAt !== at) return false;
      noteStore.remove(id);
      return true;
    }
    if (kind === 'deck') {
      const deck = deckStore.get(id);
      if (!deck || deck.updatedAt !== at) return false;
      deckStore.remove(id);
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
      deckStore.all().some((d) => d.folderId === id) ||
      loadRecent().some((s) => s.folderId === id);
    if (holds) return false;
    folderStore.remove(id);
    return true;
  }
};

/** The tools App supplies itself: everything that goes through its own set and settings paths. */
export type HostTools = Omit<AppTools, keyof typeof libraryTools>;

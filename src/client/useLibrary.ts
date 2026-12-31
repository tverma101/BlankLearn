import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { GenerateResponse, GenerationInput, GradeResponse, ManualOverrides } from '../core/types';
import { mergeDecoys } from '../core/card-decoys';
import { mergeTopics } from '../core/card-topics';
import { addedCardId, MAX_CARDS, withFullText, type CardEdits, type StudyCard } from '../core/facts';
import { ApiError, fetchCards, generateCloze } from './api';
import { addCards, addExtras, fileStem, fitFreshCards, hasCardEdits, mergedEdits, notesFromCards, plainTerm, type CardPair } from './cardNotes';
import type { SetBackup } from './cardIO';
import type { Mode } from './components/StudySet';
import type { ReviewSet } from './components/Review';
import { useToast } from './components/Toast';
import { clientStorage, flushClientStorage } from './clientStorage';
import { validExamCapacity, validExamDate } from './exam';
import { createFolderPath } from './folders';
import type { ImportedCardGroup } from './importFiles';
import { partsToJoin } from './joinNotes';
import { MEDIA_PREFIX, mediaAssetsForMarkdown, restoreMediaAssets, sweepOrphanMediaSoon } from './media';
import { byteLength, MAX_SOURCE_BYTES } from './readNotes';
import {
  diffRecent,
  loadPickUpHidden,
  loadRecent,
  mergeRecent,
  PICK_UP_HIDDEN_KEY,
  readRecent,
  RECENT_KEY,
  serializeRecent,
  upsertRecent,
  type RecentQuiz
} from './recent';
import { persist, unsavedEntries } from './saveHealth';
import { clearAllProgress, clearProgress, loadProgress, mergeProgress, saveProgress, updateStoredProgress, type SetProgress } from './studyStore';
import type { StoredSetAnswers } from './storage';
import { DEFAULT_DIFFICULTY, idForSource, SAMPLE_ID, SAMPLE_SET } from './appShared';
import type { AddResult } from './ai/actions';
import type { Route } from './route';

type ShowToast = ReturnType<typeof useToast>[1];

/**
 * A backup's hand edits merged over the edits already stored for its set:
 * added cards union (by the id their text gives them), deletions union,
 * and per-card changes take the backup's where both sides changed the
 * same card. Edits that exist only locally survive, so restoring a backup
 * over the set it came from never silently drops hand edits made since
 * the backup was taken; the library preview confirms the restore first.
 * A change to a deleted card drops out, as applying edits would drop it.
 */
export function mergeBackupEdits(local: CardEdits, backup: CardEdits): CardEdits | null {
  const deleted = [...new Set([...(local.deleted ?? []), ...(backup.deleted ?? [])])];
  if (deleted.length > MAX_CARDS) return null;
  const deletedSet = new Set(deleted);
  const added: CardPair[] = [];
  const seenAdded = new Set<string>();
  for (const pair of [...(local.added ?? []), ...(backup.added ?? [])]) {
    const id = addedCardId(pair.term, pair.definition);
    if (deletedSet.has(id) || seenAdded.has(id)) continue;
    seenAdded.add(id);
    added.push(pair);
  }
  if (added.length > MAX_CARDS) return null;
  const changed: Record<string, CardPair> = {};
  for (const [id, pair] of Object.entries(local.changed ?? {})) {
    if (!deletedSet.has(id)) changed[id] = pair;
  }
  for (const [id, pair] of Object.entries(backup.changed ?? {})) {
    if (!deletedSet.has(id)) changed[id] = pair;
  }
  const decoys = mergeDecoys(local.decoys, backup.decoys);
  const topics = mergeTopics(local.topics, backup.topics);
  return {
    ...(added.length ? { added } : {}),
    ...(Object.keys(changed).length ? { changed } : {}),
    ...(deleted.length ? { deleted } : {}),
    ...(decoys.length ? { decoys } : {}),
    ...(topics.length ? { topics } : {})
  };
}

/** The open set as a delete's Undo captured it, so the library can put it back through the session. */
export type SessionSnapshot = {
  source: string;
  difficulty: number;
  activeSetId: string | null;
  generationInput: GenerationInput | null;
  exercise: GenerateResponse | null;
  answers: Record<string, string>;
  answersBySet: Record<string, StoredSetAnswers>;
  grade: GradeResponse | null;
  retryIds: string[];
  mode: Mode;
  editingBlanks: boolean;
  blankUndo: Array<ManualOverrides | undefined>;
  editingSource: boolean;
};

/** The open-set operations library actions need (delete Undo, backups, imports), supplied by the session. */
export interface LibrarySessionApi {
  snapshot: () => SessionSnapshot;
  restore: (session: SessionSnapshot, closesOpen: boolean) => void;
  closeOpenSet: () => void;
  clearAllStoredAnswers: () => void;
  removeStoredAnswers: (ids: readonly string[]) => void;
  restoreStoredAnswers: (ids: readonly string[], answersBySet: Record<string, StoredSetAnswers>) => void;
  getActiveSetId: () => string | null;
  reloadStudy: () => void;
  startQuiz: (text: string, level?: number, overrides?: ManualOverrides, openMode?: Mode, targetSetId?: string) => Promise<boolean>;
}

interface UseLibraryDeps {
  showToast: ShowToast;
  setError: (error: string | null) => void;
  setErrorOperation: (operation: 'generate' | 'grade' | 'upload' | null) => void;
  setImportOpen: (open: boolean) => void;
  sessionRef: RefObject<LibrarySessionApi | null>;
  navRef: RefObject<{ openRoute: (route: Route) => void } | null>;
}

/**
 * The saved-sets library (recent list and Pick up), kept in step with other
 * tabs, plus every action that saves, imports, merges or deletes sets.
 * The open exercise itself lives in the study session; library actions that
 * must open or restore it go through the session and navigation refs.
 */
export function useLibrary(deps: UseLibraryDeps) {
  const { showToast, setError, setErrorOperation, setImportOpen, sessionRef, navRef } = deps;
  const [initialRecent] = useState<RecentQuiz[]>(loadRecent);
  const [recent, setRecent] = useState<RecentQuiz[]>(() => initialRecent);

  /** The library as of the last change, ahead of the next render (Ask AI's tools read it mid-reply). */
  const recentRef = useRef(recent);
  recentRef.current = recent;
  /** Sets Clear history hid from Pick up (#216); they stay in the Library until opened again. */
  const [pickUpHidden, setPickUpHiddenState] = useState<string[]>(loadPickUpHidden);
  const setPickUpHidden = useCallback((ids: string[]) => {
    setPickUpHiddenState(ids);
    persist(PICK_UP_HIDDEN_KEY, () => (ids.length ? JSON.stringify(ids) : null));
  }, []);
  /** This tab's changes a failed write left out of storage, kept for the next save. */
  const unsavedRecent = useRef({ upserts: new Map<string, RecentQuiz>(), deletes: new Set<string>() });
  const updateRecent = useCallback((change: (list: RecentQuiz[]) => RecentQuiz[]) => {
    const before = recentRef.current;
    const { upserts, deletes } = diffRecent(before, change(before));
    const pending = unsavedRecent.current;
    upserts.forEach((row) => {
      pending.upserts.set(row.id, row);
      pending.deletes.delete(row.id);
    });
    deletes.forEach((id) => {
      pending.deletes.add(id);
      pending.upserts.delete(id);
    });
    // Another tab may have saved since this one last read the list: apply only this
    // tab's changes, by set id, to what is stored now. A retry merges again the same way.
    const merged = () => mergeRecent(readRecent() ?? recentRef.current, [...pending.upserts.values()], pending.deletes);
    const next = merged();
    recentRef.current = next;
    // The first write reuses the merge just computed above instead of parsing
    // the stored list a second time; a later retry reads storage and merges again.
    let reuse: RecentQuiz[] | null = next;
    const saved = persist(
      RECENT_KEY,
      () => {
        const list = reuse ?? merged();
        reuse = null;
        return serializeRecent(list);
      },
      () => {
        pending.upserts.clear();
        pending.deletes.clear();
      }
    );
    if (!saved) reuse = null;
    setRecent(next);
  }, []);
  // Keep the Library and Pick up in step when another tab changes them.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === PICK_UP_HIDDEN_KEY || event.key === null) setPickUpHiddenState(loadPickUpHidden());
      if (event.key !== RECENT_KEY && event.key !== null) return;
      const stored = readRecent();
      if (!stored) return;
      const pending = unsavedRecent.current;
      const next = mergeRecent(stored, [...pending.upserts.values()], pending.deletes);
      recentRef.current = next;
      setRecent(next);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  /** Saved sets and their progress, kept so a delete can be undone. */
  const snapshotSets = useCallback(
    (ids: readonly string[]) => {
      const progress = new Map<string, SetProgress>(ids.map((id) => [id, loadProgress(id)]));
      const before = recent;
      return () => {
        progress.forEach((p, id) => saveProgress(id, p));
        // Put the sets back where they were, keeping any made since.
        updateRecent((list) => {
          const now = new Set(list.map((item) => item.id));
          return [...before.filter((item) => ids.includes(item.id) && !now.has(item.id)), ...list].sort(
            (a, b) => before.indexOf(a) - before.indexOf(b)
          );
        });
      };
    },
    [recent, updateRecent]
  );

  /** Empty Home's Recent list only: everything in it stays saved. */
  const clearPickUp = useCallback(
    (ids: string[]) => {
      const before = pickUpHidden;
      setPickUpHidden([...new Set([...before, ...ids])]);
      // The cleared list goes, so hand focus to the notes box.
      document.getElementById('feedback-input')?.focus();
      showToast({ text: 'Cleared from this list. Nothing was deleted.', undo: () => setPickUpHidden(before) });
    },
    [pickUpHidden, setPickUpHidden, showToast]
  );

  /** Settings' "Delete all sets and progress": no Undo, so Settings confirms first. */
  const deleteAllSets = useCallback(() => {
    const ids = recentRef.current.map((item) => item.id);
    // Capture the sets' picture ids before their rows and progress are
    // cleared below, so the sweep gets named candidates and collects even
    // fresh pictures (#8); a candidate-less sweep spares fresh orphans by
    // design and would never collect these. The shared helper reads unsaved
    // entries too, so a picture referenced only by a refused progress write
    // is still collected (W3-12).
    // Read inline rather than through mediaSweep.ts, which stays out of the
    // first download.
    const unsaved = unsavedEntries();
    const texts = recentRef.current.map((item) => item.sourceMarkdown);
    const progressKeys = new Set(Object.keys(unsaved).filter((key) => key.startsWith('blanklearn:set:v1:')));
    for (let i = 0; i < clientStorage.length; i += 1) {
      const key = clientStorage.key(i);
      if (key?.startsWith('blanklearn:set:v1:')) progressKeys.add(key);
    }
    for (const key of progressKeys) {
      const progress = unsaved[key] ?? clientStorage.getItem(key);
      if (progress) texts.push(progress);
    }
    const mediaCandidates = Object.keys(mediaAssetsForMarkdown(texts)).map((key) => key.slice(MEDIA_PREFIX.length));
    ids.forEach(clearProgress);
    clearAllProgress();
    updateRecent(() => []);
    setPickUpHidden([]);
    sessionRef.current?.clearAllStoredAnswers();
    // No Undo here (Settings confirms first), so pictures only these sets
    // used go with them instead of filling the quota forever.
    sweepOrphanMediaSoon(mediaCandidates);
    // Close the open set too (the sample can be open without being saved), so
    // it isn't restored or studied into new progress. The draft stays.
    if (sessionRef.current?.getActiveSetId()) sessionRef.current.closeOpenSet();
  }, [updateRecent, setPickUpHidden, sessionRef]);

  /** Delete sets right away; the toast's Undo brings them back with their progress. */
  const deleteSets = useCallback(
    (ids: readonly string[]) => {
      if (!ids.length) return;
      const restoreSets = snapshotSets(ids);
      // Card-image payloads of these sets, captured synchronously for Undo
      // before clearProgress/updateRecent below remove the rows and progress
      // they are read from. A delayed import would see only empty storage.
      const unsaved = unsavedEntries();
      const texts = recentRef.current.filter((item) => ids.includes(item.id)).map((item) => item.sourceMarkdown);
      for (const id of ids) {
        const progress = unsaved[`blanklearn:set:v1:${id}`] ?? clientStorage.getItem(`blanklearn:set:v1:${id}`);
        if (progress) texts.push(progress);
      }
      const media = mediaAssetsForMarkdown(texts);
      // The open set is one of them: close it now so it isn't restored on reload
      // or studied into new progress (as in deleteAllSets), and let Undo reopen
      // it exactly as it was. The draft stays, as when deleting all sets.
      const openId = sessionRef.current?.getActiveSetId() ?? null;
      const closesOpen = openId !== null && ids.includes(openId);
      const session = sessionRef.current?.snapshot() ?? null;
      const undo = () => {
        restoreMediaAssets(media);
        restoreSets();
        // Deleted sets get their stored answers back, whatever is open now.
        if (session) sessionRef.current?.restoreStoredAnswers(ids, session.answersBySet);
        if (session) sessionRef.current?.restore(session, closesOpen);
      };
      const title = recent.find((item) => item.id === ids[0])?.title ?? 'set';
      ids.forEach(clearProgress);
      sessionRef.current?.removeStoredAnswers(ids);
      updateRecent((list) => list.filter((item) => !ids.includes(item.id)));
      // Pictures only the deleted sets used go once their payloads are safely
      // captured above for Undo; the sweep itself also loads lazily.
      sweepOrphanMediaSoon(Object.keys(media).map((key) => key.slice(MEDIA_PREFIX.length)));
      if (closesOpen) sessionRef.current?.closeOpenSet();
      const label = (n: number) => (n === 1 ? `Deleted ${title}.` : `Deleted ${n} sets.`);
      // Deletes made while the last one's toast shows share its Undo, so each stays recoverable.
      showToast({ text: label(ids.length), undo, group: { key: 'delete-sets', count: ids.length, label } });
    },
    [recent, updateRecent, snapshotSets, showToast, sessionRef]
  );

  /** Put sets in a folder (null: in none). */
  const moveSets = useCallback(
    (ids: readonly string[], folderId: string | null) =>
      updateRecent((list) =>
        list.map((item) => {
          if (!ids.includes(item.id)) return item;
          const { folderId: _was, ...rest } = item;
          return folderId ? { ...rest, folderId } : rest;
        })
      ),
    [updateRecent]
  );

  /** Save notes as a set without opening it; its id, or null when they can't be one. */
  const saveSet = useCallback(
    async (markdown: string, folderId?: string | null): Promise<string | null> => {
      if (!markdown.trim() || byteLength(markdown) > MAX_SOURCE_BYTES) {
        setErrorOperation('upload');
        setError(markdown.trim() ? 'That makes more than 100 KB of notes. Split it into smaller sets.' : 'There is nothing to save yet.');
        return null;
      }
      const id = idForSource(recentRef.current, markdown);
      // An identical save already exists: return it without moving it into a
      // new folder, which would change the learner's set behind their back.
      if (recentRef.current.some((item) => item.id === id)) return id;
      let blankCount = 0;
      try {
        blankCount = (await generateCloze({ sourceMarkdown: markdown, difficulty: DEFAULT_DIFFICULTY })).blanks.length;
      } catch {
        // Saving never depends on the server: opening the set makes its blanks.
      }
      updateRecent((list) => upsertRecent(list, { id, sourceMarkdown: markdown, difficulty: DEFAULT_DIFFICULTY, blankCount, folderId }, Date.now()));
      return id;
    },
    [updateRecent]
  );

  /** Save cards as a set; its id, or null when it couldn't be made. */
  /** An identical save already running is joined, not duplicated; different saves still run. */
  const savingCards = useRef(new Map<string, Promise<string | null>>());
  const saveCards = useCallback(
    (pairs: CardPair[], title: string, folderId?: string | null): Promise<string | null> => {
      const key = JSON.stringify({ pairs, title, folderId: folderId ?? null });
      const existing = savingCards.current.get(key);
      if (existing) return existing;
      const task = (async (): Promise<string | null> => {
        const markdown = notesFromCards(title || 'Imported cards', pairs);
        // A duplicate save only adds nothing: do not rewrite its progress.
        if (recentRef.current.some((item) => item.sourceMarkdown === markdown)) return saveSet(markdown, folderId);
        // When the notes can't be read, every card is kept as an added card.
        const made: StudyCard[] = await fetchCards({ sourceMarkdown: markdown }).then((read) => read.cards, () => []);
        const setId = await saveSet(markdown, folderId);
        // Words in a card's definition can read as a card nobody wrote (#638), even one with
        // another card's term. Those are deleted, so the card given can take its place. A card
        // read from part of its own definition stays: with the whole of it, it might not be
        // allowed back, as when the definition says the term.
        const given = pairs.map((pair) => [plainTerm(pair.term), plainTerm(pair.definition)] as const);
        const kept = new Set<string>();
        const deleted: string[] = [];
        for (const card of made.map(withFullText)) {
          const own = plainTerm(card.term);
          if (given.some(([term, definition]) => term === own && definition.includes(plainTerm(card.definition)))) kept.add(own);
          else deleted.push(card.id);
        }
        // Cards the notes don't produce on their own are kept as added cards. The set
        // keeps at most MAX_CARDS cards; extras past that are dropped on save.
        const missing = fitFreshCards(pairs, kept, kept.size).fresh;
        if (setId && (missing.length || deleted.length || pairs.some((pair) => pair.decoys?.length || pair.topic)))
          updateStoredProgress(setId, (p) => ({ ...p, edits: addExtras({ ...(missing.length ? addCards(p.edits, missing) : p.edits), ...(deleted.length && { deleted }) }, pairs) }));
        return setId;
      })();
      savingCards.current.set(key, task);
      void task.finally(() => {
        if (savingCards.current.get(key) === task) savingCards.current.delete(key);
      });
      return task;
    },
    [saveSet]
  );

  /** Save each imported deck as its own set, in folders from the deck names. Adds only; nothing is overwritten. */
  const importGroups = useCallback(
    async (groups: ImportedCardGroup[], baseFolderId: string | null): Promise<void> => {
      let saved = 0;
      for (const group of groups) {
        const folderId = group.folderPath.length ? createFolderPath(group.folderPath) : baseFolderId;
        if (await saveCards(group.cards, group.title, folderId)) saved += 1;
      }
      setImportOpen(false);
      // Each deck rewrote the whole sets list; confirm only once those
      // queued writes have committed, as the notes-zip import does.
      await flushClientStorage().catch(() => undefined);
      showToast({
        text:
          saved === groups.length
            ? groups.length === 1
              ? `Imported \u201C${groups[0]?.title}\u201D as a set.`
              : `Imported ${groups.length} decks as sets.`
            : saved === 0
              ? 'No decks were imported.'
              : `Imported ${saved} of ${groups.length} decks as sets.`
      });
    },
    [saveCards, showToast]
  );

  /** Save cards as a set and open it. */
  const importSet = useCallback(
    async (pairs: CardPair[], title: string, folderId?: string | null): Promise<void> => {
      const setId = await saveCards(pairs, title, folderId);
      if (!setId) return;
      setImportOpen(false);
      navRef.current?.openRoute({ view: 'set', setId, mode: 'overview' });
    },
    [saveCards, navRef]
  );

  /** The learner changed the sample: from here on it is one of their sets, keeping the difficulty and blank edits used. */
  const keepSample = useCallback(
    (changes: { difficulty?: number; blankCount?: number; overrides?: ManualOverrides } = {}) => {
      if (recentRef.current.some((item) => item.id === SAMPLE_ID)) return;
      const { sourceMarkdown, difficulty, blankCount } = SAMPLE_SET;
      updateRecent((list) =>
        upsertRecent(
          list,
          {
            id: SAMPLE_ID,
            sourceMarkdown,
            difficulty: changes.difficulty ?? difficulty,
            blankCount: changes.blankCount ?? blankCount,
            overrides: changes.overrides
          },
          Date.now()
        )
      );
    },
    [updateRecent]
  );

  /** Cards from the AI chat, added to a saved set; cards the set already has are skipped. */
  const addCardsToSet = useCallback(async (setId: string, pairs: CardPair[]): Promise<AddResult | null> => {
    // Cards of the learner's own make the sample theirs, so it is saved with them.
    if (setId === SAMPLE_ID) {
      const open = sessionRef.current?.getActiveSetId() === SAMPLE_ID ? sessionRef.current.snapshot() : null;
      keepSample({
        difficulty: open?.difficulty,
        blankCount: open?.exercise?.blanks.length,
        overrides: open?.generationInput?.overrides
      });
    }
    const saved = recentRef.current.find((item) => item.id === setId);
    if (!saved) return null;
    const progress = loadProgress(setId);
    let have = new Set<string>();
    // How many cards the set already holds, for the 200-card cap. Without a
    // successful fetch, fall back to the stored count or the added-cards count.
    let held = Math.max(progress.cardCount ?? 0, progress.edits.added?.length ?? 0);
    try {
      const { cards } = await fetchCards({ sourceMarkdown: saved.sourceMarkdown, edits: progress.edits });
      have = new Set(cards.map((c) => plainTerm(c.term)));
      held = cards.length;
    } catch {
      // Without the set's cards, add them all; duplicates can be deleted in the card list.
    }
    const { fresh, skipped, overflow } = fitFreshCards(pairs, have, held);
    // Decoys and topics are kept for the cards just added and for those the set already had.
    const kept = new Set([...have, ...fresh.map((pair) => plainTerm(pair.term))]);
    const extras = pairs.filter((pair) => (pair.decoys?.length || pair.topic) && kept.has(plainTerm(pair.term)));
    const before = loadProgress(setId).edits;
    const after =
      fresh.length || extras.length
        ? updateStoredProgress(setId, (p) => ({ ...p, edits: addExtras(fresh.length ? addCards(p.edits, fresh) : p.edits, extras) })).edits
        : before;
    const decoys = JSON.stringify(after.decoys) === JSON.stringify(before.decoys) ? 0 : extras.filter((pair) => pair.decoys?.length).length;
    const topics = (after.topics?.length ?? 0) - (before.topics?.length ?? 0);
    const notes = [
      ...(skipped ? [`${skipped} already there`] : []),
      ...(overflow ? [`${overflow} over the ${MAX_CARDS}-card limit`] : [])
    ];
    showToast({
      text:
        topics && !fresh.length
          ? `Added topics to ${topics} ${topics === 1 ? 'card' : 'cards'} in ${saved.title}.`
          : decoys && !fresh.length
          ? `Added wrong answers for ${decoys} ${decoys === 1 ? 'card' : 'cards'} in ${saved.title}.`
          : `Added ${fresh.length} ${fresh.length === 1 ? 'card' : 'cards'} to ${saved.title}${notes.length ? ` (${notes.join('; ')})` : ''}.`
    });
    if (setId === sessionRef.current?.getActiveSetId()) sessionRef.current?.reloadStudy();
    return { added: fresh.length, skipped, overflow, ...(decoys ? { decoys } : {}), ...(topics > 0 ? { topics } : {}), before, after };
  }, [showToast, sessionRef, keepSample]);

  const restoreBackup = useCallback(
    (backup: SetBackup) => {
      if (byteLength(backup.sourceMarkdown) > MAX_SOURCE_BYTES) {
        setErrorOperation('upload');
        setError('That backup holds more than 100 KB of notes.');
        return;
      }
      const setId = idForSource(recentRef.current, backup.sourceMarkdown);
      const edits = mergeBackupEdits(loadProgress(setId).edits, backup.edits);
      if (!edits) {
        setErrorOperation('upload');
        setError(`The combined card additions or deletions exceed the ${MAX_CARDS}-edit limit. The existing set is safe.`);
        return;
      }
      restoreMediaAssets(backup.media);
      // Progress merges as before; hand edits merge too, so a backup whose
      // notes match a set already here cannot wipe edits made since it was
      // taken (the panel confirms this restore first when they would change).
      updateStoredProgress(setId, (p) => ({
        ...(backup.progress ? mergeProgress(p, backup.progress) : p),
        edits
      }));
      // Restoring the sample's backup makes it the learner's saved set before it opens.
      const restoringSample = setId === SAMPLE_ID && !recentRef.current.some((row) => row.id === SAMPLE_ID);
      if (restoringSample) {
        updateRecent((list) =>
          upsertRecent(
            list,
            {
              id: setId,
              sourceMarkdown: backup.sourceMarkdown,
              difficulty: backup.difficulty,
              blankCount: 0,
              overrides: backup.overrides
            },
            Date.now()
          )
        );
      }
      setImportOpen(false);
      const rollbackSample = () => {
        if (restoringSample) updateRecent((list) => list.filter((row) => row.id !== setId));
      };
      const opened = sessionRef.current?.startQuiz(backup.sourceMarkdown, backup.difficulty, backup.overrides, 'flashcards', setId);
      if (!opened) {
        rollbackSample();
        return;
      }
      void opened.then(
        (didOpen) => {
          if (!didOpen) {
            rollbackSample();
            return;
          }
          const examDate = validExamDate(backup.examDate);
          const examCapacity = validExamCapacity(backup.examCapacity);
          if (!examDate && !examCapacity) return;
          updateRecent((list) =>
            list.map((row) =>
              row.id === setId
                ? {
                    ...row,
                    ...(examDate ? { examDate } : {}),
                    ...(examCapacity ? { examCapacity } : {})
                  }
                : row
            )
          );
        },
        () => rollbackSample()
      );
    },
    [updateRecent, sessionRef]
  );

  /** Review is for the learner's own sets: trying the sample never makes its cards due. */
  const reviewSets = useMemo<ReviewSet[]>(
    () => recent.map((item) => ({ id: item.id, title: item.title, sourceMarkdown: item.sourceMarkdown })),
    [recent]
  );

  /** One new set holding the notes of several, titled after them. */
  const setsById = (ids: readonly string[]) => recent.filter((item) => ids.includes(item.id));
  const mergeSets = async (items: readonly RecentQuiz[]) => {
    const [first, second] = items;
    if (!first || !second) return;
    const title = items.length === 2 ? `${first.title} + ${second.title}` : `${first.title} + ${items.length - 1} more`;
    const notes = [`# ${title}`, ...partsToJoin(items.map((item) => ({ title: item.title, markdown: item.sourceMarkdown })))].join('\n\n');
    if (byteLength(notes) > MAX_SOURCE_BYTES) {
      setErrorOperation('upload');
      setError('Those sets make more than 100 KB of notes together. Merge fewer.');
      return;
    }
    // Merging the same sets again finds the merged set already saved: open it
    // as it is, keeping the hand edits and settings made on it since. One
    // merged before each part got its own heading still counts.
    const before = [`# ${title}`, ...items.map((item) => item.sourceMarkdown.trim())].join('\n\n');
    const already = recentRef.current.find((item) => item.id === idForSource(recentRef.current, notes)) ?? recentRef.current.find((item) => item.sourceMarkdown === before);
    if (already) {
      showToast({ text: 'Those sets are already merged, so the merged set is open.' });
      void sessionRef.current?.startQuiz(already.sourceMarkdown, already.difficulty, already.overrides, 'overview', already.id);
      return;
    }
    // Carry each source set's hand edits into the merged set, which starts
    // with no progress of its own. The server supplies each source's cards
    // with and without its edits; that pair is all the derivation needs.
    // A source with no cards (every card deleted, or none extractable) is
    // empty data, not a failure: /api/cards answers it with that code.
    const fetchCardsOrEmpty = async (source: { sourceMarkdown: string; edits?: CardEdits }) => {
      try {
        return (await fetchCards(source)).cards;
      } catch (err) {
        if (err instanceof ApiError && err.code === 'NO_ELIGIBLE_CANDIDATES') return [];
        throw err;
      }
    };
    const sources = [];
    let carryFailed = false;
    for (const item of items) {
      try {
        const sourceEdits = loadProgress(item.id).edits;
        const hasEdits = hasCardEdits(sourceEdits);
        const extracted = await fetchCardsOrEmpty({ sourceMarkdown: item.sourceMarkdown });
        const effective = hasEdits
          ? await fetchCardsOrEmpty({ sourceMarkdown: item.sourceMarkdown, edits: sourceEdits })
          : extracted;
        sources.push({ extracted, effective });
      } catch {
        carryFailed = true;
      }
    }
    const edits = mergedEdits(sources);
    const mergedSetId = idForSource(recentRef.current, notes);
    if (hasCardEdits(edits)) {
      updateStoredProgress(mergedSetId, (p) => ({ ...p, edits }));
    }
    if (carryFailed) {
      showToast({ text: 'Merged the sets, but hand edits could not be carried over.' });
    }
    void sessionRef.current?.startQuiz(notes, first.difficulty, undefined, 'overview', mergedSetId);
  };
  const exportSets = (items: readonly RecentQuiz[]) => {
    const notes = items.map((item) => item.sourceMarkdown.trim()).join('\n\n---\n\n');
    const name = items.length === 1 && items[0] ? `${fileStem(items[0].title)}.md` : `blanklearn-${items.length}-sets.md`;
    void import('./exportAnki').then(({ downloadTextFile }) => {
      if (downloadTextFile(name, `${notes}\n`)) showToast({ text: `Downloaded ${name}.` });
    });
  };

  return {
    recent,
    recentRef,
    initialRecent,
    updateRecent,
    pickUpHidden,
    setPickUpHidden,
    moveSets,
    saveSet,
    saveCards,
    importGroups,
    importSet,
    addCardsToSet,
    keepSample,
    restoreBackup,
    reviewSets,
    clearPickUp,
    deleteSets,
    deleteAllSets,
    mergeSets,
    exportSets,
    setsById
  };
}

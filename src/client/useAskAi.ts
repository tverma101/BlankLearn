import { useCallback, useEffect, useMemo, useRef, type Dispatch, type RefObject, type SetStateAction } from 'react';
import type { AddResult, AppTools } from './ai/actions';
import type { AskContext } from './ai/ask';
import { enabledConnections } from './ai/connections';
import { libraryTools } from './ai/libraryTools';
import { mergeDecoys } from '../core/card-decoys';
import { mergeTopics } from '../core/card-topics';
import { fetchCards } from './api';
import { notesFromCards, type CardPair } from './cardNotes';
import type { AskRequest } from './components/Assistant';
import type { StudySetState } from './useStudySet';
import { useToast } from './components/Toast';
import { createNote, noteStore, noteTitle } from './notes';
import { createQuiz, quizStore, type QuizQuestion } from './quizzes';
import { loadProgress, updateStoredProgress } from './studyStore';
import { today } from './progress';
import type { RecentQuiz } from './recent';
import { SAMPLE_ID, SAMPLE_SET } from './appShared';
import type { Route, SettingsSection } from './route';
import type { Settings as SettingsValue } from './settings';

type ShowToast = ReturnType<typeof useToast>[1];

interface UseAskAiDeps {
  settings: SettingsValue;
  updateSettings: (settings: SettingsValue) => void;
  recent: RecentQuiz[];
  recentRef: RefObject<RecentQuiz[]>;
  showSet: boolean;
  openSetId: string | null;
  openSettings: (section: SettingsSection) => void;
  saveSet: (markdown: string, folderId?: string | null) => Promise<string | null>;
  saveCards: (pairs: CardPair[], title: string, folderId?: string | null) => Promise<string | null>;
  moveSets: (ids: readonly string[], folderId: string | null) => void;
  addCardsToSet: (setId: string, pairs: CardPair[]) => Promise<AddResult | null>;
  deleteSets: (ids: readonly string[]) => void;
  goTo: (view: import('./appShared').View, id?: string | null) => void;
  openRoute: (route: Route) => void;
  showToast: ShowToast;
  setAskOpen: Dispatch<SetStateAction<boolean>>;
  /** Toggles the dock, stopping a running reply when it closes it (App owns the running state). */
  toggleAsk: () => void;
  setAskRequest: Dispatch<SetStateAction<AskRequest | null>>;
  askRequest: AskRequest | null;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  updateRecent: (change: (list: RecentQuiz[]) => RecentQuiz[]) => void;
  studyRef: RefObject<StudySetState>;
}

/**
 * Ask AI wiring: opening the panel with a prepared question, the global
 * shortcuts, and the tools a reply may use (the same library paths the
 * screens use, always through the latest app functions). The panel's
 * open/request state stays in App because navigation closes the panel.
 */
export function useAskAi(deps: UseAskAiDeps) {
  const { settings, updateSettings, recent, recentRef, showSet, openSetId, openSettings, saveSet, saveCards, moveSets, addCardsToSet, deleteSets, goTo, openRoute, showToast, setAskOpen, toggleAsk, setAskRequest, askRequest, setPaletteOpen, updateRecent, studyRef } = deps;
  const toggleAskRef = useRef(toggleAsk);
  toggleAskRef.current = toggleAsk;

  // --- AI (bring your own key; optional) ---------------------------------------
  const askRequestId = useRef(0);
  /** Open Ask AI with a question ready to edit and send, a set's notes and any context shown as chips. */
  const askAi = useCallback(
    (
      text: string,
      setId: string | null,
      context?: AskContext,
      opts?: { auto?: boolean; tutor?: boolean; noteId?: string; quizId?: string; deckId?: string; folderId?: string; make?: boolean; suggestion?: { label: string; text: string } }
    ) => {
      askRequestId.current += 1;
      setAskRequest({ id: askRequestId.current, text, setId, context, ...opts });
      setAskOpen(true);
    },
    []
  );
  const hasAi = enabledConnections(settings.ai).length > 0;

  // ⌘J or ⌘. (Ctrl on Windows and Linux) opens and closes Ask AI from any screen; ⌘K the palette.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Ctrl+K and Ctrl+J convert text in some IMEs; leave them to it while composing.
      if (event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === 'j' || key === '.') {
        event.preventDefault();
        toggleAskRef.current();
      } else if (key === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const openSetIdRef = useRef(openSetId);
  openSetIdRef.current = openSetId;
  const goalRef = useRef(settings.dailyGoal);
  goalRef.current = settings.dailyGoal;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // A reply can run for a while: its tools always call the latest app functions, which see sets made since it started.
  const latest = useRef({ saveSet, saveCards, moveSets, addCardsToSet, goTo, deleteSets, showToast });
  latest.current = { saveSet, saveCards, moveSets, addCardsToSet, goTo, deleteSets, showToast };
  // Creation-time snapshots so Undo never deletes a set the learner has since changed.
  const createdSnapshots = useRef(new Map<string, { sourceMarkdown: string; folderId: string | null; progress: string }>());
  // cardCount is derived bookkeeping written when a set is opened, not a
  // learner edit; keep it out of the comparison so owning a new set stays undoable.
  const snapshotProgress = (setId: string): string => {
    const { cardCount: _cardCount, ...progress } = loadProgress(setId);
    return JSON.stringify(progress);
  };
  const isAsMade = (setId: string): boolean => {
    const saved = recentRef.current.find((set) => set.id === setId);
    const snapshot = createdSnapshots.current.get(setId);
    return (
      !!saved &&
      !!snapshot &&
      saved.sourceMarkdown === snapshot.sourceMarkdown &&
      (saved.folderId ?? null) === snapshot.folderId &&
      snapshotProgress(setId) === snapshot.progress
    );
  };
  // Call before an AI change to a created set, and the result after it: the
  // change joins the snapshot only if the set was still as made. A set the
  // learner has studied, edited or moved keeps its old one, so Undo stays refused.
  const trackCreatedSet = (setId: string, field: 'edits' | 'starred' | 'folder'): ((folderId?: string | null) => void) => {
    const snapshot = createdSnapshots.current.get(setId);
    if (!snapshot || !isAsMade(setId)) return () => {};
    return (folderId = snapshot.folderId) => {
      const now = loadProgress(setId);
      const made = JSON.parse(snapshot.progress) as typeof now;
      const { cardCount: _cardCount, ...others } = field === 'folder' ? now : { ...now, [field]: made[field] };
      // The learner may have studied it while a slow AI change was running.
      if (JSON.stringify(others) !== snapshot.progress) return;
      snapshot.progress = snapshotProgress(setId);
      snapshot.folderId = folderId;
    };
  };
  // The sample on screen can be asked about like any set, though it isn't saved.
  const withTrial = (sets: RecentQuiz[], setId: string | null) => (setId === SAMPLE_ID && !sets.some((s) => s.id === SAMPLE_ID) ? [SAMPLE_SET, ...sets] : sets);
  const assistantTools = useMemo<AppTools>(() => {
    const exists = (id: string) => recentRef.current.some((s) => s.id === id);
    return {
      ...libraryTools,
      sets: () => withTrial(recentRef.current, openSetIdRef.current),
      progress: loadProgress,
      cards: async (set, progress) => (await fetchCards({ sourceMarkdown: set.sourceMarkdown, edits: progress.edits })).cards,
      today,
      dailyGoal: () => goalRef.current,
      setDailyGoal: (goal) => {
        updateSettings({ ...settingsRef.current, dailyGoal: goal });
        return true;
      },
      moveSet: (id, folderId) => {
        if (!exists(id)) return false;
        const moved = trackCreatedSet(id, 'folder');
        latest.current.moveSets([id], folderId);
        moved(folderId ?? null);
        return true;
      },
      createSet: async (cards, title, folderId) => {
        const markdown = notesFromCards(title || 'Imported cards', cards);
        const created = !recentRef.current.some((item) => item.sourceMarkdown === markdown);
        const setId = await latest.current.saveCards(cards, title, folderId);
        if (!setId) throw new Error('The set could not be made. The learner sees why on screen.');
        if (created) createdSnapshots.current.set(setId, { sourceMarkdown: markdown, folderId: folderId ?? null, progress: snapshotProgress(setId) });
        return { setId, created };
      },
      addCards: async (setId, cards) => {
        const added = trackCreatedSet(setId, 'edits');
        const edits = JSON.stringify(loadProgress(setId).edits);
        const result = await latest.current.addCardsToSet(setId, cards);
        if (!result) throw new Error(`No saved set has the id ${setId}.`);
        // An edit the learner made while the cards were being checked is theirs, not the AI's.
        if (JSON.stringify(result.before) === edits) added();
        return result;
      },
      createNotesSet: async (markdown, folderId, extras) => {
        const created = !recentRef.current.some((item) => item.sourceMarkdown === markdown);
        const setId = await latest.current.saveSet(markdown, folderId);
        if (!setId) throw new Error('Those notes could not be turned into a set. The learner sees why on screen.');
        const decoys = mergeDecoys(undefined, extras?.decoys);
        const topics = mergeTopics(undefined, extras?.topics);
        if (created && (decoys.length || topics.length))
          updateStoredProgress(setId, (p) => ({ ...p, edits: { ...p.edits, ...(decoys.length ? { decoys } : {}), ...(topics.length ? { topics } : {}) } }));
        if (created) createdSnapshots.current.set(setId, { sourceMarkdown: markdown, folderId: folderId ?? null, progress: snapshotProgress(setId) });
        return { setId, created };
      },
      undoCreate: (setId, sourceMarkdown) => {
        if (!isAsMade(setId) || createdSnapshots.current.get(setId)?.sourceMarkdown !== sourceMarkdown) return false;
        if (openSetIdRef.current === setId) latest.current.goTo('sets');
        createdSnapshots.current.delete(setId);
        latest.current.deleteSets([setId]);
        return true;
      },
      undoAdd: (setId, before, after) => {
        if (!exists(setId) || JSON.stringify(loadProgress(setId).edits) !== JSON.stringify(after)) return false;
        const undone = trackCreatedSet(setId, 'edits');
        updateStoredProgress(setId, (p) => ({ ...p, edits: before }));
        undone();
        if (openSetIdRef.current === setId) studyRef.current.reload();
        latest.current.showToast({ text: (before.added?.length ?? 0) === (after.added?.length ?? 0) ? 'Took those card changes back out.' : 'Took the added cards back out.' });
        return true;
      },
      trackCreatedSet: (setId) => trackCreatedSet(setId, 'starred'),
      applyRecent: updateRecent
    };
  }, []);
  /** Cards from AI, added to a set, which then opens in flashcards. */
  const addCardsAndStudy = (setId: string, cards: CardPair[]) => {
    void addCardsToSet(setId, cards).then(() => openRoute({ view: 'set', setId, mode: 'flashcards' }));
  };
  const assistantProps = {
    sets: withTrial(recent, showSet ? openSetId : null),
    contextSetId: showSet ? openSetId : null,
    ai: settings.ai,
    onAiChange: (ai: SettingsValue['ai']) => updateSettings({ ...settings, ai }),
    onManage: () => {
      setAskOpen(false);
      openSettings('ai');
    },
    onPrivacy: () => {
      setAskOpen(false);
      openSettings('about');
    },
    onCreateSet: (cards: CardPair[], title: string) =>
      void saveCards(cards, title).then((id) => {
        if (id) showToast({ text: `Saved ${cards.length} cards as a set in Study.` });
      }),
    onAddCards: (setId: string, cards: CardPair[]) => void addCardsToSet(setId, cards),
    onSaveNote: (markdown: string) => {
      const note = createNote({ body: markdown });
      showToast({ text: `Saved ${noteTitle(note)} to your notes.`, undo: () => noteStore.remove(note.id) });
    },
    onSaveQuiz: (made: { title: string; questions: QuizQuestion[] }) => {
      const quiz = createQuiz(made);
      if (quiz) showToast({ text: `Saved ${quiz.title}.`, undo: () => quizStore.remove(quiz.id) });
    },
    tools: assistantTools,
    confirmSaves: settings.confirmSaves,
    confirmReads: settings.confirmReads,
    request: askRequest
  };

  return { askAi, hasAi, assistantProps, addCardsAndStudy };
}

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dedupeCards, MAX_CARDS, type CardEdits, type StudyCard } from '../../core/facts';
import type { ManualOverrides } from '../../core/types';
import { scheduleReview, type ReviewItem, type ReviewOutcome } from '../../core/review';
import { ApiError, fetchCards, type StudySource } from '../api';
import { addCards, buildBackup, editCardProgress, fileStem, setBackupSizeProblem, toCsv, toTsv, undoDelete } from '../cardIO';
import { downloadTextFile } from '../exportAnki';
import { reconcileProgressCards, recordOutcomes, today } from '../progress';
import type { ExamSettings } from '../exam';
import { mediaAssetsForMarkdown, mediaIdsIn, restoreMediaAssets, sweepOrphanMediaSoon } from '../media';
import { addAttempt, loadProgress, updateStoredProgress, withGameBest, type SetProgress } from '../studyStore';
import { testOutcomes } from '../testOutcomes';
import NavIcon from './NavIcon';
import ProgressPanel from './ProgressPanel';
import type { OnAsk } from '../ai/ask';
import type { AiSettings } from '../ai/connections';
import { MODES, MODE_COLOR, modeLabel } from '../modeInfo';
import ModeTiles from './ModeTiles';
import { formatTenths, isScoredGame, type ScoredGameId, type StudyModeId } from '../modes';
import type { ModeCard } from '../games';

// The three original modes are screens of their own too; lazily loaded
// like Recall so a first visit to Home does not download every mode.
const Flashcards = lazy(() => import('./Flashcards'));
const Learn = lazy(() => import('./Learn'));
const Match = lazy(() => import('./Match'));
const SetCards = lazy(() => import('./SetCards'));
// Recall's Markdown/math renderer is large and this mode is opened rarely.
const Recall = lazy(() => import('./Recall'));
// Practice test is a whole screen of its own; loading it lazily like Recall
// keeps it out of the initial bundle (the budget has ~600 B of headroom).
const PracticeTest = lazy(() => import('./PracticeTest'));
// These games are boards of their own; lazily loaded like Recall and Practice
// test so they stay out of the initial bundle.
const Memory = lazy(() => import('./Memory'));
const Arcade = lazy(() => import('./Arcade'));
const Blocks = lazy(() => import('./Blocks'));
const Bonds = lazy(() => import('./Bonds'));
const Crossword = lazy(() => import('./Crossword'));
const Helix = lazy(() => import('./Helix'));
const TrueFalse = lazy(() => import('./TrueFalse'));
const Assemble = lazy(() => import('./Assemble'));
/** The newer games, all with the same props (gameShared.ts GameProps). */
const SCORED_GAME_SCREENS: Record<ScoredGameId, typeof Bonds> = { bonds: Bonds, crossword: Crossword, helix: Helix, truefalse: TrueFalse, assemble: Assemble };

/** A set's home (overview) or one of its study modes, each on its own page. */
export type Mode = 'overview' | StudyModeId;
export type { StudyModeId };
export { MODES, MODE_COLOR, modeLabel };

export type StudySetState = {
  setId: string | null;
  /** The notes plus the learner's card edits, sent with every study request. */
  source: StudySource | null;
  cards: StudyCard[] | null;
  cardsError: string | null;
  /** How many cards the notes produce when the 200-card cap trimmed them; absent or null when they fit. */
  totalCards?: number | null;
  progress: SetProgress;
  updateProgress: (change: (progress: SetProgress) => SetProgress) => void;
  /** Resolve this set's cards, waiting for the in-flight request if needed. */
  waitForCards: () => Promise<StudyCard[] | null>;
  /** Re-read progress written by another screen (review). */
  reload: () => void;
  /** Request the cards again; set only after a load that failed and may work on retry (#199). */
  retryCards?: () => void;
  /** A new cards request is in flight after a failed one. */
  cardsRetrying?: boolean;
};

/** A failure another try may fix: no answer, a server error, a timeout or rate limit. Not bad or oversize notes. */
const isTransient = (err: unknown) =>
  !(err instanceof ApiError) || err.status === undefined || err.status >= 500 || err.status === 408 || err.status === 429;

const hasEdits = (edits: CardEdits) => Boolean(edits.added?.length || edits.deleted?.length || Object.keys(edits.changed ?? {}).length);

/** The notice shown when saved card edits could not be applied; a clean load clears it (and only it). */
export const DROPPED_EDITS_NOTICE =
  "Some of your saved card edits couldn't be applied. The cards kept their original text, or a card you added is missing.";

/** The one line shown when the notes hold more cards than the cap kept; null when they fit. */
export function cardsTruncationNotice(shown: number, total: number | null | undefined): string | null {
  if (total === null || total === undefined || total <= shown) return null;
  return `Showing the first ${shown} of ${total} cards. Split the notes into smaller sets to study the rest.`;
}

/** Cards for the open notes (from the server) and this browser's progress on them. */
export function useStudySet(setId: string | null, sourceMarkdown: string | null, onCardsNotice?: (message: string | null) => void): StudySetState {
  const [cards, setCards] = useState<StudyCard[] | null>(null);
  const [cardsError, setCardsError] = useState<string | null>(null);
  const [totalCards, setTotalCards] = useState<number | null>(null);
  /** The last cards request failed in a way a retry may fix (#199). */
  const [cardsRetryable, setCardsRetryable] = useState(false);
  const [cardsAttempt, setCardsAttempt] = useState(0);
  const [cardsPending, setCardsPending] = useState(false);
  const cardsPendingRef = useRef(false);
  const [progress, setProgress] = useState<SetProgress>(() => loadProgress(setId ?? ''));
  const loadKey = `${setId ?? ''}\n${sourceMarkdown ?? ''}`;
  const [loadedFor, setLoadedFor] = useState(loadKey);
  if (loadedFor !== loadKey) {
    // A different set or edited notes: its progress and cards replace the old ones before anything renders.
    setLoadedFor(loadKey);
    setProgress(loadProgress(setId ?? ''));
    setCards(null);
    setCardsError(null);
    setTotalCards(null);
    setCardsRetryable(false);
    setCardsPending(false);
  }

  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const cardsErrorRef = useRef(cardsError);
  cardsErrorRef.current = cardsError;
  const cardsRequest = useRef<{ loadKey: string; promise: Promise<StudyCard[] | null> } | null>(null);

  const waitForCards = useCallback((): Promise<StudyCard[] | null> => {
    const request = cardsRequest.current;
    // After a failure, a retry in flight is the answer, not the empty list.
    if (cardsErrorRef.current !== null && cardsPendingRef.current && request?.loadKey === loadKey) return request.promise;
    if (cardsRef.current !== null || cardsErrorRef.current !== null) {
      return Promise.resolve(cardsRef.current);
    }
    return request?.loadKey === loadKey ? request.promise : Promise.resolve(null);
  }, [loadKey]);

  const editsKey = JSON.stringify(progress.edits);
  const source = useMemo<StudySource | null>(() => {
    if (!sourceMarkdown) return null;
    const edits = JSON.parse(editsKey) as CardEdits;
    return hasEdits(edits) ? { sourceMarkdown, edits } : { sourceMarkdown };
  }, [sourceMarkdown, editsKey]);

  const updateProgress = useCallback(
    (change: (progress: SetProgress) => SetProgress) => {
      if (setId) setProgress(updateStoredProgress(setId, change));
      else setProgress(change);
    },
    [setId]
  );
  const reload = useCallback(() => {
    if (setId) setProgress(loadProgress(setId));
  }, [setId]);

  useEffect(() => {
    if (!source || !setId) return;
    const controller = new AbortController();
    cardsPendingRef.current = true;
    setCardsPending(true);
    const request = fetchCards(source, controller.signal)
      .then(({ cards: next, droppedEdits, totalCards: fetchedTotal }) => {
        if (droppedEdits && (droppedEdits.changed > 0 || droppedEdits.added > 0)) {
          onCardsNotice?.(DROPPED_EDITS_NOTICE);
        } else {
          // A clean load clears the warning, so fixing the edit does not leave
          // a false alert on screen with no way to dismiss it.
          onCardsNotice?.(null);
        }
        if (controller.signal.aborted) return null;
        cardsPendingRef.current = false;
        setCardsPending(false);
        setCards(next);
        setTotalCards(fetchedTotal ?? null);
        setCardsError(null);
        setCardsRetryable(false);
        updateProgress((p) => reconcileProgressCards(p, next));
        return next;
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return null;
        cardsPendingRef.current = false;
        setCardsPending(false);
        setCards([]);
        setTotalCards(null);
        setCardsRetryable(isTransient(err));
        setCardsError(
          err instanceof ApiError && err.status === 422
            ? 'No cards could be made from these notes. Cards come from definitions ("X means Y", "X: Y", tables) and bold key terms. You can also add cards yourself or import them.'
            : err instanceof ApiError
              ? err.message
              : 'Could not load cards. Please try again.'
        );
        return null;
      });
    cardsRequest.current = { loadKey, promise: request };
    return () => {
      controller.abort();
      if (cardsRequest.current?.promise === request) cardsRequest.current = null;
    };
  }, [source, setId, loadKey, updateProgress, cardsAttempt]);

  const retry = useCallback(() => setCardsAttempt((n) => n + 1), []);
  const retryCards = cardsError !== null && cardsRetryable ? retry : undefined;
  const cardsRetrying = cardsError !== null && cardsPending;

  return { setId, source, cards, cardsError, totalCards, progress, updateProgress, waitForCards, reload, retryCards, cardsRetrying };
}

const toggle = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

type ModeProps = {
  mode: Exclude<StudyModeId, 'blanks'>;
  /** Open another of this set's modes (Recall hands its misses to flashcards). */
  onOpenMode?: (mode: StudyModeId) => void;
  title: string;
  difficulty: number;
  /** Hand-picked blanks, kept in a backup exported from the card list on this screen. */
  overrides?: ManualOverrides;
  study: StudySetState;
  /** Ask the learner's AI about a card or a miss; absent when no AI is connected. */
  onAsk?: OnAsk;
  /** AI connections, for Recall's optional accuracy check. */
  ai?: AiSettings;
};

function CardsLoading() {
  return (
    <section className="card sheet is-loading" aria-busy="true" aria-label="Loading cards">
      <div className="skeleton skeleton-title" />
      <div className="skeleton" />
      <div className="skeleton short" />
    </section>
  );
}

/** The set's cards, editable and sortable, with import, export and undo for deletes. */
export function SetCardList({
  title,
  difficulty,
  study,
  overrides,
  exam
}: {
  title: string;
  difficulty: number;
  study: StudySetState;
  overrides?: ManualOverrides;
  exam?: ExamSettings;
}) {
  const { cards, progress, updateProgress, source, setId } = study;
  const [undo, setUndo] = useState<{ card: StudyCard; before: CardEdits; media: Record<string, string> } | null>(null);
  const toggleStar = useCallback((id: string) => updateProgress((p) => ({ ...p, starred: toggle(p.starred, id) })), [updateProgress]);
  if (cards === null || !source) return null;
  return (
    <Suspense fallback={<CardsLoading />}>
      <SetCards
        cards={cards}
        starred={progress.starred}
        mastery={progress.mastery}
        onToggleStar={toggleStar}
        // The cards API takes at most MAX_CARDS cards and MAX_CARDS added rows.
        room={MAX_CARDS - Math.max(cards.length, progress.edits.added?.length ?? 0)}
        onEdit={(card, next) => {
          // A deleted or replaced card's picture may now be unreferenced; sweep
          // after saving, keeping the deleted card's payloads for Undo.
          if (!next) setUndo({ card, before: progress.edits, media: mediaAssetsForMarkdown([card.term, card.definition]) });
          updateProgress((p) => editCardProgress(p, card, next));
          // Only a saved set's edit reaches storage; an unsaved one still holds the card.
          if (setId) sweepOrphanMediaSoon(mediaIdsIn([card.term, card.definition]));
        }}
        onAdd={(pairs) => updateProgress((p) => ({ ...p, edits: addCards(p.edits, pairs) }))}
        onUndoDelete={
          undo
            ? () => {
                restoreMediaAssets(undo.media);
                updateProgress((p) => ({ ...p, edits: undoDelete(p.edits, undo.card, undo.before) }));
                setUndo(null);
              }
            : null
        }
        title={title}
        onExport={async (format) => {
          const stem = fileStem(title);
          const blocked = 'The browser blocked the download.';
          if (format === 'csv') return downloadTextFile(`${stem}.csv`, toCsv(cards)) ? null : blocked;
          if (format === 'tsv') return downloadTextFile(`${stem}.txt`, toTsv(cards)) ? null : blocked;
          if (format === 'apkg') {
            try {
              const { downloadApkg } = await import('../exportApkg');
              return (await downloadApkg(cards, { deckName: title || 'BlankLearn' })) ? null : blocked;
            } catch {
              return 'Could not build the Anki file. Please try again.';
            }
          }
          const backup = buildBackup({
            title,
            sourceMarkdown: source.sourceMarkdown,
            difficulty,
            edits: progress.edits,
            cards,
            overrides,
            progress,
            examDate: exam?.examDate,
            examCapacity: exam?.examCapacity,
            media: mediaAssetsForMarkdown(cards.flatMap((card) => [card.term, card.definition]))
          });
          const tooLarge = setBackupSizeProblem(backup);
          if (tooLarge) return tooLarge;
          return downloadTextFile(`${stem}.blanklearn.json`, backup) ? null : blocked;
        }}
      />
    </Suspense>
  );
}

/** Best free-recall score, as a percentage of the set's terms, from stored attempts. */
export function recallBest(progress: SetProgress): number | null {
  const scores = progress.attempts.filter((a) => a.mode === 'recall' && a.total > 0).map((a) => Math.round((a.correct / a.total) * 100));
  return scores.length ? Math.max(...scores) : null;
}

/** What the set home shows under each mode: where the learner stands in it. */
function modeStat(id: StudyModeId, study: StudySetState, blanks: { answered: number; total: number; score: string | null }): string | null {
  const { cards, progress } = study;
  const n = cards?.length ?? 0;
  switch (id) {
    case 'blanks':
      if (!blanks.total) return 'no blanks yet';
      return blanks.score ?? `${blanks.answered} of ${blanks.total} answered`;
    case 'flashcards':
      return n ? `${progress.known.filter((x) => cards?.some((c) => c.id === x)).length} of ${n} known` : null;
    case 'learn':
      return n ? `${Object.entries(progress.mastery).filter(([id, level]) => level === 3 && cards?.some((c) => c.id === id)).length} of ${n} mastered` : null;
    case 'test':
      return progress.testBest === null ? null : `best ${progress.testBest}%`;
    case 'match':
      return progress.matchBest === null ? null : `best ${formatTenths(progress.matchBest)}`;
    case 'memory':
      return progress.memoryBest == null ? null : `best ${formatTenths(progress.memoryBest)}`;
    case 'arcade':
      return progress.arcadeBest == null ? null : `best ${progress.arcadeBest}`;
    case 'blocks':
      return progress.blocksBest == null ? null : `best ${progress.blocksBest}`;
    case 'recall': {
      const best = recallBest(progress);
      return best === null ? null : `best ${best}%`;
    }
    default: {
      const best = progress.gameBest?.[id];
      return best === undefined ? null : `best ${best}`;
    }
  }
}

type HomeProps = {
  study: StudySetState;
  blanks: { answered: number; total: number; score: string | null };
  onOpen: (mode: StudyModeId) => void;
  onReview?: () => void;
  exam?: ExamSettings & { inheritedFrom?: string };
  onExamChange?: (change: { examDate?: string | null; examCapacity?: number | null }) => void;
  /**
   * Why the cards cannot run a mode yet (games.ts modeShortfall), null when
   * they can. Passed in by the set page rather than imported here: this file
   * loads with the first screen, and the game rules behind it should not.
   */
  shortfallOf?: (mode: StudyModeId, cards: readonly ModeCard[]) => string | null;
};

/** The set home: one button per study mode, then progress. The card list follows (SetCardList). */
export function ModeGrid({ study, blanks, onOpen, onReview, exam, onExamChange, shortfallOf }: HomeProps) {
  const { cards, cardsError, progress, totalCards } = study;
  const noCards = cards !== null && (cardsError !== null || cards.length === 0);
  const truncationNotice = cards ? cardsTruncationNotice(cards.length, totalCards) : null;
  return (
    <>
      {truncationNotice && (
        <p className="meta" role="status">
          {truncationNotice}
        </p>
      )}
      {(['study', 'game'] as const).map((kind) => (
        <section key={kind} className="mode-group" aria-labelledby={`mode-group-${kind}`}>
          <h2 className="mode-group-title" id={`mode-group-${kind}`}>
            {kind === 'study' ? 'Study' : 'Games'}
          </h2>
          <ModeTiles
            kind={kind}
            onOpen={onOpen}
            stateOf={(id) => ({
              shortfall: cards && shortfallOf ? shortfallOf(id, cards) : null,
              blurb: id !== 'blanks' && noCards ? 'Needs cards first.' : undefined,
              stat: id === 'blanks' || cards ? modeStat(id, study, blanks) : null
            })}
          />
        </section>
      ))}
      {cards && cards.length > 0 && (
        <ProgressPanel progress={progress} cards={cards} day={today()} onReview={onReview} exam={exam} onExamChange={onExamChange} />
      )}
    </>
  );
}

/** The study screen for one card-based mode. */
export function StudyMode({ mode, title, difficulty, study, onAsk, ai, onOpenMode, overrides }: ModeProps) {
  const { cards, cardsError, progress, updateProgress, source } = study;
  /** Recall's "study them as flashcards": the cards left out, for this flashcards visit only. */
  const [flashFocus, setFlashFocus] = useState<string[] | null>(null);
  useEffect(() => {
    if (mode !== 'flashcards') setFlashFocus(null);
  }, [mode]);
  const toggleStar = useCallback((id: string) => updateProgress((p) => ({ ...p, starred: toggle(p.starred, id) })), [updateProgress]);
  /** Record an answer. With `before` (Learn's “I was right” override), replace from it instead of stacking on the first answer. */
  const answered = useCallback(
    (id: string, outcome: ReviewOutcome, before?: ReviewItem | null) =>
      updateProgress((p) =>
        before === undefined
          ? recordOutcomes(p, [[id, outcome]], today())
          : { ...p, review: { ...p.review, [id]: scheduleReview(before ?? undefined, outcome, today()) } }
      ),
    [updateProgress]
  );
  /** Each card's schedule before its latest flashcard sort, so Undo can put it back exactly. */
  const reviewBeforeSort = useRef(new Map<string, ReviewItem | undefined>());
  /** Set by the cards Retry button: when the retry lands, focus would fall to the page body. */
  const retryFocus = useRef(false);
  const hadCardsError = useRef(false);
  useEffect(() => {
    if (retryFocus.current && hadCardsError.current && !cardsError && cards) {
      retryFocus.current = false;
      document.getElementById('document-panel')?.focus();
    }
    hadCardsError.current = cardsError !== null;
  }, [cardsError, cards]);
  const sorted = useCallback(
    (id: string, pile: 'known' | 'learning' | null, rating?: 1 | 2 | 3 | 4) => {
      // Read and clear the saved schedule outside the updater, so a re-run updater cannot lose it.
      const before = pile ? undefined : reviewBeforeSort.current.get(id);
      const hadBefore = !pile && reviewBeforeSort.current.has(id);
      updateProgress((p) => {
        const piles = {
          ...p,
          known: pile === 'known' ? [...p.known.filter((x) => x !== id), id] : p.known.filter((x) => x !== id),
          learning: pile === 'learning' ? [...p.learning.filter((x) => x !== id), id] : p.learning.filter((x) => x !== id)
        };
        if (!pile) {
          if (!hadBefore) return piles;
          const review = { ...piles.review };
          if (before) review[id] = before;
          else delete review[id];
          return { ...piles, review };
        }
        reviewBeforeSort.current.set(id, p.review[id]);
        const outcome: ReviewOutcome =
          rating === 1
            ? 'self-again'
            : rating === 2
              ? 'self-hard'
              : rating === 3
                ? 'self-good'
                : rating === 4
                  ? 'self-easy'
                  : pile === 'known'
                    ? 'self-known'
                    : 'self-learning';
        return recordOutcomes(piles, [[id, outcome]], today());
      });
      if (hadBefore) reviewBeforeSort.current.delete(id);
    },
    [updateProgress]
  );

  if (cards === null || !source) return <CardsLoading />;

  if (cardsError && study.retryCards) {
    const retrying = study.cardsRetrying;
    return (
      <>
        <section className="card sheet no-blanks" role="alert">
          <h3 className="card-title">Couldn't load cards.</h3>
          <p>{cardsError}</p>
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              if (retrying) return;
              retryFocus.current = true;
              study.retryCards?.();
            }}
            aria-disabled={retrying}
          >
            {retrying ? 'Retrying…' : 'Retry'}
          </button>
        </section>
        <SetCardList title={title} difficulty={difficulty} study={study} overrides={overrides} />
      </>
    );
  }

  if (cardsError || cards.length === 0) {
    return (
      <>
        <section className="card sheet no-blanks" role="status">
          <h3 className="card-title">No cards yet</h3>
          <p>{cardsError ?? 'No cards could be made from these notes.'}</p>
        </section>
        <SetCardList title={title} difficulty={difficulty} study={study} overrides={overrides} />
      </>
    );
  }

  if (mode === 'flashcards') {
    return (
      <Suspense fallback={<CardsLoading />}>
        <Flashcards
          cards={cards}
          totalCards={study.totalCards}
          starred={progress.starred}
          known={progress.known}
          learning={progress.learning}
          onToggleStar={toggleStar}
          onSort={sorted}
          onRestart={(keepKnown, keepLearning) => updateProgress((p) => ({ ...p, known: keepKnown, learning: keepLearning }))}
          onAsk={onAsk}
          order={progress.flashcardOrder ?? null}
          savedTermFirst={progress.termFirst ?? true}
          savedStarredOnly={progress.starredOnly ?? false}
          onTermFirstChange={(value) => updateProgress((p) => ({ ...p, termFirst: value }))}
          onStarredOnlyChange={(value) => updateProgress((p) => ({ ...p, starredOnly: value }))}
          onOrderChange={(order) => updateProgress((p) => ({ ...p, flashcardOrder: order }))}
          focus={flashFocus}
          onClearFocus={() => setFlashFocus(null)}
        />
      </Suspense>
    );
  }
  if (mode === 'learn') {
    return (
      <Suspense fallback={<CardsLoading />}>
        <Learn
          source={source}
          cards={cards}
          mastery={progress.mastery}
          review={progress.review}
          onMastery={(mastery) => updateProgress((p) => ({ ...p, mastery }))}
          onAnswered={answered}
          onRoundDone={(round) => updateProgress((p) => addAttempt(p, { at: Date.now(), mode: 'learn', ...round }))}
          onAsk={onAsk}
        />
      </Suspense>
    );
  }
  if (mode === 'test') {
    return (
      <Suspense fallback={<CardsLoading />}>
      <PracticeTest
        title={title}
        source={source}
        cardCount={cards.length}
        matchingCues={dedupeCards(cards).length}
        onAsk={onAsk}
        draft={progress.testDraft ?? null}
        onDraftChange={(draft) => updateProgress((p) => ({ ...p, testDraft: draft }))}
        onGraded={(result, retake) => {
          const { outcomes, missed } = testOutcomes(result);
          updateProgress((p) => {
            const percent = result.total ? Math.round((result.correct / result.total) * 100) : 0;
            const best = retake ? p.testBest : Math.max(p.testBest ?? 0, percent);
            const withAttempt = addAttempt({ ...p, testBest: best }, { at: Date.now(), mode: 'test', correct: result.correct, total: result.total, missed });
            return recordOutcomes(withAttempt, outcomes, today());
          });
        }}
      />
      </Suspense>
    );
  }
  if (mode === 'recall') {
    return (
      <Suspense fallback={<CardsLoading />}>
        <Recall
          title={title}
          notes={source.sourceMarkdown}
          cards={cards}
          best={recallBest(progress)}
          ai={ai}
          draft={progress.recallDraft ?? null}
          onDraftChange={(draft) => updateProgress((p) => ({ ...p, recallDraft: draft }))}
          onChecked={({ recalled, missed }, check) =>
            updateProgress((p) => {
              const withAttempt = addAttempt(p, { at: Date.now(), mode: 'recall', correct: recalled.length, total: recalled.length + missed.length, missed, check });
              const outcomes = [...recalled.map((id) => [id, 'self-known'] as [string, ReviewOutcome]), ...missed.map((id) => [id, 'self-learning'] as [string, ReviewOutcome])];
              return recordOutcomes(withAttempt, outcomes, today());
            })
          }
          onStudyMissed={(ids) => {
            // A flashcards pass over only the cards left out: they go back to
            // unsorted, and every other card's pile stays as it was (marking
            // them known would credit cards from parts never recalled).
            const left = new Set(ids);
            updateProgress((p) => ({ ...p, known: p.known.filter((id) => !left.has(id)), learning: p.learning.filter((id) => !left.has(id)) }));
            setFlashFocus(ids);
            onOpenMode?.('flashcards');
          }}
        />
      </Suspense>
    );
  }
  if (mode === 'arcade') {
    return (
      <Suspense fallback={<CardsLoading />}>
        <Arcade
          cards={cards}
          best={progress.arcadeBest ?? null}
          onAnswered={(id, outcome) => answered(id, outcome)}
          onFinish={(score) => updateProgress((p) => ({ ...p, arcadeBest: Math.max(p.arcadeBest ?? 0, score) }))}
          onRoundDone={(round) => updateProgress((p) => addAttempt(p, { at: Date.now(), mode: 'arcade', ...round }))}
        />
      </Suspense>
    );
  }
  if (mode === 'blocks') {
    return (
      <Suspense fallback={<CardsLoading />}>
        <Blocks
          cards={cards}
          best={progress.blocksBest ?? null}
          onAnswered={(id, outcome) => answered(id, outcome)}
          onFinish={(score) => updateProgress((p) => ({ ...p, blocksBest: Math.max(p.blocksBest ?? 0, score) }))}
          onRoundDone={(round) => updateProgress((p) => addAttempt(p, { at: Date.now(), mode: 'blocks', ...round }))}
        />
      </Suspense>
    );
  }
  if (isScoredGame(mode)) {
    const Game = SCORED_GAME_SCREENS[mode];
    return (
      <Suspense fallback={<CardsLoading />}>
        <Game
          cards={cards}
          best={progress.gameBest?.[mode] ?? null}
          onAnswered={(id, outcome) => answered(id, outcome)}
          onFinish={(score) => updateProgress((p) => withGameBest(p, mode, score))}
          onRoundDone={(round) => updateProgress((p) => addAttempt(p, { at: Date.now(), mode, ...round }))}
        />
      </Suspense>
    );
  }
  if (mode === 'memory') {
    return (
      <Suspense fallback={<CardsLoading />}>
        <Memory
          cards={cards}
          best={progress.memoryBest ?? null}
          onFinish={(tenths) => updateProgress((p) => ({ ...p, memoryBest: p.memoryBest == null ? tenths : Math.min(p.memoryBest, tenths) }))}
        />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={<CardsLoading />}>
      <Match
        cards={cards}
        best={progress.matchBest}
        onFinish={(tenths) => updateProgress((p) => ({ ...p, matchBest: p.matchBest === null ? tenths : Math.min(p.matchBest, tenths) }))}
      />
    </Suspense>
  );
}

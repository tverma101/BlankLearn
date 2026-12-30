import { createPortal } from 'react-dom';
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { dedupeCards, MAX_CARDS, type CardEdits, type StudyCard } from '../../core/facts';
import type { ManualOverrides } from '../../core/types';
import { scheduleReview, type ReviewItem, type ReviewOutcome } from '../../core/review';
import { addCards, buildBackup, editCardProgress, fileStem, setBackupSizeProblem, toCsv, toTsv, undoDelete } from '../cardNotes';
import { recordOutcomes, today } from '../progress';
import type { ExamSettings } from '../exam';
import { mediaAssetsForMarkdown, mediaIdsIn, restoreMediaAssets, sweepOrphanMediaSoon } from '../media';
import { addAttempt, withGameBest, withPlayed, type SetProgress } from '../studyStore';
import { testOutcomes } from '../testOutcomes';
import { cardsTruncationNotice, type StudySetState } from '../useStudySet';
import NavIcon from './NavIcon';
import { MoreMenu, type MenuGroup } from './PopMenu';
import type { OnAsk } from '../ai/ask';
import type { AiSettings } from '../ai/connections';
import { GAME_MODE_IDS, isScoredGame, type ScoredGameId, type StudyModeId } from '../modes';
import { lazyScreen } from '../lazyScreen';
import { MODE_SCREENS, SET_PARTS } from '../modeScreens';

const Flashcards = lazyScreen(MODE_SCREENS.flashcards);
const Learn = lazyScreen(MODE_SCREENS.learn);
const MatchGame = lazyScreen(MODE_SCREENS.match);
const Recall = lazyScreen(MODE_SCREENS.recall);
const PracticeTest = lazyScreen(MODE_SCREENS.test);
const Crossword = lazyScreen(MODE_SCREENS.crossword);
const TrueFalse = lazyScreen(MODE_SCREENS.truefalse);
const Assemble = lazyScreen(MODE_SCREENS.assemble);
const Sort = lazyScreen(MODE_SCREENS.sort);
const SetCards = lazyScreen(SET_PARTS.cards);
const GameMessage = lazy(() => import('./GameFrame').then((module) => ({ default: module.GameMessage })));
/** The newer games, all with the same props (gameShared.ts GameProps). */
const SCORED_GAME_SCREENS: Record<ScoredGameId, typeof Crossword> = { crossword: Crossword, truefalse: TrueFalse, assemble: Assemble, sort: Sort };

/** A set's own page (overview) or one of its study modes, each on its own page. */
export type Mode = 'overview' | StudyModeId;
export type { StudyModeId };

const toggle = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

type ModeProps = {
  mode: Exclude<StudyModeId, 'blanks'>;
  /** Open another of this set's modes (Recall hands its misses to flashcards). */
  onOpenMode?: (mode: StudyModeId) => void;
  /** Back to the Study page: a game's Exit and Done. */
  onExit?: () => void;
  title: string;
  difficulty: number;
  /** Hand-picked blanks, kept in a backup exported from the card list on this screen. */
  overrides?: ManualOverrides;
  study: StudySetState;
  /** Ask the learner's AI about a card or a miss; absent when no AI is connected. */
  onAsk?: OnAsk;
  /** Have the AI give this set's cards topics, for Sort. */
  onAskTopics?: () => void;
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

/** Ask for the cards again; when they come, the Retry button goes, and focus moves to the page instead of being lost. */
export function useCardsRetry({ cards, cardsError, retryCards }: StudySetState): () => void {
  const pressed = useRef(false);
  const failed = useRef(false);
  useEffect(() => {
    if (pressed.current && failed.current && !cardsError && cards) {
      pressed.current = false;
      document.getElementById('document-panel')?.focus();
    }
    failed.current = cardsError !== null;
  }, [cardsError, cards]);
  return () => {
    pressed.current = true;
    retryCards?.();
  };
}

/** Why a set has no cards to show, with Retry when asking again could help. */
export function CardsProblem({ study, onRetry }: { study: StudySetState; onRetry: () => void }) {
  const { cardsError, retryCards, cardsRetrying: retrying } = study;
  if (!retryCards) {
    return (
      <section className="card sheet no-blanks" role="status">
        <h3 className="card-title">No cards yet</h3>
        <p>{cardsError ?? 'No cards could be made from these notes.'}</p>
      </section>
    );
  }
  return (
    <section className="card sheet no-blanks" role="alert">
      <h3 className="card-title">Couldn't load cards.</h3>
      <p>{cardsError}</p>
      <button type="button" className="btn btn-outline" onClick={() => !retrying && onRetry()} aria-disabled={retrying}>
        {retrying ? 'Retrying…' : 'Retry'}
      </button>
    </section>
  );
}

/** The set's cards, editable and sortable, with import, export and undo for deletes. */
export function SetCardList({
  title,
  difficulty,
  study,
  overrides,
  exam,
  tools,
  menu
}: {
  title: string;
  difficulty: number;
  study: StudySetState;
  overrides?: ManualOverrides;
  exam?: ExamSettings;
  tools?: HTMLElement | null;
  menu?: () => MenuGroup[];
}) {
  const { cards, progress, updateProgress, source, setId } = study;
  const [undo, setUndo] = useState<{ card: StudyCard; before: CardEdits; media: Record<string, string> } | null>(null);
  const toggleStar = useCallback((id: string) => updateProgress((p) => ({ ...p, starred: toggle(p.starred, id) })), [updateProgress]);
  // One ⋯ menu for the set and its cards, so the set's own actions (Edit notes,
  // Share link…) are there while the cards load, and an open menu stays open
  // when they arrive. The card list adds its groups and its Add card button.
  const cardGroups = useRef<(() => MenuGroup[]) | null>(null);
  // Redraws the menu once the card list has added its groups, or taken them away.
  const [, setHasCardGroups] = useState(false);
  const registerCardGroups = useCallback((groups: (() => MenuGroup[]) | null) => {
    cardGroups.current = groups;
    setHasCardGroups(groups !== null);
  }, []);
  const [addSlot, setAddSlot] = useState<HTMLElement | null>(null);
  const shared = tools && menu ? tools : null;
  const toolbar =
    shared && menu
      ? createPortal(
          <>
            <span style={{ display: 'contents' }} ref={setAddSlot} />
            <MoreMenu title={title || 'these cards'} groups={() => [...menu(), ...(cardGroups.current?.() ?? [])]} />
          </>,
          shared
        )
      : null;
  const loaded = cards !== null && !!source;
  return (
    <>
      {toolbar}
      {loaded && (
        <SetCardTiles title={title} difficulty={difficulty} study={study} overrides={overrides} exam={exam} tools={tools} menu={menu} undo={undo} setUndo={setUndo} toggleStar={toggleStar} shared={!!shared} addSlot={addSlot} registerCardGroups={registerCardGroups} />
      )}
    </>
  );
}

function SetCardTiles({
  title,
  difficulty,
  study,
  overrides,
  exam,
  tools,
  menu,
  undo,
  setUndo,
  toggleStar,
  shared,
  addSlot,
  registerCardGroups
}: {
  title: string;
  difficulty: number;
  study: StudySetState;
  overrides?: ManualOverrides;
  exam?: ExamSettings;
  tools?: HTMLElement | null;
  menu?: () => MenuGroup[];
  undo: { card: StudyCard; before: CardEdits; media: Record<string, string> } | null;
  setUndo: (undo: { card: StudyCard; before: CardEdits; media: Record<string, string> } | null) => void;
  toggleStar: (id: string) => void;
  shared: boolean;
  addSlot: HTMLElement | null;
  registerCardGroups: (groups: (() => MenuGroup[]) | null) => void;
}) {
  const { progress, updateProgress, setId } = study;
  // Only rendered once both are there (SetCardList).
  const cards = study.cards as StudyCard[];
  const source = study.source as NonNullable<StudySetState['source']>;
  const truncationNotice = cardsTruncationNotice(cards.length, study.totalCards);
  return (
    <Suspense fallback={<CardsLoading />}>
      {truncationNotice && (
        <p className="meta" role="status">
          {truncationNotice}
        </p>
      )}
      <SetCards
        cards={cards}
        starred={progress.starred}
        mastery={progress.mastery}
        tools={tools}
        explained={study.cardsError !== null}
        menu={shared ? undefined : menu}
        addTo={addSlot}
        onMenu={shared ? registerCardGroups : undefined}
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
          const { downloadTextFile } = await import('../exportAnki');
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
            media: mediaAssetsForMarkdown([source.sourceMarkdown, ...cards.flatMap((card) => [card.term, card.definition])])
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

/** The study screen for one card-based mode. */
export function StudyMode({ mode, title, difficulty, study, onAsk, onAskTopics, ai, onOpenMode, onExit, overrides }: ModeProps) {
  const { cards, cardsError, progress, updateProgress, source } = study;
  const retryCards = useCardsRetry(study);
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
        return recordOutcomes(withPlayed(piles, 'flashcards'), [[id, outcome]], today());
      });
      if (hadBefore) reviewBeforeSort.current.delete(id);
    },
    [updateProgress]
  );

  /** A mode keeps its own screen while its cards load, or when they cannot. */
  const loading = (
    <GameMessage game={mode} onBack={onExit}>
      <CardsLoading />
    </GameMessage>
  );
  if (cards === null || !source) return loading;

  /** Without cards to study, a study mode offers the list to add some to; a game only says why. */
  const withCardList = (problem: ReactNode) => (
    <GameMessage game={mode} onBack={onExit}>
      {problem}
      {!GAME_MODE_IDS.includes(mode) && <SetCardList title={title} difficulty={difficulty} study={study} overrides={overrides} />}
    </GameMessage>
  );

  if (cardsError || cards.length === 0) return withCardList(<CardsProblem study={study} onRetry={retryCards} />);

  if (mode === 'flashcards') {
    return (
      <Suspense fallback={loading}>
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
          onExit={onExit}
        />
      </Suspense>
    );
  }
  if (mode === 'learn') {
    return (
      <Suspense fallback={loading}>
        <Learn
          source={source}
          cards={cards}
          mastery={progress.mastery}
          review={progress.review}
          onMastery={(mastery) => updateProgress((p) => ({ ...p, mastery }))}
          onAnswered={answered}
          onRoundDone={(round) => updateProgress((p) => addAttempt(p, { at: Date.now(), mode: 'learn', ...round }))}
          onAsk={onAsk}
          onExit={onExit}
        />
      </Suspense>
    );
  }
  if (mode === 'test') {
    return (
      <Suspense fallback={loading}>
      <PracticeTest
        title={title}
        source={source}
        cardCount={cards.length}
        cards={cards}
        matchingCues={dedupeCards(cards).length}
        onAsk={onAsk}
        draft={progress.testDraft ?? null}
        best={progress.testBest}
        onExit={onExit}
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
      <Suspense fallback={loading}>
        <Recall
          title={title}
          notes={source.sourceMarkdown}
          cards={cards}
          best={recallBest(progress)}
          ai={ai}
          draft={progress.recallDraft ?? null}
          onExit={onExit}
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
  if (isScoredGame(mode)) {
    const Game = SCORED_GAME_SCREENS[mode];
    return (
      <Suspense fallback={loading}>
        <Game
          cards={cards}
          notes={source.sourceMarkdown}
          onTopics={(topics) =>
            updateProgress((p) => {
              const { topics: _before, ...edits } = p.edits;
              return { ...p, edits: topics.length ? { ...edits, topics } : edits };
            })
          }
          onAskTopics={onAskTopics}
          best={progress.gameBest?.[mode] ?? null}
          onAnswered={(id, outcome) => answered(id, outcome)}
          onFinish={(score) => updateProgress((p) => withGameBest(p, mode, score))}
          onRoundDone={(round) => updateProgress((p) => addAttempt(p, { at: Date.now(), mode, ...round }))}
          onExit={onExit}
        />
      </Suspense>
    );
  }
  return (
    <Suspense fallback={loading}>
      <MatchGame
        cards={cards}
        best={progress.matchBest}
        bestFaceDown={progress.memoryBest ?? null}
        onPlayed={() => updateProgress((p) => withPlayed(p, 'match'))}
        onFinish={(tenths, faceDown) =>
          updateProgress((p) =>
            faceDown
              ? { ...p, memoryBest: p.memoryBest == null ? tenths : Math.min(p.memoryBest, tenths) }
              : { ...p, matchBest: p.matchBest === null ? tenths : Math.min(p.matchBest, tenths) }
          )
        }
        onExit={onExit}
      />
    </Suspense>
  );
}

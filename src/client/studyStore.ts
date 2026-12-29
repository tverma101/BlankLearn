import { clientStorage } from './clientStorage';
import type { CardEdits } from '../core/facts';
import { decoysOf } from '../core/card-decoys';
import { topicsOf } from '../core/card-topics';
import { hydrateReviewItem, type ReviewItem } from '../core/review';
import type { LearnState, QuestionType, TestAnswer, TestPaper } from '../core/study';
import type { TestRequest } from './api';
import { forgetWrite, persist, unsavedValue } from './saveHealth';
import { parseQuestions } from './quizzes';
import { MAX_QUIZ_SOURCES } from '../core/quiz-cards';
import { SCORED_GAMES, type ScoredGameId } from './modes';

/** An unfinished practice test: the exact request and paper, plus typed answers. Holds no answer key. */
export type TestDraft = { request: TestRequest; paper: TestPaper; answers: Record<string, TestAnswer> };
export type RecallPhase = 'pick' | 'read' | 'copy' | 'write' | 'checked' | 'review';
/**
 * Where a recall sitting was left: the picked part, what was written, and
 * the step. `checks` and `recalled` carry the sitting's round with it, so
 * resuming a later round is not recorded as a fresh first try.
 */
export type RecallDraft = {
  sectionTitle: string | null;
  /** 1-based line of the picked section's heading, so a repeated heading still resumes the right part. */
  sectionStartLine?: number;
  text: string;
  phase: RecallPhase;
  checks?: number;
  recalled?: string[];
};

/** Retired games: their past sittings stay in the history with their names. */
export type RetiredGameId = 'arcade' | 'blocks' | 'bonds' | 'helix';
export type AttemptMode = 'notes' | 'learn' | 'test' | 'review' | 'recall' | RetiredGameId | ScoredGameId;
/** How a recall attempt was checked: deterministically, or with the learner's own AI. */
export type AttemptCheck = 'local' | 'ai';
/** One graded sitting. Missed holds card ids only, never answer text. */
export type Attempt = { at: number; mode: AttemptMode; correct: number; total: number; missed: string[]; check?: AttemptCheck };
export const MAX_ATTEMPTS = 60;

/** Modes that finish without a score out of a total, so `attempts` never hears of them. */
export const UNGRADED_MODES = ['flashcards', 'match'] as const;
export type Played = Partial<Record<(typeof UNGRADED_MODES)[number], number>>;

/** Per-set study progress, kept in this browser only. Keyed by the notes' hash. */
export type SetProgress = {
  starred: string[];
  /** Flashcards sorted into "know" / "still learning" this pass. */
  known: string[];
  learning: string[];
  mastery: LearnState['mastery'];
  testBest: number | null;
  /** Fastest match game, in tenths of a second. */
  matchBest: number | null;
  /** Best arcade score. Optional so older stored progress keeps its exact shape. */
  arcadeBest?: number | null;
  /** Best blocks score. */
  blocksBest?: number | null;
  /** Best memory game time, in tenths of a second. Optional so older stored progress keeps its exact shape. */
  memoryBest?: number | null;
  /** Best score per newer game (Crossword, …); a bigger score wins. Absent until one is played. */
  gameBest?: Partial<Record<ScoredGameId, number>>;
  /** When the modes that keep no graded sitting were last played, for the Study page's list. Absent until one is. */
  played?: Played;
  /** Number of cards when last opened, for the library's progress line. */
  cardCount: number | null;
  /** The learner's own card edits (PRD-10). Text the learner typed, like the notes. */
  edits: CardEdits;
  /** Spaced review state per card (PRD-3). */
  review: Record<string, ReviewItem>;
  /** Graded sittings, newest last (PRD-4). */
  attempts: Attempt[];
  /** Unfinished practice test, restored when the mode is opened again (#208). */
  testDraft?: TestDraft | null;
  /** Unfinished recall sitting (#218). */
  recallDraft?: RecallDraft | null;
  /** Shuffled flashcards ranks per card (#222); null for note order. */
  flashcardOrder?: Record<string, number> | null;
  /** Per-set flashcard presentation and filtering preferences. */
  termFirst?: boolean;
  starredOnly?: boolean;
};

const FLASH_FLAGS = ['termFirst', 'starredOnly'] as const;
const PREFIX = 'blanklearn:set:v1:';
const EMPTY: SetProgress = { starred: [], known: [], learning: [], mastery: {}, testBest: null, matchBest: null, cardCount: null, edits: {}, review: {}, attempts: [] };

function masteryOf(value: unknown): LearnState['mastery'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        (entry): entry is [string, 0 | 1 | 2 | 3] => /^card_[0-9a-f]{16}$/.test(entry[0]) && [0, 1, 2, 3].includes(entry[1] as number)
      )
      .slice(0, 1000)
  );
}

const CARD_ID = /^card_[0-9a-f]{16}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length <= 2_000 && [...v].length <= 1_000;
const isPair = (v: unknown): v is { term: string; definition: string } => isRecord(v) && isText(v.term) && isText(v.definition);

function editsOf(value: unknown): CardEdits {
  if (!isRecord(value)) return {};
  const out: CardEdits = {};
  if (isRecord(value.changed)) {
    out.changed = Object.fromEntries(
      Object.entries(value.changed)
        .filter(([id, v]) => CARD_ID.test(id) && isPair(v))
        .slice(0, 1000)
        .map(([id, v]) => [id, { term: (v as { term: string }).term, definition: (v as { definition: string }).definition }])
    );
  }
  if (Array.isArray(value.deleted)) out.deleted = value.deleted.filter((id): id is string => typeof id === 'string' && CARD_ID.test(id)).slice(0, 1000);
  if (Array.isArray(value.added)) out.added = value.added.filter(isPair).map((v) => ({ term: v.term, definition: v.definition })).slice(0, 200);
  const decoys = decoysOf(value.decoys);
  if (decoys.length) out.decoys = decoys;
  const topics = topicsOf(value.topics);
  if (topics.length) out.topics = topics;
  return out;
}

function reviewOf(value: unknown): Record<string, ReviewItem> {
  if (!isRecord(value)) return {};
  const ok = (v: unknown): v is ReviewItem =>
    isRecord(v) &&
    [1, 2, 3, 4, 5].includes(v.box as number) &&
    Number.isInteger(v.due) &&
    Number.isInteger(v.seen) &&
    Number.isInteger(v.misses);
  const out: Record<string, ReviewItem> = {};
  for (const [id, v] of Object.entries(value)) {
    if (!CARD_ID.test(id) || !ok(v)) continue;
    const item: ReviewItem = { box: v.box, due: v.due, seen: v.seen, misses: v.misses, fsrs: v.fsrs };
    out[id] = hydrateReviewItem(item);
    if (Object.keys(out).length >= 1000) break;
  }
  return out;
}

function attemptsOf(value: unknown): Attempt[] {
  if (!Array.isArray(value)) return [];
  const modes: AttemptMode[] = ['notes', 'learn', 'test', 'review', 'recall', 'arcade', 'blocks', 'bonds', 'helix', ...SCORED_GAMES];
  return value
    .filter(
      (a): a is Attempt =>
        isRecord(a) &&
        typeof a.at === 'number' &&
        modes.includes(a.mode as AttemptMode) &&
        Number.isInteger(a.correct) &&
        Number.isInteger(a.total) &&
        (a.total as number) > 0 &&
        (a.correct as number) >= 0 &&
        (a.correct as number) <= (a.total as number) &&
        Array.isArray(a.missed)
    )
    .map((a) => ({
      at: a.at,
      mode: a.mode,
      correct: a.correct,
      total: a.total,
      ...(a.check === 'local' || a.check === 'ai' ? { check: a.check } : {}),
      missed: a.missed.filter((id): id is string => typeof id === 'string' && CARD_ID.test(id)).slice(0, 200)
    }))
    .slice(-MAX_ATTEMPTS);
}

function testDraftOf(value: unknown): TestDraft | null {
  if (!isRecord(value) || !isRecord(value.request) || !isRecord(value.paper) || !isRecord(value.answers)) return null;
  const { request, paper } = value;
  const types: QuestionType[] = ['written', 'choice', 'true-false', 'matching'];
  const sides = ['term', 'definition'];
  const isStr = (v: unknown): v is string => typeof v === 'string' && v.length <= 100_000;
  const isStrList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.length <= 500 && v.every(isStr);
  // Rebuild every question with only the public fields its type renders, so a
  // crafted or restored draft can neither crash the paper nor smuggle an
  // answer key (`key`, `expected`, `cards`) into state or backups.
  const questionOf = (q: unknown): TestPaper['questions'][number] | null => {
    if (!isRecord(q) || typeof q.id !== 'string' || !q.id || !sides.includes(q.answerSide as string)) return null;
    const base = { id: q.id, answerSide: q.answerSide as 'term' | 'definition' };
    if (q.type === 'written') return isStr(q.prompt) ? { ...base, type: 'written', prompt: q.prompt } : null;
    if (q.type === 'choice') return isStr(q.prompt) && isStrList(q.options) ? { ...base, type: 'choice', prompt: q.prompt, options: [...q.options] } : null;
    if (q.type === 'true-false')
      return isStr(q.prompt) && isStr(q.shown) ? { ...base, type: 'true-false', prompt: q.prompt, shown: q.shown } : null;
    if (q.type === 'matching')
      return isStrList(q.prompts) && isStrList(q.options) ? { ...base, type: 'matching', prompts: [...q.prompts], options: [...q.options] } : null;
    return null;
  };
  if (
    typeof request.sourceMarkdown !== 'string' ||
    typeof request.seed !== 'string' ||
    !isRecord(request.config) ||
    !Number.isInteger(request.config.count) ||
    (request.config.count as number) < 1 ||
    !Array.isArray(request.config.types) ||
    !request.config.types.every((t) => types.includes(t as QuestionType)) ||
    !['term', 'definition', 'both'].includes(request.config.answerWith as string) ||
    (request.cardIds !== undefined &&
      (!Array.isArray(request.cardIds) || !request.cardIds.every((id) => typeof id === 'string' && CARD_ID.test(id)))) ||
    typeof paper.testId !== 'string' ||
    !Array.isArray(paper.questions) ||
    paper.questions.length > 200
  ) {
    return null;
  }
  const questions = paper.questions.map(questionOf);
  if (questions.some((q) => q === null)) return null;
  const warnings: TestPaper['warnings'] = (Array.isArray(paper.warnings) ? paper.warnings : []).flatMap((w) =>
    isRecord(w) && (w.code === 'MATCHING_UNAVAILABLE' || w.code === 'MATCHING_SHORTFALL') && isStr(w.message)
      ? [{ code: w.code, message: w.message }]
      : []
  );
  const answers: Record<string, TestAnswer> = {};
  for (const [id, a] of Object.entries(value.answers).slice(0, 500)) {
    if (typeof a === 'string' || typeof a === 'boolean' || a === null) answers[id] = a;
    else if (typeof a === 'number' && Number.isFinite(a)) answers[id] = a;
    else if (Array.isArray(a) && a.every((n) => typeof n === 'number' && Number.isFinite(n))) answers[id] = [...(a as number[])];
  }
  const edits = editsOf(request.edits);
  // Grading builds the paper again, so it needs the quiz questions the paper was built with.
  const quiz = parseQuestions(request.quiz, MAX_QUIZ_SOURCES);
  const rebuilt: TestRequest = {
    sourceMarkdown: request.sourceMarkdown,
    seed: request.seed,
    config: {
      count: request.config.count as number,
      types: [...(request.config.types as QuestionType[])],
      answerWith: request.config.answerWith as TestRequest['config']['answerWith']
    },
    ...(Object.keys(edits).length ? { edits } : {}),
    ...(quiz.length ? { quiz } : {}),
    ...(Array.isArray(request.cardIds) ? { cardIds: [...(request.cardIds as string[])] } : {})
  };
  return { request: rebuilt, paper: { testId: paper.testId, questions: questions as TestPaper['questions'], warnings }, answers };
}

function recallDraftOf(value: unknown): RecallDraft | null {
  if (!isRecord(value)) return null;
  const phases: RecallPhase[] = ['pick', 'read', 'copy', 'write', 'checked', 'review'];
  if (!phases.includes(value.phase as RecallPhase)) return null;
  if (typeof value.text !== 'string' || value.text.length > 200_000) return null;
  if (value.sectionTitle !== null && value.sectionTitle !== undefined && typeof value.sectionTitle !== 'string') return null;
  const checks =
    typeof value.checks === 'number' && Number.isInteger(value.checks) && value.checks >= 1 && value.checks <= 100 ? value.checks : undefined;
  const recalled = Array.isArray(value.recalled)
    ? value.recalled.filter((id): id is string => typeof id === 'string' && id !== '').slice(0, 10_000)
    : undefined;
  const sectionStartLine =
    typeof value.sectionStartLine === 'number' && Number.isInteger(value.sectionStartLine) && value.sectionStartLine >= 1 && value.sectionStartLine <= 1_000_000
      ? value.sectionStartLine
      : undefined;
  return {
    sectionTitle: typeof value.sectionTitle === 'string' && value.sectionTitle.length <= 500 ? value.sectionTitle : null,
    ...(sectionStartLine !== undefined ? { sectionStartLine } : {}),
    text: value.text,
    phase: value.phase as RecallPhase,
    ...(checks !== undefined ? { checks } : {}),
    ...(recalled ? { recalled } : {})
  };
}

function flashcardOrderOf(value: unknown): Record<string, number> | null {
  if (!isRecord(value)) return null;
  const out: Record<string, number> = {};
  for (const [id, rank] of Object.entries(value)) {
    if (CARD_ID.test(id) && typeof rank === 'number' && Number.isFinite(rank)) out[id] = rank;
    if (Object.keys(out).length >= 1000) break;
  }
  return Object.keys(out).length ? out : null;
}

function gameBestOf(value: unknown): Partial<Record<ScoredGameId, number>> | null {
  if (!isRecord(value)) return null;
  const out: Partial<Record<ScoredGameId, number>> = {};
  for (const id of SCORED_GAMES) {
    const v = value[id];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) out[id] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** A newer game's best after a finished round: the bigger of the stored best and this score. */
export function withGameBest(progress: SetProgress, game: ScoredGameId, score: number): SetProgress {
  if (!Number.isFinite(score) || score < 0) return progress;
  const current = progress.gameBest?.[game];
  if (current !== undefined && current >= score) return progress;
  return { ...progress, gameBest: { ...progress.gameBest, [game]: score } };
}

function playedOf(value: unknown): Played | null {
  if (!isRecord(value)) return null;
  const out: Played = {};
  for (const mode of UNGRADED_MODES) {
    const at = value[mode];
    if (typeof at === 'number' && Number.isFinite(at) && at > 0 && at <= 8.64e15) out[mode] = at;
  }
  return Object.keys(out).length ? out : null;
}

/** Note that a mode without a graded sitting was just played. */
export function withPlayed(progress: SetProgress, mode: keyof Played, at = Date.now()): SetProgress {
  return { ...progress, played: { ...progress.played, [mode]: at } };
}

/** A stored progress value with anything malformed dropped; also used to read a set backup's progress. */
export function progressFrom(value: unknown): SetProgress {
  if (!isRecord(value)) return { ...EMPTY };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  // A backup file is untrusted input, unlike this browser's own stored progress:
  // only card-id-shaped entries survive, and the lists are capped.
  const ids = (v: unknown, cap: number) =>
    (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && CARD_ID.test(x)) : []).slice(0, cap);
  const progress: SetProgress = {
    starred: ids(value.starred, 1000),
    known: ids(value.known, 200),
    learning: ids(value.learning, 200),
    mastery: masteryOf(value.mastery),
    testBest: num(value.testBest),
    matchBest: num(value.matchBest),
    cardCount: num(value.cardCount),
    edits: editsOf(value.edits),
    review: reviewOf(value.review),
    attempts: attemptsOf(value.attempts)
  };
  const arcadeBest = num(value.arcadeBest);
  if (arcadeBest !== null) progress.arcadeBest = arcadeBest;
  const blocksBest = num(value.blocksBest);
  if (blocksBest !== null) progress.blocksBest = blocksBest;
  const memoryBest = num(value.memoryBest);
  if (memoryBest !== null) progress.memoryBest = memoryBest;
  const gameBest = gameBestOf(value.gameBest);
  if (gameBest) progress.gameBest = gameBest;
  const played = playedOf(value.played);
  if (played) progress.played = played;
  // Draft fields stay absent (not null) when there is nothing saved, so older
  // stored progress and backups keep their exact shape.
  const testDraft = testDraftOf(value.testDraft);
  if (testDraft) progress.testDraft = testDraft;
  const recallDraft = recallDraftOf(value.recallDraft);
  if (recallDraft) progress.recallDraft = recallDraft;
  const flashcardOrder = flashcardOrderOf(value.flashcardOrder);
  if (flashcardOrder) progress.flashcardOrder = flashcardOrder;
  for (const flag of FLASH_FLAGS) if (typeof value[flag] === 'boolean') progress[flag] = value[flag];
  return progress;
}

/**
 * Parsed progress by storage key, keyed further by the exact stored text.
 * The rail and dashboard re-read every set's progress on each render, so
 * re-parsing (and re-validating) unchanged text on every keystroke cost
 * roughly one full parse per set per keystroke. Callers treat progress as
 * read-only and save through `saveProgress`, which drops the entry; a
 * changed stored text (another tab's save) misses and re-parses.
 */
const progressCache = new Map<string, { raw: string; progress: SetProgress }>();

/** Load progress for one set, dropping anything malformed. */
export function loadProgress(setId: string): SetProgress {
  try {
    // Progress the browser refused to store stays in use for this visit until a retry saves it.
    const raw = unsavedValue(PREFIX + setId) ?? clientStorage.getItem(PREFIX + setId);
    if (!raw) return { ...EMPTY };
    const cached = progressCache.get(PREFIX + setId);
    if (cached && cached.raw === raw) return cached.progress;
    const progress = progressFrom(JSON.parse(raw));
    if (progressCache.size >= 512) progressCache.clear();
    progressCache.set(PREFIX + setId, { raw, progress });
    return progress;
  } catch {
    return { ...EMPTY };
  }
}

/** Store one set's progress; false when the browser refused (the progress stays for this visit). */
export function saveProgress(setId: string, progress: SetProgress): boolean {
  progressCache.delete(PREFIX + setId);
  const text = JSON.stringify(progress);
  return persist(PREFIX + setId, () => text);
}

export function clearProgress(setId: string): void {
  progressCache.delete(PREFIX + setId);
  forgetWrite(PREFIX + setId);
  try {
    clientStorage.removeItem(PREFIX + setId);
  } catch {
    // Nothing to clear.
  }
}

/** Delete every set's stored progress, including sets no longer in the Library. */
export function clearAllProgress(): void {
  let ids: string[] = [];
  try {
    for (let i = 0; i < clientStorage.length; i += 1) {
      const key = clientStorage.key(i);
      if (key?.startsWith(PREFIX)) ids.push(key.slice(PREFIX.length));
    }
  } catch {
    // Storage blocked: nothing stored to clear.
  }
  ids.forEach(clearProgress);
}

/** Read, change and write one set's progress in one step, so two screens never overwrite each other. */
export function updateStoredProgress(setId: string, change: (progress: SetProgress) => SetProgress): SetProgress {
  const current = loadProgress(setId);
  const next = change(current);
  // An unchanged progress object means nothing to write (e.g. a no-op reconcile).
  if (next === current) return current;
  saveProgress(setId, next);
  return next;
}

/**
 * Merge a backup's progress into the progress already stored for a set: lists
 * union, per-card records take the backup's, best scores keep the higher, and
 * attempts combine oldest-first within the cap. Card edits stay untouched;
 * the backup's own edits field is applied by the caller.
 */
export function mergeProgress(current: SetProgress, restored: SetProgress): SetProgress {
  const best = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.max(a, b));
  const gameBests = (cur: SetProgress, res: SetProgress): Pick<SetProgress, 'arcadeBest' | 'blocksBest'> => {
    const out: Pick<SetProgress, 'arcadeBest' | 'blocksBest'> = {};
    const arcade = best(cur.arcadeBest ?? null, res.arcadeBest ?? null);
    if (arcade !== null) out.arcadeBest = arcade;
    const blocks = best(cur.blocksBest ?? null, res.blocksBest ?? null);
    if (blocks !== null) out.blocksBest = blocks;
    return out;
  };
  // A match best is a time, so the smaller value wins there; game bests are scores where bigger wins.
  const fastest = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : Math.min(a, b));
  const memoryBests = (cur: SetProgress, res: SetProgress): Pick<SetProgress, 'memoryBest'> => {
    const out: Pick<SetProgress, 'memoryBest'> = {};
    const memory = fastest(cur.memoryBest ?? null, res.memoryBest ?? null);
    if (memory !== null) out.memoryBest = memory;
    return out;
  };
  const scoredGameBests = (cur: SetProgress, res: SetProgress): Pick<SetProgress, 'gameBest'> => {
    const out: Partial<Record<ScoredGameId, number>> = {};
    for (const id of SCORED_GAMES) {
      const v = best(cur.gameBest?.[id] ?? null, res.gameBest?.[id] ?? null);
      if (v !== null) out[id] = v;
    }
    return Object.keys(out).length ? { gameBest: out } : {};
  };
  const lastPlayed = (cur: SetProgress, res: SetProgress): Pick<SetProgress, 'played'> => {
    const out: Played = {};
    for (const mode of UNGRADED_MODES) {
      const at = best(cur.played?.[mode] ?? null, res.played?.[mode] ?? null);
      if (at !== null) out[mode] = at;
    }
    return Object.keys(out).length ? { played: out } : {};
  };
  const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];
  // The backup's pile wins: a card sorted differently on each side ends in one pile only.
  const known = union(current.known, restored.known).filter((id) => !restored.learning.includes(id));
  const learning = union(current.learning, restored.learning).filter((id) => !restored.known.includes(id));
  // Restoring the same backup twice must not count its sittings twice.
  const attemptKey = (a: Attempt) => `${a.at}|${a.mode}|${a.correct}|${a.total}|${a.check ?? ''}|${a.missed.join(',')}`;
  const currentKeys = new Set(current.attempts.map(attemptKey));
  const fresh = restored.attempts.filter((a) => !currentKeys.has(attemptKey(a)));
  const flags: Partial<SetProgress> = {};
  for (const flag of FLASH_FLAGS) {
    const choice = current[flag] ?? restored[flag];
    if (choice !== undefined) flags[flag] = choice;
  }
  return {
    ...current,
    ...flags,
    starred: union(current.starred, restored.starred),
    known,
    learning,
    mastery: { ...current.mastery, ...restored.mastery },
    testBest: best(current.testBest, restored.testBest),
    matchBest: fastest(current.matchBest, restored.matchBest),
    ...gameBests(current, restored),
    ...memoryBests(current, restored),
    ...scoredGameBests(current, restored),
    ...lastPlayed(current, restored),
    cardCount: best(current.cardCount, restored.cardCount),
    review: { ...current.review, ...restored.review },
    attempts: [...current.attempts, ...fresh].sort((a, b) => a.at - b.at).slice(-MAX_ATTEMPTS),
    // Drafts are sitting state: the backup's copy replaces the stored one.
    ...(restored.testDraft ?? current.testDraft ? { testDraft: restored.testDraft ?? current.testDraft } : {}),
    ...(restored.recallDraft ?? current.recallDraft ? { recallDraft: restored.recallDraft ?? current.recallDraft } : {}),
    ...(restored.flashcardOrder ?? current.flashcardOrder
      ? { flashcardOrder: restored.flashcardOrder ?? current.flashcardOrder }
      : {})
  };
}

export function addAttempt(progress: SetProgress, attempt: Attempt): SetProgress {
  return { ...progress, attempts: [...progress.attempts, attempt].slice(-MAX_ATTEMPTS) };
}

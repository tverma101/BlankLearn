import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { CSSProperties } from 'react';
import type { GameProps } from '../gameShared';
import { useCalmMode } from '../gameShared';
import {
  CROSSWORD_MIN_TERMS,
  buildCrossword,
  clampClueText,
  crosswordScore,
  entryIsCorrect,
  foldText,
  posKey,
  usableCandidates,
  type CrosswordDirection,
  type CrosswordEntry,
  type CrosswordPuzzle,
  type SkipReason
} from '../crossword';
import { gameHidden, useTickWhenVisible } from './useVisibleInterval';
import { GameStart, RulesButton } from './GameRules';
import { COARSE_POINTER } from '../appShared';
import Md from './Md';
import CrosswordPals from './CrosswordPals';
import '../styles/crossword.css';

type Props = GameProps & {
  /** Start in calm mode (no time bonus). Defaults to the system setting. */
  reducedMotion?: boolean;
};

const SKIP_PHRASES: Record<SkipReason, string> = {
  symbols: 'with numbers, symbols or formulas',
  'too-long': 'over 15 letters',
  'too-short': 'under 2 letters',
  duplicate: 'duplicate terms',
  'no-clue': 'without a definition'
};

/** "2 skipped — 1 with numbers, symbols or formulas, 1 over 15 letters." */
function skippedSummary(skipped: ReadonlyArray<{ reason: SkipReason }>): string {
  const counts = new Map<SkipReason, number>();
  for (const s of skipped) counts.set(s.reason, (counts.get(s.reason) ?? 0) + 1);
  const parts = [...counts.entries()].map(([reason, n]) => `${n} ${SKIP_PHRASES[reason]}`);
  return `${skipped.length} skipped (${parts.join(', ')})`;
}

const formatClock = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
};

function crosswordGridStyle(columns: number) {
  const minimumCell = 28;
  /* The stylesheet sets the gap: wider on desktop so each block's side shows, tighter on phones. */
  const gap = 'var(--cw-gap, 2px)';
  return {
    gridTemplateColumns: `repeat(${columns}, minmax(${minimumCell}px, 1fr))`,
    minWidth: `calc(${columns * minimumCell}px + ${columns - 1} * ${gap})`,
    gap
  };
}

/** A clue's definition: full text in the active bar with room to expand, clamped elsewhere. */
function ClueText({
  text,
  expandable = false,
  expanded = false,
  onToggle
}: {
  text: string;
  expandable?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
}) {
  const clamped = clampClueText(text);
  return (
    <>
      <Md>{expanded ? text : clamped.text}</Md>
      {expandable && clamped.truncated && (
        <button type="button" className="btn btn-link crossword-more" onClick={onToggle}>
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  );
}

type FinalState = {
  score: number;
  solved: number;
  total: number;
  missedEntries: CrosswordEntry[];
  record: boolean;
  bestCombo: number;
};

/** How long a peek's letters stay on the board. */
export const PEEK_MS = 2500;

/**
 * Crossword: read each definition clue and type its term into the grid.
 * Words cross, so a letter can be right for two clues at once. A word
 * counts as solved only when it was completed with no reveal of its own
 * letters; that typed recall is reported to spaced review as 'correct',
 * and revealed or unfinished words as 'missed'. Pairs are on the client
 * by design (SEC-1: game modes, like Match), but a clue never shows its
 * own answer: it is masked, and cell labels only name entered or revealed letters.
 */
export default function Crossword({ cards, best, onAnswered, onFinish, onRoundDone, onExit, random = Math.random, now = Date.now, reducedMotion }: Props) {
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [puzzle, setPuzzle] = useState<CrosswordPuzzle | null>(null);
  const [filled, setFilled] = useState<ReadonlyMap<string, string>>(new Map());
  const [wrongCells, setWrongCells] = useState<ReadonlySet<string>>(new Set());
  const [revealedCells, setRevealedCells] = useState<ReadonlySet<string>>(new Set());
  const [solvedKeys, setSolvedKeys] = useState<ReadonlySet<string>>(new Set());
  const [taintedKeys, setTaintedKeys] = useState<ReadonlySet<string>>(new Set());
  const [checks, setChecks] = useState(0);
  const [revealedLetters, setRevealedLetters] = useState(0);
  const [expandedClues, setExpandedClues] = useState<ReadonlySet<string>>(new Set());
  const [activePos, setActivePos] = useState({ x: 0, y: 0 });
  const [dir, setDir] = useState<CrosswordDirection>('across');
  const [cue, setCue] = useState('');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [buildError, setBuildError] = useState<string | null>(null);
  const [final, setFinal] = useState<FinalState | null>(null);
  const [calm, toggleCalm] = useCalmMode(reducedMotion);
  /** Words solved in a row with no reveal and no wrong letter found by Check. */
  const [combo, setCombo] = useState(0);
  const [bestCombo, setBestCombo] = useState(0);
  /** Cells of a word just solved, lit for a moment. */
  const [flashKeys, setFlashKeys] = useState<ReadonlySet<string>>(new Set());
  /** The reward for a solve: a few letters of another word, shown briefly and never filled in. */
  const [peek, setPeek] = useState<ReadonlyMap<string, string>>(new Map());
  /** For the characters by the sheet: solves so far, the last solved word's first letter, a worried moment. */
  const [cheers, setCheers] = useState(0);
  const [palTile, setPalTile] = useState('?');
  const [worried, setWorried] = useState(false);
  const worryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (flashTimer.current) clearTimeout(flashTimer.current);
      if (peekTimer.current) clearTimeout(peekTimer.current);
      if (worryTimer.current) clearTimeout(worryTimer.current);
    },
    []
  );

  const cellRefs = useRef(new Map<string, HTMLButtonElement | null>());
  const controlsRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const finishedRef = useRef(false);
  const touchRef = useRef(false);
  const touchHandledRef = useRef<{ key: string; at: number } | null>(null);
  /** Set when Space flips direction, so the button's own Space-click cannot flip it straight back. */
  const spaceHandledRef = useRef<number | null>(null);
  const bankedMs = useRef(0);
  /** Words whose solve already paid the combo/peek this round: deleting a letter and typing it back re-solves the board word, but never re-pays. */
  const rewardedKeys = useRef(new Set<string>());
  const segmentStart = useRef<number | null>(null);

  const { candidates, skipped } = useMemo(() => usableCandidates(cards), [cards]);
  const entries = puzzle?.entries ?? [];

  const cellByKey = useMemo(() => {
    const map = new Map<string, CrosswordPuzzle['cells'][number]>();
    if (puzzle) for (const cell of puzzle.cells) map.set(posKey(cell.x, cell.y), cell);
    return map;
  }, [puzzle]);

  const entriesByCell = useMemo(() => {
    const map = new Map<string, CrosswordEntry[]>();
    if (!puzzle) return map;
    for (const entry of puzzle.entries) {
      for (const cell of entry.cells) {
        const key = posKey(cell.x, cell.y);
        const list = map.get(key);
        if (list) list.push(entry);
        else map.set(key, [entry]);
      }
    }
    return map;
  }, [puzzle]);

  const activeKey = posKey(activePos.x, activePos.y);
  const atActive = entriesByCell.get(activeKey) ?? [];
  const activeEntry: CrosswordEntry | undefined = puzzle ? (atActive.find((e) => e.dir === dir) ?? atActive[0] ?? entries[0]) : undefined;

  const activeEntryCells = useMemo(() => {
    const set = new Set<string>();
    if (activeEntry) for (const cell of activeEntry.cells) set.add(posKey(cell.x, cell.y));
    return set;
  }, [activeEntry]);

  /**
   * The solved latch means “this word was completed by typing”. It only
   * counts while the finished/current board still proves that recall: every
   * letter is right and no letter in the word was revealed. Overwriting a
   * letter or revealing the word therefore un-counts it everywhere, without
   * erasing the latch needed if the learner immediately types it right again.
   */
  const validSolvedKeys = useMemo(() => {
    const valid = new Set<string>();
    if (!puzzle) return valid;
    for (const entry of puzzle.entries) {
      if (solvedKeys.has(entry.key) && !taintedKeys.has(entry.key) && entryIsCorrect(puzzle, entry, filled)) valid.add(entry.key);
    }
    return valid;
  }, [puzzle, solvedKeys, taintedKeys, filled]);

  /** Each word's highlight colour, by its place in the puzzle, so a solved word lights up the same way every time. */
  const entryTint = useMemo(() => new Map((puzzle?.entries ?? []).map((entry, i) => [entry.key, i % 4])), [puzzle]);

  /** Solved squares and the tint they take; a crossing square keeps the first solved word's tint. */
  const solvedCellKeys = useMemo(() => {
    const tints = new Map<string, number>();
    if (!puzzle) return tints;
    for (const entry of puzzle.entries) {
      if (!validSolvedKeys.has(entry.key)) continue;
      for (const cell of entry.cells) {
        const key = posKey(cell.x, cell.y);
        if (!tints.has(key)) tints.set(key, entryTint.get(entry.key) ?? 0);
      }
    }
    return tints;
  }, [puzzle, validSolvedKeys, entryTint]);

  /** Squares that end one word of a multi-word answer ("5 + 5 letters"): the grid rules a heavy line after them. */
  const wordBreaks = useMemo(() => {
    const breaks = new Map<string, Set<'across' | 'down'>>();
    for (const entry of puzzle?.entries ?? []) {
      const chunks = (entry.enumeration.match(/\d+/g) ?? []).map(Number);
      let at = 0;
      for (const chunk of chunks.slice(0, -1)) {
        at += chunk;
        const cell = entry.cells[at - 1];
        if (!cell) break;
        const key = posKey(cell.x, cell.y);
        breaks.set(key, (breaks.get(key) ?? new Set()).add(entry.dir));
      }
    }
    return breaks;
  }, [puzzle]);

  const elapsedNow = useCallback(
    (n: number): number => bankedMs.current + (segmentStart.current === null ? 0 : Math.max(0, n - segmentStart.current)),
    []
  );

  const focusCell = (key: string): void => {
    cellRefs.current.get(key)?.focus();
  };

  const focusAfterMove = (pos: { x: number; y: number }): void => {
    if (touchRef.current) inputRef.current?.focus();
    else focusCell(posKey(pos.x, pos.y));
  };

  const start = useCallback(() => {
    const built = buildCrossword(candidates, random);
    if (!built || built.entries.length < CROSSWORD_MIN_TERMS) {
      setBuildError("These terms don't cross enough letters to form a grid. Try a different grid, or add cards whose words share letters.");
      setPuzzle(null);
      return;
    }
    setBuildError(null);
    setPuzzle(built);
    setFilled(new Map());
    setWrongCells(new Set());
    setRevealedCells(new Set());
    setSolvedKeys(new Set());
    setTaintedKeys(new Set());
    setChecks(0);
    setRevealedLetters(0);
    setExpandedClues(new Set());
    setCue('');
    setFinal(null);
    setElapsedMs(0);
    setCombo(0);
    setBestCombo(0);
    setFlashKeys(new Set());
    setPeek(new Map());
    setCheers(0);
    setPalTile('?');
    setWorried(false);
    finishedRef.current = false;
    bankedMs.current = 0;
    rewardedKeys.current = new Set();
    segmentStart.current = calm ? null : now();
    const first = built.entries[0]!;
    setDir(first.dir);
    setActivePos({ x: first.start.x, y: first.start.y });
    setPhase('playing');
  }, [candidates, random, now, calm]);

  /* Focus the first cell when a round starts (the hidden input on touch). */
  useEffect(() => {
    if (phase !== 'playing' || !puzzle) return;
    const first = puzzle.entries[0];
    if (!first) return;
    focusAfterMove(first.start);
    // Only on the transition into play; moves focus themselves.
  }, [phase, puzzle]);

  /* The clock banks its segment when the tab hides (or the rules are open). */
  useEffect(() => {
    if (phase !== 'playing') return;
    const onVisibility = () => {
      if (gameHidden()) {
        if (segmentStart.current !== null) {
          bankedMs.current += Math.max(0, now() - segmentStart.current);
          segmentStart.current = null;
        }
      } else if (!calm && segmentStart.current === null) {
        segmentStart.current = now();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [phase, now, calm]);

  /* Turning the timer off banks the round clock, so time spent untimed does
     not count against the learner when they turn it back on. */
  useEffect(() => {
    if (phase !== 'playing') return;
    if (calm) {
      if (segmentStart.current !== null) {
        bankedMs.current += Math.max(0, now() - segmentStart.current);
        segmentStart.current = null;
      }
      setElapsedMs(elapsedNow(now()));
    } else if (!gameHidden() && segmentStart.current === null) {
      segmentStart.current = now();
    }
  }, [phase, calm, now, elapsedNow]);

  useTickWhenVisible(phase === 'playing' && !calm, 500, () => {
    setElapsedMs(elapsedNow(now()));
  });

  /**
   * Latch any word through `atKey` that this fill just completed by typing
   * (no reveal of its own letters) and announce it. Review outcomes wait for
   * the finished board: a later deletion can un-solve a word, so only the
   * final state is a true recall outcome (#352).
   */
  const latchSolved = (
    nextFilled: ReadonlyMap<string, string>,
    atKey: string,
    tainted: ReadonlySet<string>
  ): { announcement: string; entries: CrosswordEntry[]; solved: ReadonlySet<string> } | null => {
    if (!puzzle) return null;
    const nextSolved = new Set(solvedKeys);
    const solvedNow: CrosswordEntry[] = [];
    for (const entry of entriesByCell.get(atKey) ?? []) {
      if (nextSolved.has(entry.key) || tainted.has(entry.key)) continue;
      if (!entryIsCorrect(puzzle, entry, nextFilled)) continue;
      nextSolved.add(entry.key);
      solvedNow.push(entry);
    }
    if (solvedNow.length === 0) return null;
    setSolvedKeys(nextSolved);
    return { announcement: solvedNow.map((e) => `${e.number} ${e.dir} solved`).join('. '), entries: solvedNow, solved: nextSolved };
  };

  /**
   * A solve lights its word, grows the combo and earns a peek: up to three
   * empty letters of one random unsolved word appear for a moment. They are
   * never filled in, so the word still has to be typed to count.
   */
  const reward = (solvedNow: readonly CrosswordEntry[], solved: ReadonlySet<string>, nextFilled: ReadonlyMap<string, string>): string => {
    if (!puzzle) return '';
    const lit = new Set<string>();
    for (const entry of solvedNow) for (const c of entry.cells) lit.add(posKey(c.x, c.y));
    setFlashKeys(lit);
    setCheers((n) => n + 1);
    const last = solvedNow[solvedNow.length - 1];
    const first = last ? cellByKey.get(posKey(last.cells[0]!.x, last.cells[0]!.y)) : undefined;
    if (first) setPalTile(first.letter.toUpperCase());
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlashKeys(new Set()), 900);
    const fresh = solvedNow.filter((e) => !rewardedKeys.current.has(e.key));
    for (const e of fresh) rewardedKeys.current.add(e.key);
    const nextCombo = combo + fresh.length;
    setCombo(nextCombo);
    setBestCombo((b) => Math.max(b, nextCombo));
    const open = puzzle.entries.filter((e) => !solved.has(e.key) && e.cells.some((c) => !nextFilled.get(posKey(c.x, c.y))));
    const parts: string[] = [];
    if (fresh.length > 0 && nextCombo >= 2) parts.push(`Combo ×${nextCombo}!`);
    const target = fresh.length > 0 && open.length > 0 ? open[Math.floor(random() * open.length)]! : null;
    if (target) {
      const empty = target.cells.filter((c) => !nextFilled.get(posKey(c.x, c.y)));
      const count = Math.min(3, Math.max(1, Math.floor(target.length / 3)), empty.length);
      const picked = [...empty];
      for (let i = picked.length - 1; i > 0; i -= 1) {
        const j = Math.floor(random() * (i + 1));
        [picked[i], picked[j]] = [picked[j]!, picked[i]!];
      }
      const shown = new Map<string, string>();
      for (const c of picked.slice(0, count)) {
        const key = posKey(c.x, c.y);
        const cell = cellByKey.get(key);
        if (cell) shown.set(key, cell.letter);
      }
      setPeek(shown);
      if (peekTimer.current) clearTimeout(peekTimer.current);
      peekTimer.current = setTimeout(() => setPeek(new Map()), PEEK_MS);
      parts.push(`Peek: ${shown.size} ${shown.size === 1 ? 'letter' : 'letters'} of ${target.number} ${target.dir} for a moment.`);
    }
    return parts.join(' ');
  };

  const breakCombo = (): void => setCombo(0);

  /** After the active word is solved, go to the next word still open. */
  const nextOpenEntry = (from: CrosswordEntry, solved: ReadonlySet<string>, nextFilled: ReadonlyMap<string, string>): CrosswordEntry | null => {
    const index = entries.findIndex((e) => e.key === from.key);
    for (let step = 1; step <= entries.length; step += 1) {
      const entry = entries[(index + step) % entries.length]!;
      if (!solved.has(entry.key) && entry.cells.some((c) => !nextFilled.get(posKey(c.x, c.y)))) return entry;
    }
    return null;
  };

  const taintAt = (base: ReadonlySet<string>, atKey: string): Set<string> => {
    const next = new Set(base);
    for (const entry of entriesByCell.get(atKey) ?? []) next.add(entry.key);
    return next;
  };

  /** Move to the next cell of the active word after a fill, if there is one. */
  const advanceInEntry = (entry: CrosswordEntry | undefined, from: { x: number; y: number }): void => {
    if (!entry) return;
    const index = entry.cells.findIndex((c) => c.x === from.x && c.y === from.y);
    const nextCell = entry.cells[index + 1];
    if (!nextCell) return;
    setActivePos(nextCell);
    focusAfterMove(nextCell);
  };

  const typeLetter = (raw: string): void => {
    if (phase !== 'playing' || !puzzle) return;
    // NFC first: decomposed input (e + combining mark) is one letter.
    const ch = [...raw.normalize('NFC')].find((c) => /\p{L}/u.test(c));
    if (!ch) return;
    const nextFilled = new Map(filled);
    nextFilled.set(activeKey, ch);
    const nextWrong = new Set(wrongCells);
    nextWrong.delete(activeKey);
    setFilled(nextFilled);
    setWrongCells(nextWrong);
    const latched = latchSolved(nextFilled, activeKey, taintedKeys);
    if (latched) {
      const bonus = reward(latched.entries, latched.solved, nextFilled);
      setCue(`${latched.announcement}.${bonus ? ` ${bonus}` : ''}`);
    }
    // Move on to the next open word only from the word's last square. A word
    // finished early (its later squares already filled by crossings) keeps the
    // cursor, so someone typing the whole word straight through never spills
    // its last letters into another word.
    const last = activeEntry?.cells[activeEntry.cells.length - 1];
    const atEnd = last !== undefined && last.x === activePos.x && last.y === activePos.y;
    const solvedNow = latched?.solved ?? validSolvedKeys;
    const next = activeEntry && atEnd && solvedNow.has(activeEntry.key) && entryIsCorrect(puzzle, activeEntry, nextFilled) ? nextOpenEntry(activeEntry, solvedNow, nextFilled) : null;
    if (next) {
      const target = next.cells.find((c) => !nextFilled.get(posKey(c.x, c.y))) ?? next.cells[0]!;
      setDir(next.dir);
      setActivePos(target);
      focusAfterMove(target);
      return;
    }
    advanceInEntry(activeEntry, activePos);
  };

  const clearAt = (key: string): void => {
    const nextFilled = new Map(filled);
    nextFilled.delete(key);
    const nextWrong = new Set(wrongCells);
    nextWrong.delete(key);
    setFilled(nextFilled);
    setWrongCells(nextWrong);
    // Deleting a letter un-solves every word that needed it (#352).
    if (puzzle) {
      setSolvedKeys((prev) => {
        const next = new Set(prev);
        let changed = false;
        for (const entry of entriesByCell.get(key) ?? []) {
          if (next.has(entry.key) && !entryIsCorrect(puzzle, entry, nextFilled)) {
            next.delete(entry.key);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    }
  };

  const backspace = (): void => {
    if (phase !== 'playing') return;
    if (filled.get(activeKey)) {
      clearAt(activeKey);
      return;
    }
    const entry = activeEntry;
    if (!entry) return;
    const index = entry.cells.findIndex((c) => c.x === activePos.x && c.y === activePos.y);
    const prevCell = entry.cells[index - 1];
    if (!prevCell) return;
    clearAt(posKey(prevCell.x, prevCell.y));
    setActivePos(prevCell);
    focusAfterMove(prevCell);
  };

  const clearActive = (): void => {
    if (phase !== 'playing') return;
    clearAt(activeKey);
    focusAfterMove(activePos);
  };

  const toggleDirection = (): void => {
    const at = entriesByCell.get(activeKey) ?? [];
    if (at.length < 2) return;
    const other: CrosswordDirection = dir === 'across' ? 'down' : 'across';
    if (at.some((e) => e.dir === other)) setDir(other);
  };

  const moveArrow = (dx: number, dy: number): void => {
    if (!puzzle) return;
    const limit = Math.max(puzzle.width, puzzle.height);
    for (let step = 1; step <= limit; step += 1) {
      const nx = activePos.x + dx * step;
      const ny = activePos.y + dy * step;
      const key = posKey(nx, ny);
      if (!cellByKey.has(key)) continue;
      setActivePos({ x: nx, y: ny });
      const at = entriesByCell.get(key) ?? [];
      if (dx !== 0 && at.some((e) => e.dir === 'across')) setDir('across');
      if (dy !== 0 && at.some((e) => e.dir === 'down')) setDir('down');
      focusAfterMove({ x: nx, y: ny });
      return;
    }
  };

  const jumpToEntry = (entry: CrosswordEntry): void => {
    const target = entry.cells.find((c) => !filled.get(posKey(c.x, c.y))) ?? entry.cells[0]!;
    setDir(entry.dir);
    setActivePos(target);
    focusAfterMove(target);
  };

  const tabJump = (step: 1 | -1): void => {
    if (entries.length === 0) return;
    const index = entries.findIndex((e) => e.key === activeEntry?.key);
    const next = entries[(index + step + entries.length) % entries.length]!;
    jumpToEntry(next);
  };

  /** Tapping a cell makes it active; tapping the active cell again flips its direction. */
  const activateCell = (pos: { x: number; y: number }): void => {
    if (pos.x === activePos.x && pos.y === activePos.y) {
      toggleDirection();
      return;
    }
    setActivePos(pos);
    const at = entriesByCell.get(posKey(pos.x, pos.y)) ?? [];
    if (!at.some((e) => e.dir === dir)) {
      const preferred = at.find((e) => e.dir === 'across') ?? at[0];
      if (preferred) setDir(preferred.dir);
    }
  };

  const check = (): void => {
    if (phase !== 'playing' || !puzzle) return;
    setChecks((c) => c + 1);
    const wrong = new Set<string>();
    for (const cell of puzzle.cells) {
      const key = posKey(cell.x, cell.y);
      const typed = filled.get(key);
      if (typed && foldText(typed) !== cell.folded) wrong.add(key);
    }
    setWrongCells(wrong);
    if (wrong.size > 0) {
      breakCombo();
      setWorried(true);
      if (worryTimer.current) clearTimeout(worryTimer.current);
      worryTimer.current = setTimeout(() => setWorried(false), 1400);
    }
    setCue(wrong.size === 0 ? 'All filled letters are right so far.' : `${wrong.size} wrong ${wrong.size === 1 ? 'letter' : 'letters'} marked red.`);
    focusAfterMove(activePos);
  };

  const revealLetter = (): void => {
    if (phase !== 'playing' || !puzzle) return;
    const cell = cellByKey.get(activeKey);
    if (!cell) return;
    const current = filled.get(activeKey);
    if (current && foldText(current) === cell.folded) {
      setCue('That letter is already right.');
      focusAfterMove(activePos);
      return;
    }
    const nextFilled = new Map(filled);
    nextFilled.set(activeKey, cell.letter);
    const nextRevealed = new Set(revealedCells);
    if (!nextRevealed.has(activeKey)) {
      nextRevealed.add(activeKey);
      setRevealedLetters((n) => n + 1);
    }
    const nextTainted = taintAt(taintedKeys, activeKey);
    const nextWrong = new Set(wrongCells);
    nextWrong.delete(activeKey);
    setFilled(nextFilled);
    setRevealedCells(nextRevealed);
    setTaintedKeys(nextTainted);
    setWrongCells(nextWrong);
    breakCombo();
    setCue('Letter revealed. Words using it will count as missed.');
    advanceInEntry(activeEntry, activePos);
  };

  const revealWord = (): void => {
    if (phase !== 'playing' || !puzzle || !activeEntry) return;
    const entry = activeEntry;
    const nextFilled = new Map(filled);
    const nextRevealed = new Set(revealedCells);
    const nextTainted = new Set(taintedKeys);
    nextTainted.add(entry.key);
    const nextWrong = new Set(wrongCells);
    let counted = 0;
    for (const pos of entry.cells) {
      const key = posKey(pos.x, pos.y);
      const cell = cellByKey.get(key);
      if (!cell) continue;
      const typed = nextFilled.get(key);
      if (!typed || foldText(typed) !== cell.folded) {
        nextFilled.set(key, cell.letter);
        if (!nextRevealed.has(key)) {
          nextRevealed.add(key);
          counted += 1;
          for (const other of entriesByCell.get(key) ?? []) nextTainted.add(other.key);
        }
      }
      nextWrong.delete(key);
    }
    if (counted > 0) setRevealedLetters((n) => n + counted);
    setFilled(nextFilled);
    setRevealedCells(nextRevealed);
    setTaintedKeys(nextTainted);
    setWrongCells(nextWrong);
    breakCombo();
    setCue('Word revealed. It will count as missed.');
    focusAfterMove(activePos);
  };

  const finish = (): void => {
    if (finishedRef.current || phase !== 'playing' || !puzzle) return;
    finishedRef.current = true;
    const finalElapsed = elapsedNow(now());
    segmentStart.current = null;
    const solved = validSolvedKeys.size;
    const missedEntries = puzzle.entries.filter((e) => !validSolvedKeys.has(e.key));
    const missedIds = missedEntries.map((entry) => entry.cardId);
    // The finished board is authoritative: exactly one outcome per entry, so
    // deleting a previously solved word cannot leave a stale correct review.
    for (const entry of puzzle.entries) onAnswered?.(entry.cardId, validSolvedKeys.has(entry.key) ? 'correct' : 'missed');
    const score = crosswordScore({ solved, revealedLetters, checks, elapsedMs: finalElapsed, calm });
    setFinal({ score, solved, total: puzzle.entries.length, missedEntries, record: score > (best ?? 0), bestCombo });
    setPeek(new Map());
    setPhase('done');
    onFinish?.(score);
    onRoundDone?.({ correct: solved, total: puzzle.entries.length, missed: missedIds });
  };

  const exit = (): void => {
    segmentStart.current = null;
    bankedMs.current = 0;
    setElapsedMs(0);
    setFinal(null);
    setPhase('ready');
    onExit?.();
  };

  const handleGameKey = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (phase !== 'playing' || !puzzle) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key;
    if (key === 'Tab') {
      // Tab jumps between clues inside the grid, but at the first/last
      // clue it keeps its native behaviour and focus leaves the grid for
      // the controls (Shift+Tab likewise) — the grid is never a trap.
      const index = entries.findIndex((e) => e.key === activeEntry?.key);
      const atEdge = event.shiftKey ? index <= 0 : index < 0 || index >= entries.length - 1;
      if (atEdge) return;
      event.preventDefault();
      tabJump(event.shiftKey ? -1 : 1);
      return;
    }
    if (key === 'Escape') {
      // Escape leaves the grid for the controls (Check first).
      event.preventDefault();
      controlsRef.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
      return;
    }
    if (key === ' ') {
      event.preventDefault();
      spaceHandledRef.current = now();
      toggleDirection();
      return;
    }
    if (key === 'Backspace') {
      event.preventDefault();
      backspace();
      return;
    }
    if (key === 'Delete') {
      event.preventDefault();
      clearActive();
      return;
    }
    if (key === 'ArrowRight') {
      event.preventDefault();
      moveArrow(1, 0);
      return;
    }
    if (key === 'ArrowLeft') {
      event.preventDefault();
      moveArrow(-1, 0);
      return;
    }
    if (key === 'ArrowDown') {
      event.preventDefault();
      moveArrow(0, 1);
      return;
    }
    if (key === 'ArrowUp') {
      event.preventDefault();
      moveArrow(0, -1);
      return;
    }
    // The grid accepts any Unicode letter, including supplementary-plane
    // characters (two UTF-16 units) and canonically composed accents.
    if (/^\p{L}$/u.test(key.normalize('NFC'))) {
      event.preventDefault();
      typeLetter(key);
    }
  };

  /** Grid keys only: buttons elsewhere in the game keep their native behaviour. */
  const onSectionKey = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (phase !== 'playing') return;
    const target = event.target as HTMLElement;
    if (!target.closest('.crossword-grid-wrap')) return;
    handleGameKey(event);
  };

  const cellLabel = (cell: CrosswordPuzzle['cells'][number]): string => {
    const key = posKey(cell.x, cell.y);
    const at = entriesByCell.get(key) ?? [];
    const entry = at.find((e) => e.dir === dir) ?? at[0];
    if (!entry) return 'Crossword cell';
    const index = entry.cells.findIndex((c) => c.x === cell.x && c.y === cell.y) + 1;
    const typed = filled.get(key);
    const state = !typed ? 'empty' : `filled, ${typed}${wrongCells.has(key) ? ', marked wrong' : ''}${revealedCells.has(key) ? ', revealed' : ''}`;
    return `${entry.number} ${entry.dir}, letter ${index} of ${entry.length}, ${state}`;
  };

  const toggleClueExpanded = (entryKey: string): void => {
    setExpandedClues((prev) => {
      const next = new Set(prev);
      if (next.has(entryKey)) next.delete(entryKey);
      else next.add(entryKey);
      return next;
    });
  };

  /** Every board position as a live cell button, a completed answer, or a black square. */
  const gridPositions = (completed: boolean) => {
    if (!puzzle) return null;
    const out: React.ReactNode[] = [];
    for (let y = 0; y < puzzle.height; y += 1) {
      for (let x = 0; x < puzzle.width; x += 1) {
        const key = posKey(x, y);
        const cell = cellByKey.get(key);
        if (!cell) {
          out.push(<span key={key} className="crossword-block" aria-hidden="true" />);
          continue;
        }
        const number = cell.number !== null ? (
          <span className="crossword-num" aria-hidden="true">
            {cell.number}
          </span>
        ) : null;
        if (completed) {
          out.push(
            <span key={key} className="crossword-cell is-done" data-pos={key}>
              {number}
              <span className="crossword-letter">{cell.letter}</span>
            </span>
          );
          continue;
        }
        const isActive = x === activePos.x && y === activePos.y;
        const className = [
          'crossword-cell',
          activeEntryCells.has(key) ? 'is-active-word' : '',
          isActive ? 'is-active' : '',
          wrongCells.has(key) ? 'is-wrong' : '',
          filled.get(key) ? 'is-filled' : '',
          revealedCells.has(key) ? 'is-revealed' : '',
          solvedCellKeys.has(key) ? 'is-solved' : '',
          flashKeys.has(key) ? 'is-flash' : '',
          !filled.get(key) && peek.has(key) ? 'is-peek' : '',
          wordBreaks.get(key)?.has('across') ? 'is-break-across' : '',
          wordBreaks.get(key)?.has('down') ? 'is-break-down' : ''
        ]
          .filter(Boolean)
          .join(' ');
        out.push(
          <button
            key={key}
            type="button"
            ref={(el) => {
              if (el) cellRefs.current.set(key, el);
              else cellRefs.current.delete(key);
            }}
            className={className}
            data-tint={solvedCellKeys.get(key)}
            aria-label={cellLabel(cell)}
            tabIndex={isActive ? 0 : -1}
            data-pos={key}
            onPointerDown={(event) => {
              spaceHandledRef.current = null;
              if (event.pointerType === 'touch') {
                touchRef.current = true;
                touchHandledRef.current = { key, at: now() };
                activateCell(cell);
                inputRef.current?.focus({ preventScroll: true });
                event.preventDefault();
              } else {
                touchRef.current = false;
              }
            }}
            onClick={() => {
              const handled = touchHandledRef.current;
              if (handled && handled.key === key && now() - handled.at < 700) return;
              if (spaceHandledRef.current !== null && now() - spaceHandledRef.current < 500) {
                spaceHandledRef.current = null;
                return;
              }
              touchRef.current = false;
              activateCell(cell);
              focusCell(key);
            }}
          >
            {number}
            <span className="crossword-letter" aria-hidden="true">
              {filled.get(key) ?? peek.get(key) ?? ''}
            </span>
          </button>
        );
      }
    }
    return out;
  };

  if (phase === 'playing' && puzzle && activeEntry) {
    const provisional = crosswordScore({ solved: validSolvedKeys.size, revealedLetters, checks, elapsedMs: calm ? 0 : elapsedMs, calm });
    const gridStyle = crosswordGridStyle(puzzle.width);
    return (
      <section className={`game crossword${calm ? ' is-calm' : ''}`} aria-label="Crossword" onKeyDown={onSectionKey}>
        <div className="game-bar">
          <span className="display-num game-score" aria-label={`Score ${provisional}`}>
            {provisional}
          </span>
          <span className="meta">
            {validSolvedKeys.size} / {entries.length} solved{calm ? '' : ` · ${formatClock(elapsedMs)}`}
          </span>
          {combo >= 2 && (
            <span key={combo} className="crossword-combo" aria-hidden="true">
              Combo ×{combo}
            </span>
          )}
          <span className="game-bar-actions">
            <RulesButton game="crossword" />
            <button type="button" className="btn btn-outline btn-sm" aria-pressed={!calm} onClick={toggleCalm}>
              Timer: {calm ? 'off' : 'on'}
            </button>
            <button type="button" className="btn btn-outline btn-sm" onClick={exit}>
              Exit
            </button>
          </span>
        </div>
        <div
          className="crossword-progress"
          role="progressbar"
          aria-label="Words solved"
          aria-valuemin={0}
          aria-valuemax={entries.length}
          aria-valuenow={validSolvedKeys.size}
        >
          <span style={{ width: `${entries.length ? (validSolvedKeys.size / entries.length) * 100 : 0}%` }} />
        </div>
        <p className="crossword-feedback" role="status" aria-live="polite">
          {cue}
        </p>
        <div className="crossword-active">
          <span className="crossword-active-label">
            {activeEntry.number} {activeEntry.dir} {activeEntry.enumeration}
          </span>
          <span className="crossword-active-text">
            <ClueText
              text={activeEntry.clue}
              expandable
              expanded={expandedClues.has(activeEntry.key)}
              onToggle={() => toggleClueExpanded(activeEntry.key)}
            />
          </span>
        </div>
        <div className="crossword-layout">
          <div className="crossword-play-col">
            <div className="crossword-sheet" style={{ '--cw-grid-min': gridStyle.minWidth, '--cw-ratio': puzzle.width / puzzle.height } as CSSProperties}>
              <CrosswordPals cheer={cheers} tile={palTile} worried={worried} />
              <div className="crossword-grid-wrap">
                <div
                  className="crossword-grid"
                  role="group"
                  aria-label="Crossword grid"
                  style={gridStyle}
                  onKeyUp={(event) => {
                    if (event.key === ' ') event.preventDefault();
                  }}
                >
                  {gridPositions(false)}
                </div>
                {/* One hidden input takes phone keystrokes, so the mobile keyboard opens on a tap. */}
                <input
                  ref={inputRef}
                  type="text"
                  className="crossword-input"
                  aria-label="Crossword letter input"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  tabIndex={-1}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    event.currentTarget.value = '';
                    if (!value) return;
                    const ch = [...value.normalize('NFC')].pop();
                    if (ch) typeLetter(ch);
                  }}
                />
              </div>
            </div>
            <div className="crossword-controls" ref={controlsRef}>
              <button type="button" className="btn btn-outline" onClick={check}>
                Check
              </button>
              <button type="button" className="btn btn-outline" onClick={revealLetter}>
                Hint
              </button>
              <button type="button" className="btn btn-outline" onClick={revealWord}>
                Show word
              </button>
              {/* Keyboards have Backspace; the button is for touch screens. */}
              {COARSE_POINTER && (
                <button type="button" className="btn btn-outline" onClick={clearActive}>
                  Delete letter
                </button>
              )}
              <button type="button" className="btn btn-primary" onClick={finish}>
                I&apos;m done
              </button>
            </div>
            <p className="meta crossword-hint" aria-hidden="true">
              Type to fill · <kbd>Tab</kbd> jumps clues and leaves the grid at the ends · <kbd>Esc</kbd> jumps to the controls ·{' '}
              <kbd>Space</kbd> flips direction · arrows move
            </p>
          </div>
          <div className="crossword-clues">
            {(['across', 'down'] as const).map(
              (d) =>
                entries.some((e) => e.dir === d) && (
                  <section key={d} aria-label={`${d} clues`}>
                    <h4 className="crossword-clues-title">{d === 'across' ? 'Across' : 'Down'}</h4>
                    <ul className="crossword-clue-list">
                      {entries
                        .filter((e) => e.dir === d)
                        .map((entry) => (
                          <li key={entry.key}>
                            <button
                              type="button"
                              className={`crossword-clue${entry.key === activeEntry.key ? ' is-active-entry' : ''}${validSolvedKeys.has(entry.key) ? ' is-solved-entry' : ''}`}
                              aria-current={entry.key === activeEntry.key ? 'true' : undefined}
                              data-tint={validSolvedKeys.has(entry.key) ? entryTint.get(entry.key) : undefined}
                              onPointerDown={(event) => {
                                if (event.pointerType === 'touch') touchRef.current = true;
                              }}
                              onClick={() => jumpToEntry(entry)}
                            >
                              <span className="crossword-clue-num">{entry.number}.</span>
                              <span className="crossword-clue-text">
                                <ClueText text={entry.clue} />
                              </span>
                              <span className="crossword-clue-enum">{entry.enumeration}</span>
                              {validSolvedKeys.has(entry.key) && (
                                <>
                                  <span aria-hidden="true"> ✓</span>
                                  <span className="sr-only"> solved</span>
                                </>
                              )}
                            </button>
                          </li>
                        ))}
                    </ul>
                  </section>
                )
            )}
            {puzzle.unplaced.length > 0 && (
              <p className="meta">
                {puzzle.unplaced.length} {puzzle.unplaced.length === 1 ? 'card' : 'cards'} didn&apos;t fit this grid.
              </p>
            )}
          </div>
        </div>
      </section>
    );
  }

  if (phase === 'done' && puzzle && final) {
    return (
      <section className="crossword-done card sheet" aria-labelledby="crossword-done-heading">
        <p className="display-num" role="status">
          {final.score}
        </p>
        <h3 id="crossword-done-heading" className="card-title">
          {final.record ? 'New best score.' : `Best: ${best ?? final.score}`}
        </h3>
        <p className="meta">
          {final.solved} of {final.total} words solved by typing
          {final.total - final.solved > 0 && ` · ${final.total - final.solved} missed — they are in Review tomorrow.`}
          {final.bestCombo >= 2 && ` · Best combo ×${final.bestCombo}`}
        </p>
        <div className="crossword-grid-wrap crossword-done-wrap">
          <div
            className="crossword-grid"
            role="group"
            aria-label="Completed crossword grid"
            style={crosswordGridStyle(puzzle.width)}
          >
            {gridPositions(true)}
          </div>
        </div>
        {final.missedEntries.length > 0 ? (
          <>
            <h4 className="crossword-done-sub">Clues you missed</h4>
            <ul className="crossword-missed">
              {final.missedEntries.map((entry) => (
                <li key={entry.key}>
                  <strong>
                    <Md>{entry.term}</Md>
                  </strong>
                  {' — '}
                  <Md>{entry.definition}</Md>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <p className="meta">Every word solved by typing — nice work.</p>
        )}
        {puzzle.unplaced.length > 0 && (
          <p className="meta">Not in this grid: {puzzle.unplaced.map((u) => u.term).join(', ')}.</p>
        )}
        <div className="card-foot">
          <button type="button" className="btn btn-primary" onClick={start} autoFocus>
            Play again
          </button>
          {onExit && (
            <button type="button" className="btn btn-outline" onClick={onExit}>
              Done
            </button>
          )}
        </div>
      </section>
    );
  }

  const tooFew = candidates.length < CROSSWORD_MIN_TERMS;
  if (!tooFew && !buildError) {
    return (
      <GameStart game="crossword" onStart={start} onExit={onExit} best={best === null ? null : String(best)}>
        {skipped.length > 0 && (
          <p className="meta">
            {candidates.length} cards can play. {skippedSummary(skipped)}.
          </p>
        )}
        <button type="button" className="btn btn-outline" aria-pressed={!calm} onClick={toggleCalm}>
          Timer: {calm ? 'off' : 'on'}
        </button>
      </GameStart>
    );
  }
  return (
    <section className={`game-intro crossword-intro card sheet${calm ? ' is-calm' : ''}`} aria-label="Crossword">
      <h3 className="card-title">{tooFew ? 'Not enough cards for a crossword' : 'No grid this time'}</h3>
      {tooFew && (
        <p className="meta">
          Crossword needs at least {CROSSWORD_MIN_TERMS} cards whose terms are 2–15 letters — spaces and hyphens are fine, but numbers, symbols and formulas
          can&apos;t fit a grid. This set has {candidates.length} {candidates.length === 1 ? 'card' : 'cards'} that fit.
        </p>
      )}
      {skipped.length > 0 && (
        <p className="meta">
          {candidates.length} cards can play. {skippedSummary(skipped)}.
        </p>
      )}
      {buildError && (
        <p className="crossword-error" role="alert">
          {buildError}
        </p>
      )}
      <div className="card-foot">
        {!tooFew && (
          <button type="button" className="btn btn-primary" onClick={start}>
            {buildError ? 'Try a different grid' : 'Start game'}
          </button>
        )}
        <button type="button" className="btn btn-outline" aria-pressed={!calm} onClick={toggleCalm}>
          Timer: {calm ? 'off' : 'on'}
        </button>
      </div>
    </section>
  );
}




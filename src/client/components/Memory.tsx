import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { StudyCard } from '../../core/facts';
import {
  MEMORY_DEFAULT_PAIRS,
  MEMORY_MAX_PAIRS,
  MEMORY_MIN_PAIRS,
  dealMemory,
  distinctMemoryCards,
  isMemoryMatch,
  type MemoryTile
} from '../games';
import Md from './Md';
import { formatTenths } from '../modes';
import { useVisibleStopwatch } from './useVisibleInterval';
import { GameStart, RulesButton } from './GameRules';
import { TimerToggle } from './GameSettingsMenu';
import { useGameSettings } from '../gameShared';
import '../styles/memory.css';

/** How long a wrong pair stays face up before it flips back. */
const FLIP_BACK_MS = 900;
/** Visible play time in tenths, before the first preview and between previews. */
const FIRST_PREVIEW_AT = 150;
const NEXT_PREVIEW_DELAY = 200;
/** Tiles per grid row when the layout can't be read (tests): ArrowUp and ArrowDown step one row. */
const COLS = 4;
/** The grid's columns as laid out (three on a phone, four wider). */
const columnsOf = (grid: HTMLElement): number => {
  // A laid-out grid reports one pixel width per column ("120px 120px 120px").
  const tracks = typeof getComputedStyle === 'function' ? (getComputedStyle(grid).gridTemplateColumns.match(/[\d.]+px/g) ?? []) : [];
  return tracks.length || COLS;
};

/** Card text as an accessible name, without Markdown markers. */
const plainText = (text: string) => text.replace(/[*_`$]/g, '').replace(/\s+/g, ' ').trim();

type Props = {
  cards: readonly StudyCard[];
  /** Best time for this set, in tenths of a second. */
  best: number | null;
  /** Report a completed round only when the timer is on. */
  onFinish: (tenths: number) => void;
  /** Leave the game for the set's home. */
  onExit?: () => void;
  /** Injected for tests; defaults to Math.random. */
  random?: () => number;
};

/**
 * Memory: a face-down concentration board. Flip two tiles; a card's term
 * and its definition stay face up as a pair, anything else flips back.
 * Pairs are on the client by design (SEC-1: game mode, like Match), but a
 * face-down tile only exposes text when it has earned a definition preview.
 */
export default function Memory({ cards, best, onFinish, onExit, random = Math.random }: Props) {
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [pairChoice, setPairChoice] = useState(MEMORY_DEFAULT_PAIRS);
  const [tiles, setTiles] = useState<MemoryTile[]>([]);
  const [matched, setMatched] = useState<Set<string>>(new Set());
  const [flipped, setFlipped] = useState<string[]>([]);
  const [previews, setPreviews] = useState<{ key: string; at: number }[]>([]);
  const [checking, setChecking] = useState(false);
  const [moves, setMoves] = useState(0);
  const [cue, setCue] = useState('');
  const [active, setActive] = useState(0);
  const [final, setFinal] = useState<{ tenths: number | null; moves: number; record: boolean } | null>(null);
  const { elapsed, reset, tenths: elapsedTenths } = useVisibleStopwatch(phase === 'playing');
  const [settings, updateSettings] = useGameSettings();
  const finished = useRef(false);
  const flipTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tileRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const usable = useMemo(() => distinctMemoryCards(cards), [cards]);
  const canLarge = usable.length >= MEMORY_MAX_PAIRS;
  const pairs = tiles.length / 2;

  const dismiss = useCallback(() => {
    if (flipTimer.current) clearTimeout(flipTimer.current);
    flipTimer.current = undefined;
    setFlipped([]);
    setChecking(false);
  }, []);

  useEffect(() => () => {
    if (flipTimer.current) clearTimeout(flipTimer.current);
  }, []);

  useEffect(() => {
    if (phase === 'playing') tileRefs.current[0]?.focus();
  }, [phase]);

  useEffect(() => {
    // Preview at most one definition on small boards and two on big boards.
    // Wait for a clean turn so the board never changes under a selection.
    const limit = pairs < MEMORY_DEFAULT_PAIRS ? 1 : 2;
    const last = previews.at(-1);
    const at = last ? last.at + NEXT_PREVIEW_DELAY : FIRST_PREVIEW_AT;
    if (phase !== 'playing' || flipped.length || pairs - matched.size < 2 || previews.length >= limit || elapsed < at) return;
    const tile = tiles.find((t) => t.side === 'definition' && !matched.has(t.cardId) && !previews.some((p) => p.key === t.key));
    if (tile) setPreviews([...previews, { key: tile.key, at: elapsed }]);
  }, [elapsed, flipped.length, matched, pairs, phase, previews, tiles]);

  const finish = (movesDone: number) => {
    if (finished.current) return;
    finished.current = true;
    const tenths = settings.timer ? elapsedTenths() : null;
    setFinal({ tenths, moves: movesDone, record: tenths !== null && (best === null || tenths < best) });
    setPhase('done');
    if (tenths !== null) onFinish(tenths);
  };

  const flip = (tile: MemoryTile) => {
    if (phase !== 'playing') return;
    // During the flip-back pause any click only ends the pause; it never
    // flips a third tile, and the next click starts the next move.
    if (checking) {
      dismiss();
      return;
    }
    if (matched.has(tile.cardId)) return;
    if (flipped.length === 0) {
      setFlipped([tile.key]);
      return;
    }
    // Clicking the one face-up tile again leaves it up.
    if (flipped[0] === tile.key) return;
    const first = tiles.find((t) => t.key === flipped[0]);
    if (!first) return;
    const nextMoves = moves + 1;
    setMoves(nextMoves);
    if (isMemoryMatch(first, tile)) {
      const nextMatched = new Set(matched).add(tile.cardId);
      setMatched(nextMatched);
      setFlipped([]);
      setCue('Match!');
      if (nextMatched.size === pairs) {
        finish(nextMoves);
      } else {
        // Matched tiles leave the tab order, so land the roving stop (and
        // focus) on the next tile still in play.
        const nextIndex = tiles.findIndex((t) => !nextMatched.has(t.cardId));
        if (nextIndex >= 0) {
          setActive(nextIndex);
          tileRefs.current[nextIndex]?.focus();
        }
      }
      return;
    }
    setFlipped([first.key, tile.key]);
    setChecking(true);
    setCue('Not a match');
    flipTimer.current = setTimeout(dismiss, FLIP_BACK_MS);
  };

  const start = () => {
    if (flipTimer.current) clearTimeout(flipTimer.current);
    flipTimer.current = undefined;
    tileRefs.current = [];
    setTiles(dealMemory(cards, random, pairChoice));
    setMatched(new Set());
    setFlipped([]);
    setPreviews([]);
    setChecking(false);
    setMoves(0);
    setCue('');
    setActive(0);
    setFinal(null);
    finished.current = false;
    reset();
    setPhase('playing');
  };

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const count = tiles.length;
    if (!count) return;
    const cols = columnsOf(event.currentTarget);
    const step =
      event.key === 'ArrowRight' ? 1
      : event.key === 'ArrowLeft' ? -1
      : event.key === 'ArrowDown' ? cols
      : event.key === 'ArrowUp' ? -cols
      : 0;
    if (!step) return;
    event.preventDefault();
    // Matched tiles are not stops: step over them in the arrow's direction.
    let next = active;
    for (let tried = 0; tried < count; tried += 1) {
      next = (((next + step) % count) + count) % count;
      if (!matched.has(tiles[next]!.cardId)) break;
    }
    setActive(next);
    tileRefs.current[next]?.focus();
  };

  if (usable.length < MEMORY_MIN_PAIRS) {
    return (
      <section className="card sheet" aria-label="Memory">
        <p className="meta">Memory needs at least three cards with different terms and definitions.</p>
      </section>
    );
  }

  const pairsChoice = canLarge && (
    <fieldset className="memory-pairs">
      <legend>Pairs</legend>
      {[MEMORY_DEFAULT_PAIRS, MEMORY_MAX_PAIRS].map((count) => (
        <label key={count}>
          <input type="radio" name="memory-pairs" value={count} checked={pairChoice === count} onChange={() => setPairChoice(count)} />
          {count} pairs
        </label>
      ))}
    </fieldset>
  );

  if (phase === 'ready') {
    return (
      <GameStart game="memory" onStart={start} onExit={onExit} best={!settings.timer || best === null ? null : formatTenths(best)}>
        {pairsChoice}
        <TimerToggle settings={settings} onChange={updateSettings} />
      </GameStart>
    );
  }

  if (phase === 'done' && final) {
    return (
      <section className="memory-intro card sheet" aria-label="Memory">
        {final.tenths === null ? (
          <h3 className="card-title" role="status">All pairs matched.</h3>
        ) : (
          <>
            <p className="display-num" role="status">{formatTenths(final.tenths)}</p>
            <h3 className="card-title">{final.record ? 'New best time.' : `Best: ${formatTenths(best ?? final.tenths)}`}</h3>
          </>
        )}
        <p className="meta">
          {final.moves} {final.moves === 1 ? 'move' : 'moves'} · {pairs} pairs
        </p>
        {pairsChoice}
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

  // Face-up tiles in full, below the grid: the tile face itself clamps long
  // text to keep every tile the same size, so a flipped tile's whole text is
  // readable here (and on hover via the tile's title).
  const faceUpTiles = tiles.filter((tile) => flipped.includes(tile.key));

  return (
    <section className="memory-game" aria-label="Memory">
      <div className="memory-bar">
        <span className="display-num memory-time" aria-hidden="true">
          {settings.timer ? formatTenths(elapsed) : <>{matched.size} / {pairs}</>}
        </span>
        <span className="meta">
          {matched.size} / {pairs} pairs · {moves} {moves === 1 ? 'move' : 'moves'}
        </span>
        <span className="game-bar-actions">
          <RulesButton game="memory" />
          <TimerToggle settings={settings} onChange={updateSettings} />
          {onExit && (
            <button type="button" className="btn btn-outline btn-sm" onClick={onExit}>
              Exit
            </button>
          )}
        </span>
      </div>
      <p className="sr-only" aria-live="polite">
        {cue}
      </p>
      <p className="sr-only" aria-live="polite">
        {previews.length > 0 && `Card ${tiles.findIndex((tile) => tile.key === previews.at(-1)?.key) + 1} now shows its definition.`}
      </p>
      <div className="memory-grid" onKeyDown={onGridKey}>
        {tiles.map((tile, i) => {
          const isMatched = matched.has(tile.cardId);
          const isUp = flipped.includes(tile.key);
          const faceUp = isUp || isMatched;
          const preview = !faceUp && previews.some((p) => p.key === tile.key);
          const sideLabel = tile.side === 'term' ? 'Term' : 'Definition';
          const label = !faceUp
            ? `Card ${i + 1}, face down${preview ? `, definition preview: ${plainText(tile.text)}` : ''}`
            : isMatched
              ? `Card ${i + 1}, ${sideLabel}: ${plainText(tile.text)}, matched`
              : `Card ${i + 1}, ${sideLabel}: ${plainText(tile.text)}`;
          const className = [
            'memory-tile',
            faceUp ? 'is-flipped' : '',
            preview ? 'has-preview' : '',
            isMatched ? 'is-matched' : '',
            checking && isUp ? 'is-wrong' : ''
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button
              key={tile.key}
              type="button"
              ref={(el) => {
                tileRefs.current[i] = el;
              }}
              className={className}
              aria-label={label}
              aria-disabled={isMatched || undefined}
              title={faceUp || preview ? plainText(tile.text) : undefined}
              tabIndex={isMatched ? -1 : i === active ? 0 : -1}
              data-card-id={tile.cardId}
              data-side={tile.side}
              data-index={i}
              onClick={() => flip(tile)}
              onFocus={() => setActive(i)}
            >
              <span className="memory-inner">
                <span className="memory-face memory-back" aria-hidden="true">
                  {preview ? (
                    <>
                      <span className="memory-side">Definition</span>
                      <span className="memory-text"><Md>{tile.text}</Md></span>
                    </>
                  ) : <span className="memory-back-mark">?</span>}
                </span>
                <span className={`memory-face memory-front is-${tile.side}`} aria-hidden="true">
                  <span className="memory-side">{sideLabel}</span>
                  <span className="memory-text">
                    <Md>{tile.text}</Md>
                  </span>
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {faceUpTiles.length > 0 && (
        <div className="memory-detail" aria-label="Face-up tiles">
          {faceUpTiles.map((tile) => (
            <p key={tile.key}>
              <span className="memory-side">{tile.side === 'term' ? 'Term' : 'Definition'}</span>
              <Md>{tile.text}</Md>
            </p>
          ))}
        </div>
      )}
    </section>
  );
}

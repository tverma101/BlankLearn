import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { StudyCard } from '../../core/facts';
import { formatTenths } from '../modes';
import Md from './Md';
import { useVisibleStopwatch } from './useVisibleInterval';
import GameFrame, { GameMessage } from './GameFrame';
import { MatchDone, MatchOptions, matchReady, pairCount, pairPips, type MatchBoardProps } from './MatchParts';
import { useGameSettings } from '../gameShared';
import '../styles/match.css';

export { formatTenths };

/** Pairs per game. */
export const MATCH_PAIRS = 6;
/** Wrong pair penalty, in tenths of a second. */
const PENALTY = 10;

type Tile = { key: string; cardId: string; side: 'term' | 'definition'; text: string };

type Props = MatchBoardProps & {
  cards: readonly StudyCard[];
  /** Best time for this set, in tenths of a second. */
  best: number | null;
  /** Called with the time of a finished round, only when the timer is on. */
  onFinish: (tenths: number) => void;
  /** Injected for tests; defaults to Math.random. */
  random?: () => number;
};

function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

/** Cards usable as pairs: no two share a term or a definition, so every tile text is unique on its side. */
function distinctPairs(cards: readonly StudyCard[]): StudyCard[] {
  const terms = new Set<string>();
  const definitions = new Set<string>();
  return cards.filter((card) => {
    if (terms.has(card.term) || definitions.has(card.definition)) return false;
    terms.add(card.term);
    definitions.add(card.definition);
    return true;
  });
}

function deal(cards: readonly StudyCard[], random: () => number): Tile[] {
  const picked = shuffle(distinctPairs(cards), random).slice(0, MATCH_PAIRS);
  const tiles = picked.flatMap((card): Tile[] => [
    { key: `${card.id}:t`, cardId: card.id, side: 'term', text: card.term },
    { key: `${card.id}:d`, cardId: card.id, side: 'definition', text: card.definition }
  ]);
  return shuffle(tiles, random);
}

/**
 * Match with the tiles face up: tap a term, then its definition. Right pairs
 * disappear; a wrong pair adds a second to a timed round. Pairs are on the client by design (SEC-1: game mode).
 */
export default function Match({ cards, best, onFinish, onExit, tiles: tilesChoice, panel, random = Math.random }: Props) {
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const [wrong, setWrong] = useState<string[]>([]);
  const [misses, setMisses] = useState(0);
  const [timedMisses, setTimedMisses] = useState(0);
  const [cue, setCue] = useState('');
  const [final, setFinal] = useState<{ tenths: number | null; record: boolean } | null>(null);
  const [settings, updateSettings] = useGameSettings();
  const { elapsed, reset, tenths: elapsedTenths } = useVisibleStopwatch(phase === 'playing' && settings.timer);
  const grid = useRef<HTMLDivElement>(null);
  const sideId = useId();

  const start = () => {
    setTiles(deal(cards, random));
    setSelected(null);
    setCleared(new Set());
    setWrong([]);
    setMisses(0);
    setTimedMisses(0);
    setCue('');
    setFinal(null);
    reset();
    setPhase('playing');
  };

  useEffect(() => {
    if (phase === 'playing') grid.current?.querySelector<HTMLButtonElement>('button')?.focus();
  }, [phase]);

  useEffect(() => {
    if (wrong.length === 0) return;
    const timer = setTimeout(() => setWrong([]), 450);
    return () => clearTimeout(timer);
  }, [wrong]);

  const pairs = tiles.length / 2;

  const pick = (tile: Tile) => {
    if (phase !== 'playing' || cleared.has(tile.cardId)) return;
    if (selected === null) {
      setSelected(tile.key);
      return;
    }
    if (selected === tile.key) {
      setSelected(null);
      return;
    }
    const first = tiles.find((t) => t.key === selected);
    setSelected(null);
    if (first && first.cardId === tile.cardId) {
      const next = new Set(cleared).add(tile.cardId);
      setCleared(next);
      setCue(`Matched. ${pairs - next.size} left.`);
      if (next.size === pairs) {
        const tenths = settings.timer ? elapsedTenths() + timedMisses * PENALTY : null;
        setFinal({ tenths, record: tenths !== null && (best === null || tenths < best) });
        setPhase('done');
        if (tenths !== null) onFinish(tenths);
      } else {
        // Keep keyboard focus in the grid after the pair disappears.
        requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus());
      }
      return;
    }
    setWrong([selected, tile.key]);
    setMisses((n) => n + 1);
    if (settings.timer) setTimedMisses((n) => n + 1);
    setCue(settings.timer ? 'Not a pair. Plus one second.' : 'Not a pair.');
  };

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    const buttons = Array.from(grid.current?.querySelectorAll<HTMLButtonElement>('button:not([disabled])') ?? []);
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = buttons[(index + step + buttons.length) % buttons.length];
    if (next) {
      event.preventDefault();
      next.focus();
    }
  };

  const usable = useMemo(() => distinctPairs(cards).length, [cards]);
  if (usable < 2) {
    return (
      <GameMessage game="match" onBack={onExit}>
        <p>Match needs at least two cards with different terms and definitions.</p>
      </GameMessage>
    );
  }

  const missed = misses ? `${misses} ${misses === 1 ? 'miss' : 'misses'}` : null;
  const playing = phase === 'playing';
  const frame = {
    game: 'match',
    panel,
    onBack: onExit ?? (phase === 'ready' ? undefined : () => setPhase('ready')),
    options: <MatchOptions tiles={tilesChoice} settings={settings} onChange={updateSettings} />
  } as const;

  if (phase === 'ready') {
    return <GameFrame {...frame} ready={{ how: 'Tap a term, then its definition. Clear every pair.', ...matchReady(Math.min(MATCH_PAIRS, usable), settings.timer ? best : null, start) }} />;
  }

  if (phase === 'done' && final) {
    return (
      <GameFrame {...frame}>
        <MatchDone {...final} best={best} pairs={pairs} note={missed ?? 'No misses'} onAgain={start} onExit={onExit} />
      </GameFrame>
    );
  }

  return (
    <GameFrame
      {...frame}
      className="match-game"
      pips={pairPips(cleared.size, pairs)}
      count={pairCount(cleared.size, pairs)}
      clock={playing && settings.timer ? formatTenths(elapsed + timedMisses * PENALTY) : null}
      note={missed && settings.timer && timedMisses > 0 ? `${missed} (+${(timedMisses * PENALTY) / 10}s)` : missed}
    >
      <p className="sr-only" aria-live="polite">
        {cue}
      </p>
      {/* Sighted players tell the sides apart by weight; screen readers hear it. */}
      <span id={`${sideId}-term`} hidden>
        Term
      </span>
      <span id={`${sideId}-definition`} hidden>
        Definition
      </span>
      <div className="match-grid" ref={grid} onKeyDown={onGridKey}>
        {tiles.map((tile) => {
          const gone = cleared.has(tile.cardId);
          return (
            <button
              key={tile.key}
              type="button"
              className={`match-tile${selected === tile.key ? ' is-selected' : ''}${wrong.includes(tile.key) ? ' is-wrong' : ''}${gone ? ' is-gone' : ''} is-${tile.side}`}
              aria-pressed={selected === tile.key}
              aria-describedby={`${sideId}-${tile.side}`}
              disabled={gone}
              aria-hidden={gone || undefined}
              onClick={() => pick(tile)}
            >
              <Md>{tile.text}</Md>
            </button>
          );
        })}
      </div>
    </GameFrame>
  );
}

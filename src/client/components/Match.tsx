import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { StudyCard } from '../../core/facts';
import { formatTenths } from '../modes';
import Md from './Md';
import { useVisibleStopwatch } from './useVisibleInterval';
import { GameStart, RulesButton } from './GameRules';
import { TimerToggle } from './GameSettingsMenu';
import { useGameSettings } from '../gameShared';

export { formatTenths };

/** Pairs per game. */
export const MATCH_PAIRS = 6;
/** Wrong pair penalty, in tenths of a second. */
const PENALTY = 10;

type Tile = { key: string; cardId: string; side: 'term' | 'definition'; text: string };

type Props = {
  cards: readonly StudyCard[];
  /** Best time for this set, in tenths of a second. */
  best: number | null;
  onFinish: (tenths: number) => void;
  /** Leave the game for the set's home. */
  onExit?: () => void;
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
  const picked = distinctPairs(shuffle(cards, random)).slice(0, MATCH_PAIRS);
  const tiles = picked.flatMap((card): Tile[] => [
    { key: `${card.id}:t`, cardId: card.id, side: 'term', text: card.term },
    { key: `${card.id}:d`, cardId: card.id, side: 'definition', text: card.definition }
  ]);
  return shuffle(tiles, random);
}

/**
 * Match: tap a term, then its definition. Right pairs disappear; a wrong pair
 * adds a second. Pairs are on the client by design (SEC-1: game mode).
 */
export default function Match({ cards, best, onFinish, onExit, random = Math.random }: Props) {
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const [wrong, setWrong] = useState<string[]>([]);
  const [penalty, setPenalty] = useState(0);
  const [cue, setCue] = useState('');
  const [final, setFinal] = useState<{ tenths: number; record: boolean } | null>(null);
  const { elapsed, reset, tenths: elapsedTenths } = useVisibleStopwatch(phase === 'playing');
  const [settings, updateSettings] = useGameSettings();
  const grid = useRef<HTMLDivElement>(null);
  const sideId = useId();

  const start = () => {
    setTiles(deal(cards, random));
    setSelected(null);
    setCleared(new Set());
    setWrong([]);
    setPenalty(0);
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
        const tenths = elapsedTenths() + penalty;
        const record = best === null || tenths < best;
        setFinal({ tenths, record });
        setPhase('done');
        onFinish(tenths);
      } else {
        // Keep keyboard focus in the grid after the pair disappears.
        requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus());
      }
      return;
    }
    setWrong([selected, tile.key]);
    setPenalty((p) => p + PENALTY);
    setCue('Not a pair. Plus one second.');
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

  if (distinctPairs(cards).length < 2) {
    return (
      <section className="card sheet" aria-label="Match">
        <p className="meta">Match needs at least two cards with different terms and definitions.</p>
      </section>
    );
  }

  if (phase === 'ready') {
    return <GameStart game="match" onStart={start} onExit={onExit} best={best === null ? null : formatTenths(best)} />;
  }

  if (phase === 'done' && final) {
    return (
      <section className="match-intro card sheet" aria-label="Match">
        <p className="display-num" role="status">
          {formatTenths(final.tenths)}
        </p>
        <h3 className="card-title">{final.record ? 'New best time.' : `Best: ${formatTenths(best ?? final.tenths)}`}</h3>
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

  return (
    <section className="match-game" aria-label="Match">
      <div className="match-bar">
        <span className="display-num match-time" aria-hidden="true">
          {settings.timer ? formatTenths(elapsed + penalty) : <>{cleared.size} / {pairs}</>}
        </span>
        <span className="meta">
          {cleared.size} / {pairs} pairs{penalty > 0 && ` · +${penalty / 10}s`}
        </span>
        <span className="game-bar-actions">
          <RulesButton game="match" />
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
    </section>
  );
}

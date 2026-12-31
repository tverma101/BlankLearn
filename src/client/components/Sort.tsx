import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { StudyCard } from '../../core/facts';
import { fromField, moveFocus, ROUND_SIZES, useGameSettings, type GameProps } from '../gameShared';
import { buildSortRound, SORT_NEEDS, sortGroups, sortPoints, sortRoundLength, sortTries, topicShortfall, type SortBoard } from '../sort';
import { isDrawable } from '../tileWords';
import GameFrame, { GameDone, GameMessage, MissedList, type Pip } from './GameFrame';
import { GameOption } from './GameOptions';
import Md from './Md';
import SortTopics from './SortTopics';
import '../styles/sort.css';

/** Where a term went: right (first or second try), or shown after the tries ran out. */
type Placed = { id: string; group: number; shown: boolean };
type Wrong = { id: string; group: number; out: boolean; at: number };
type Final = { score: number; correct: number; total: number; missed: StudyCard[]; record: boolean };

/** A press that moves less than this is a tap. */
const DRAG_PX = 7;

/** A term let go while the finger still moves counts as a page flick in Chromium, which then drops the click of the next tap, wherever it lands. */
const notAScroll = (event: TouchEvent) => {
  if (event.cancelable && (event.target as Element).closest('.sort-term')) event.preventDefault();
};

/**
 * Sort: the headings in the learner's notes, or the topics on the cards, are the groups, and each term goes
 * under the one it came from. Tap a term and then a group, drag it there, or
 * use the arrow keys and the group's number.
 */
export default function Sort({ cards, notes, onTopics, onAskTopics, best, onAnswered, onFinish, onRoundDone, onExit, random = Math.random }: GameProps) {
  const [settings, changeSettings] = useGameSettings();
  const groups = useMemo(() => sortGroups(cards, notes), [cards, notes]);
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [editingTopics, setEditingTopics] = useState(false);
  const [boards, setBoards] = useState<Array<SortBoard<StudyCard>>>([]);
  const [at, setAt] = useState(0);
  const [placed, setPlaced] = useState<Placed[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  /** Groups already tried for each term on this board. */
  const [tried, setTried] = useState<Record<string, number[]>>({});
  const [wrong, setWrong] = useState<Wrong | null>(null);
  const [results, setResults] = useState<Array<'done' | 'missed'>>([]);
  const [score, setScore] = useState(0);
  const [final, setFinal] = useState<Final | null>(null);
  const [drag, setDrag] = useState<{ id: string; x: number; y: number; over: number | null } | null>(null);
  const press = useRef<{ id: string; pointerId: number; x: number; y: number; moved: boolean } | null>(null);
  const missed = useRef<StudyCard[]>([]);
  const tray = useRef<HTMLDivElement>(null);
  /** By hand: React's own touchmove listeners are passive, so they cannot stop a scroll. */
  const trayRef = useCallback((node: HTMLDivElement | null) => {
    tray.current = node;
    node?.addEventListener('touchmove', notAScroll, { passive: false });
  }, []);
  const next = useRef<HTMLButtonElement>(null);

  const board = boards[at];
  const isPlaced = (id: string) => placed.some((p) => p.id === id);
  const waiting = board?.tiles.filter((tile) => !isPlaced(tile.card.id)) ?? [];
  const boardDone = phase === 'playing' && Boolean(board) && waiting.length === 0;
  const total = boards.reduce((n, b) => n + b.tiles.length, 0);

  const deal = (index: number, dealt = boards) => {
    setAt(index);
    setPlaced([]);
    setTried({});
    setWrong(null);
    setDrag(null);
    press.current = null;
    setSelected(dealt[index]?.tiles[0]?.card.id ?? null);
  };

  const start = () => {
    const dealt = buildSortRound(groups, settings.roundSize, random);
    if (!dealt.length) return;
    missed.current = [];
    setBoards(dealt);
    setResults([]);
    setScore(0);
    setFinal(null);
    deal(0, dealt);
    setPhase('playing');
  };

  const goOn = () => {
    if (at + 1 < boards.length) return deal(at + 1);
    const correct = total - missed.current.length;
    setFinal({ score, correct, total, missed: missed.current, record: score > (best ?? 0) });
    setPhase('done');
    onFinish?.(score);
    onRoundDone?.({ correct, total, missed: missed.current.map((card) => card.id) });
  };

  const exit = () => {
    setPhase('ready');
    onExit?.();
  };

  const place = (id: string | null, group: number) => {
    const tile = waiting.find((t) => t.card.id === id);
    if (!board || !tile || group < 0 || group >= board.titles.length) return;
    const before = tried[tile.card.id] ?? [];
    // A group it was already turned away from: pressing it again is not another try.
    if (before.includes(group)) return;
    const right = group === tile.group;
    const out = !right && before.length + 1 >= sortTries(board.titles.length);
    if (!right && !before.length) {
      missed.current = [...missed.current, tile.card];
      onAnswered?.(tile.card.id, 'missed');
    }
    if (!right) {
      setWrong({ id: tile.card.id, group, out, at: (wrong?.at ?? 0) + 1 });
      setTried({ ...tried, [tile.card.id]: [...before, group] });
      setSelected(tile.card.id);
      if (!out) return;
    } else {
      setScore(score + sortPoints(before.length));
      setWrong(null);
    }
    setResults([...results, right && !before.length ? 'done' : 'missed']);
    setPlaced([...placed, { id: tile.card.id, group: tile.group, shown: out }]);
    // The term after it, or the first one still waiting.
    const index = waiting.indexOf(tile);
    setSelected((waiting[index + 1] ?? waiting.find((t) => t !== tile))?.card.id ?? null);
  };

  /* A placed term takes its button with it, and a wrong group's turns off: focus goes to the term picked next, or to Next. */
  useEffect(() => {
    if (phase !== 'playing') return;
    if (boardDone) next.current?.focus();
    else if (!document.activeElement || document.activeElement === document.body || document.activeElement.matches(':disabled')) tray.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }, [phase, at, placed, wrong, boardDone]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (fromField(event) || phase !== 'playing' || event.metaKey || event.ctrlKey || event.altKey) return;
    if (/^[1-9]$/.test(event.key)) {
      event.preventDefault();
      if (!event.repeat) place(selected, Number(event.key) - 1);
    } else moveFocus(event, tray.current);
  };

  const groupAt = (event: { clientX: number; clientY: number }): number | null => {
    const hit = document.elementFromPoint?.(event.clientX, event.clientY)?.closest('[data-group]');
    return hit ? Number(hit.getAttribute('data-group')) : null;
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>, id: string) => {
    if (event.button) return;
    press.current = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    setSelected(id);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // A pointer the browser no longer knows: tapping still works.
    }
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const held = press.current;
    if (!held || held.pointerId !== event.pointerId) return;
    if (!held.moved && Math.hypot(event.clientX - held.x, event.clientY - held.y) <= DRAG_PX) return;
    held.moved = true;
    setDrag({ id: held.id, x: event.clientX, y: event.clientY, over: groupAt(event) });
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const held = press.current;
    if (!held || held.pointerId !== event.pointerId) return;
    press.current = null;
    setDrag(null);
    const group = held.moved ? groupAt(event) : null;
    if (group !== null) place(held.id, group);
  };
  const onPointerCancel = () => {
    press.current = null;
    setDrag(null);
  };

  if (onTopics && topicShortfall(cards) === null && (editingTopics || !groups.length)) {
    return (
      <GameMessage game="sort" onBack={editingTopics && groups.length ? () => setEditingTopics(false) : onExit}>
        <SortTopics
          cards={cards}
          onAsk={onAskTopics}
          onSave={(topics) => {
            onTopics(topics);
            setEditingTopics(false);
          }}
        />
      </GameMessage>
    );
  }
  if (!groups.length) {
    return (
      <GameMessage game="sort" onBack={onExit}>
        <p>{SORT_NEEDS}, like “Molecules” and “Stages”. Add headings to your notes, or pick something else to study.</p>
      </GameMessage>
    );
  }

  const options = (
    <>
      <GameOption
        label={`Terms per round${phase === 'playing' ? ' (next round)' : ''}`}
        value={settings.roundSize}
        options={ROUND_SIZES}
        format={String}
        onPick={(roundSize) => changeSettings({ roundSize })}
      />
      {phase === 'ready' && onTopics && cards.some((card) => card.topic) && (
        <button type="button" className="btn play-quiet" onClick={() => setEditingTopics(true)}>
          Change topics
        </button>
      )}
    </>
  );

  if (phase === 'ready') {
    // The picture (ModeArt.tsx) holds two groups, turn about; the sample's words when no two have short terms to show.
    const [left, right] = groups.map((group) => group.cards.filter(isDrawable)).filter((short) => short.length >= 2);
    const shown = left && right ? [left[0]!, right[0]!, left[1]!, right[1]!] : [];
    return (
      <GameFrame
        game="sort"
        onBack={onExit}
        options={options}
        ready={{
          how: 'Which group does each term belong to?',
          numbers: [[sortRoundLength(groups, settings.roundSize), 'terms'], [groups.length, 'groups'], best === null ? null : [best, 'your best']],
          cards: shown,
          onStart: start
        }}
      />
    );
  }

  if (phase === 'done' && final) {
    return (
      <GameFrame game="sort" onBack={onExit ?? exit} options={options}>
        <GameDone
          big={final.score}
          title={final.record ? 'New best score.' : `Best: ${best ?? final.score}`}
          marks={results}
          note={`${final.correct} of ${final.total} right first time${final.missed.length ? ' · missed cards are in Review tomorrow' : ''}`}
          onAgain={start}
          onExit={onExit}
        >
          {final.missed.length > 0 && (
            <MissedList title="Worth another look" items={final.missed.map((card) => ({ id: card.id, term: <Md>{card.term}</Md>, definition: <Md>{card.definition}</Md> }))} />
          )}
        </GameDone>
      </GameFrame>
    );
  }

  const held = drag && board?.tiles.find((tile) => tile.card.id === drag.id);
  const wrongTile = wrong && board?.tiles.find((tile) => tile.card.id === wrong.id);
  const done = results.length;
  const last = placed.at(-1);
  /** For screen readers: the term just placed and its group. */
  const lastRight = last && board ? `${board.tiles.find((tile) => tile.card.id === last.id)?.card.term} is under ${board.titles[last.group]}` : null;

  return (
    <GameFrame
      game="sort"
      onBack={exit}
      options={options}
      pips={Array.from({ length: total }, (_, i): Pip => results[i] ?? (i === done ? 'now' : 'todo'))}
      count={`${Math.min(done + 1, total)} of ${total}`}
      score={score}
      onKeyDown={onKeyDown}
    >
      {board && (
        <div className="sort-table" key={at}>
          <div className="sort-groups" data-count={board.titles.length}>
            {board.titles.map((title, group) => {
              const here = placed.filter((p) => p.group === group);
              const isWrong = wrong?.group === group;
              const turnedAway = Boolean(selected && tried[selected]?.includes(group));
              return (
                <section key={title} className={`sort-group${drag?.over === group ? ' is-over' : ''}${isWrong ? ' is-wrong' : ''}${turnedAway ? ' is-out' : ''}`} data-group={group}>
                  <h3 id={`sort-group-${group}`}>
                    <span>
                      <Md>{title}</Md>
                    </span>
                    <kbd aria-hidden="true">{group + 1}</kbd>
                  </h3>
                  <button type="button" className="sort-drop" aria-labelledby={`sort-group-${group}`} disabled={boardDone || turnedAway} onClick={() => place(selected, group)} />
                  <ul>
                    {here.map((p) => (
                      <li key={p.id} className={p.shown ? 'is-shown' : undefined}>
                        <Md>{board.tiles.find((tile) => tile.card.id === p.id)?.card.term ?? ''}</Md>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
          <div className="sort-said" role="status">
            {!wrongTile && lastRight && <span className="sr-only">Right: {lastRight}</span>}
            {wrongTile && (
              <p key={wrong.at}>
                <b>
                  {wrong.out ? (
                    <>
                      That one goes under <Md>{board.titles[wrongTile.group] ?? ''}</Md>.
                    </>
                  ) : (
                    <>
                      Not <Md>{board.titles[wrong.group] ?? ''}</Md>. Try again.
                    </>
                  )}
                </b>{' '}
                <Md>{wrongTile.card.term}</Md>: <Md>{wrongTile.card.definition}</Md>
              </p>
            )}
          </div>
          {boardDone ? (
            <div className="sort-tray">
              <button type="button" ref={next} className="play-main" onClick={goOn}>
                {at + 1 < boards.length ? 'Next' : 'Finish'}
              </button>
            </div>
          ) : (
            <div className="sort-tray" ref={trayRef} role="group" aria-label="Terms to sort">
              {waiting.map(({ card }) => (
                <button
                  key={card.id}
                  type="button"
                  className={`sort-term${drag?.id === card.id ? ' is-lifted' : ''}`}
                  aria-pressed={selected === card.id}
                  onClick={() => setSelected(card.id)}
                  onFocus={() => setSelected(card.id)}
                  onPointerDown={(event) => onPointerDown(event, card.id)}
                  onPointerMove={onPointerMove}
                  onPointerUp={onPointerUp}
                  onPointerCancel={onPointerCancel}
                >
                  <Md>{card.term}</Md>
                </button>
              ))}
            </div>
          )}
          {held && (
            <div className="sort-term sort-ghost" style={{ left: drag.x, top: drag.y }} aria-hidden="true">
              <Md>{held.card.term}</Md>
            </div>
          )}
        </div>
      )}
    </GameFrame>
  );
}

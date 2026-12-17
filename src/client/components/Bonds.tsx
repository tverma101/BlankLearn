import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react';
import type { StudyCard } from '../../core/facts';
import {
  BOND_ORDERS,
  BOND_SYMBOL,
  BOND_LABEL,
  BOND_MAX_PAIRS,
  BOND_MIN_PAIRS,
  BREAK_TEMPERATURES,
  CALM_HEAT_STEP_C,
  DENATURE_END_C,
  DENATURE_START_C,
  LAST_BREAK_C,
  QUICK_MS,
  bondCounts,
  bondOrderFor,
  bondUsablePairs,
  bondsEligible,
  breaksAtTemperature,
  dealBonds,
  elementTileColors,
  firstElementSymbol,
  formulaTokens,
  scoreBonds,
  speedBonusFor,
  stabilityPercent,
  temperatureAt,
  upgrade,
  type BondOrder,
  type BondPiece
} from '../bonds';
import { moveFocus, useCalmMode, type GameProps } from '../gameShared';
import Md from './Md';
import '../styles/bonds.css';

type Props = GameProps & {
  /** Start in calm mode (no clock, no shake/pop animation). Defaults to the system setting. */
  reducedMotion?: boolean;
};

/** How long a repelled pair shakes before it settles. */
const REPEL_MS = 500;
/** How long a just-scattered piece keeps its pop animation class. */
const SCATTER_MS = 650;
/** Pointer travel before a press becomes a drag rather than a tap. */
const DRAG_THRESHOLD_PX = 6;

type Final = {
  score: number;
  stability: number;
  counts: ReturnType<typeof bondCounts>;
  record: boolean;
  /** Cards missed at least once, or ending on the weakest interaction (a hydrogen bond) or still broken. */
  weakCards: StudyCard[];
};

/** Card text with formula digits as subscripts when the whole text is a plain formula; Markdown otherwise. */
function PieceText({ text }: { text: string }) {
  const tokens = formulaTokens(text);
  if (!tokens) return <Md>{text}</Md>;
  return (
    <span className="bond-formula">
      {tokens.map((token, i) =>
        token.kind === 'element' ? (
          <span key={i}>
            {token.symbol}
            {token.subscript && <sub>{token.subscript}</sub>}
          </span>
        ) : (
          <span key={i} className="bond-charge">
            {token.text}
          </span>
        )
      )}
    </span>
  );
}

/**
 * Bond Lab: join each term piece to its definition piece to form a molecule.
 * Sure, quick joins make strong interactions (a disulfide bridge S–S),
 * hesitant ones weak ones (a hydrogen bond ···). Then the heat rises and
 * the weakest interactions denature: their pieces scatter back to the
 * bench to be re-formed, one rung stronger each time. Disulfide bridges
 * hold — heat alone does not break that covalent link. Pairs are on the
 * client by design (SEC-1: game modes, like Match); a miss goes to spaced
 * review at most once per card per round, recorded for the term piece's card.
 */
export default function Bonds({ cards, best, onAnswered, onFinish, onRoundDone, random = Math.random, now = Date.now, reducedMotion }: Props) {
  const [phase, setPhase] = useState<'ready' | 'playing' | 'done'>('ready');
  const [subphase, setSubphase] = useState<'synthesis' | 'denature'>('synthesis');
  const [dealCards, setDealCards] = useState<StudyCard[]>([]);
  const [dealPieces, setDealPieces] = useState<BondPiece[]>([]);
  const [bonded, setBonded] = useState<Map<string, BondOrder>>(new Map());
  const [brokenOrders, setBrokenOrders] = useState<Record<string, BondOrder>>({});
  const [missCounts, setMissCounts] = useState<Record<string, number>>({});
  const [selected, setSelected] = useState<string | null>(null);
  const [wrongKeys, setWrongKeys] = useState<string[]>([]);
  const [scatteredKeys, setScatteredKeys] = useState<string[]>([]);
  const [tempC, setTempC] = useState(DENATURE_START_C);
  const [cue, setCue] = useState('');
  const [dragState, setDragState] = useState<{ key: string; dx: number; dy: number } | null>(null);
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const [final, setFinal] = useState<Final | null>(null);
  const [calm, toggleCalm] = useCalmMode(reducedMotion);

  const missedRef = useRef<Set<string>>(new Set());
  const finishedRef = useRef(false);
  const startedAtRef = useRef(0);
  const lastActionRef = useRef(0);
  const heatMsRef = useRef(0);
  const lastHeatRef = useRef(0);
  const wrongTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scatterTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dragRef = useRef<{ key: string; startX: number; startY: number; dragging: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  const benchRef = useRef<HTMLDivElement>(null);
  const bestRef = useRef(best);
  bestRef.current = best;
  const sideId = useId();

  const pieceByKey = useMemo(() => new Map(dealPieces.map((p) => [p.key, p])), [dealPieces]);
  const benchPieces = useMemo(() => dealPieces.filter((p) => !bonded.has(p.cardId)), [dealPieces, bonded]);
  const total = dealCards.length;

  const focusBenchSoon = () => {
    window.setTimeout(() => {
      if (benchRef.current && !benchRef.current.contains(document.activeElement)) {
        benchRef.current.querySelector<HTMLButtonElement>('button:not([disabled])')?.focus();
      }
    }, 0);
  };

  const finishGame = () => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const orders = dealCards.map((card) => bonded.get(card.id) ?? null);
    const bonus = calm ? 0 : speedBonusFor(now() - startedAtRef.current);
    const score = scoreBonds(orders, bonus);
    const missed = [...missedRef.current];
    const weakCards = dealCards.filter((card) => {
      const order = bonded.get(card.id);
      return missedRef.current.has(card.id) || order === undefined || order === 'hydrogen';
    });
    setFinal({
      score,
      stability: stabilityPercent(orders),
      counts: bondCounts(orders),
      record: score > (bestRef.current ?? -1),
      weakCards
    });
    setPhase('done');
    setSelected(null);
    onFinish?.(score);
    // Every card the result screen calls weak goes to review, not only the
    // ones with a wrong attempt: broken/unrebuilt and hydrogen bonds too (#353).
    // The attempted misses were reported when they happened; the rest are
    // reported here, once each, so the Review queue matches the done screen.
    const weakOnlyIds = weakCards.map((card) => card.id).filter((id) => !missed.includes(id));
    for (const id of weakOnlyIds) onAnswered?.(id, 'missed');
    const missedIds = [...missed, ...weakOnlyIds];
    onRoundDone?.({ correct: total - missedIds.length, total, missed: missedIds });
  };
  const finishRef = useRef(finishGame);
  finishRef.current = finishGame;

  const raiseHeat = (step: number = CALM_HEAT_STEP_C) => {
    setTempC((t) => Math.min(DENATURE_END_C, t + step));
  };

  /** Break whatever the current temperature can no longer hold, and end the round when nothing more can break. */
  useEffect(() => {
    if (phase !== 'playing' || subphase !== 'denature') return;
    const breaking = dealCards.filter((card) => {
      const order = bonded.get(card.id);
      return order !== undefined && breaksAtTemperature(order, tempC);
    });
    if (breaking.length > 0) {
      const next = new Map(bonded);
      const broken: Record<string, BondOrder> = {};
      const scattered: string[] = [];
      for (const card of breaking) {
        broken[card.id] = next.get(card.id)!;
        next.delete(card.id);
        for (const piece of dealPieces) if (piece.cardId === card.id) scattered.push(piece.key);
      }
      setBonded(next);
      setBrokenOrders((prev) => ({ ...prev, ...broken }));
      if (!calm) {
        setScatteredKeys(scattered);
        if (scatterTimer.current) clearTimeout(scatterTimer.current);
        scatterTimer.current = setTimeout(() => setScatteredKeys([]), SCATTER_MS);
      }
      setCue(
        `At ${Math.round(tempC)}°C, ${breaking.length} weak interaction${breaking.length === 1 ? '' : 's'} broke. Rebuild ${breaking.length === 1 ? 'it' : 'them'} before the heat peaks.`
      );
      return;
    }
    if (tempC >= DENATURE_END_C || (tempC >= LAST_BREAK_C && bonded.size === total && total > 0)) {
      finishRef.current();
    }
  }, [phase, subphase, tempC, bonded, calm, dealCards, dealPieces, total]);

  /** The denaturing clock: temperature from active (visible) time only, so a hidden tab pauses the heat. */
  useEffect(() => {
    if (phase !== 'playing' || subphase !== 'denature' || calm) return;
    lastHeatRef.current = now();
    const id = window.setInterval(() => {
      const at = now();
      if (document.visibilityState !== 'hidden' && at > lastHeatRef.current) {
        heatMsRef.current += at - lastHeatRef.current;
      }
      lastHeatRef.current = at;
      setTempC(temperatureAt(heatMsRef.current));
    }, 100);
    const onVisibility = () => {
      if (document.visibilityState !== 'hidden') lastHeatRef.current = now();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [phase, subphase, calm, now]);

  useEffect(() => () => {
    if (wrongTimer.current) clearTimeout(wrongTimer.current);
    if (scatterTimer.current) clearTimeout(scatterTimer.current);
  }, []);

  useEffect(() => {
    if (phase === 'playing' && subphase === 'synthesis') focusBenchSoon();
    // Start-of-round focus only: later bench changes keep the learner's place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, subphase]);

  const enterDenature = () => {
    setSubphase('denature');
    setTempC(DENATURE_START_C);
    heatMsRef.current = 0;
    lastHeatRef.current = now();
    setCue('Molecule complete. Now the heat comes on: the weakest interactions break first, but disulfide bridges hold. Rebuild what the heat takes.');
  };

  const attempt = (a: BondPiece, b: BondPiece) => {
    if (phase !== 'playing' || a.key === b.key) return;
    const at = now();
    // Calm mode grades on accuracy only (no clock): a first-try join earns
    // the salt bridge, never the quick-only disulfide bridge.
    const quick = !calm && at - lastActionRef.current <= QUICK_MS;
    lastActionRef.current = at;
    setSelected(null);
    setHoverKey(null);
    if (a.cardId === b.cardId) {
      const cardId = a.cardId;
      // A correct bond clears an earlier wrong-pair warning, in every mode (#354).
      if (wrongTimer.current) clearTimeout(wrongTimer.current);
      setWrongKeys([]);
      let order: BondOrder;
      if (subphase === 'denature') {
        order = upgrade(brokenOrders[cardId] ?? 'hydrogen');
      } else {
        const misses = missCounts[cardId] ?? 0;
        order = bondOrderFor({ firstTry: misses === 0, quick, misses });
      }
      const next = new Map(bonded);
      next.set(cardId, order);
      setBonded(next);
      if (subphase === 'denature') {
        setBrokenOrders((prev) => {
          const copy = { ...prev };
          delete copy[cardId];
          return copy;
        });
      }
      setCue(
        subphase === 'denature'
          ? `Rebonded stronger: ${BOND_SYMBOL[order]} ${BOND_LABEL[order]}.`
          : `Bond formed: ${BOND_SYMBOL[order]} ${BOND_LABEL[order]}.`
      );
      if (calm && subphase === 'denature') raiseHeat();
      if (subphase === 'synthesis' && next.size === total) enterDenature();
      focusBenchSoon();
      return;
    }
    const termPiece = a.side === 'term' ? a : b.side === 'term' ? b : a;
    const missCardId = termPiece.cardId;
    setMissCounts((prev) => ({ ...prev, [missCardId]: (prev[missCardId] ?? 0) + 1 }));
    if (!missedRef.current.has(missCardId)) {
      missedRef.current.add(missCardId);
      onAnswered?.(missCardId, 'missed');
    }
    setWrongKeys([a.key, b.key]);
    if (wrongTimer.current) clearTimeout(wrongTimer.current);
    wrongTimer.current = setTimeout(() => setWrongKeys([]), REPEL_MS);
    setCue('Repelled — no stable bond there.');
    if (calm && subphase === 'denature') raiseHeat();
  };

  const pick = (piece: BondPiece) => {
    if (phase !== 'playing') return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return;
    }
    if (selected === null) {
      setSelected(piece.key);
      return;
    }
    if (selected === piece.key) {
      setSelected(null);
      return;
    }
    const first = pieceByKey.get(selected);
    if (!first) {
      setSelected(piece.key);
      return;
    }
    attempt(first, piece);
  };

  const pieceKeyAtPoint = (clientX: number, clientY: number): string | null => {
    try {
      if (typeof document.elementFromPoint !== 'function') return null;
      const hit = document.elementFromPoint(clientX, clientY);
      return hit?.closest?.('[data-piece-key]')?.getAttribute('data-piece-key') ?? null;
    } catch {
      return null;
    }
  };

  const onPiecePointerDown = (event: ReactPointerEvent<HTMLButtonElement>, piece: BondPiece) => {
    if (phase !== 'playing' || !event.isPrimary) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    dragRef.current = { key: piece.key, startX: event.clientX, startY: event.clientY, dragging: false };
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // No capture (jsdom, older engines): the drag still tracks moves on the piece.
    }
  };

  const onPiecePointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.dragging && Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) drag.dragging = true;
    if (!drag.dragging) return;
    setDragState({ key: drag.key, dx, dy });
    setHoverKey(pieceKeyAtPoint(event.clientX, event.clientY));
  };

  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const drag = dragRef.current;
    dragRef.current = null;
    setDragState(null);
    setHoverKey(null);
    if (!drag?.dragging) return;
    // A cancelled drag (touch-scroll takeover, palm rejection) is not
    // followed by a click, so it must not arm the suppress flag — that
    // would silently eat the learner's next deliberate tap.
    if (cancelled) {
      suppressClickRef.current = false;
      return;
    }
    // The click that follows a completed drag must not also select the dragged piece.
    suppressClickRef.current = true;
    const targetKey = pieceKeyAtPoint(event.clientX, event.clientY);
    const first = pieceByKey.get(drag.key);
    const second = targetKey && targetKey !== drag.key ? pieceByKey.get(targetKey) : undefined;
    if (first && second) attempt(first, second);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape' && phase === 'playing') {
      setSelected(null);
      setHoverKey(null);
      return;
    }
    if (benchRef.current?.contains(event.target as Node)) moveFocus(event, benchRef.current);
  };

  const start = () => {
    const dealt = dealBonds(cards, random, BOND_MAX_PAIRS);
    if (dealt.cards.length < BOND_MIN_PAIRS) return;
    if (wrongTimer.current) clearTimeout(wrongTimer.current);
    if (scatterTimer.current) clearTimeout(scatterTimer.current);
    missedRef.current = new Set();
    finishedRef.current = false;
    startedAtRef.current = now();
    lastActionRef.current = now();
    heatMsRef.current = 0;
    lastHeatRef.current = now();
    dragRef.current = null;
    suppressClickRef.current = false;
    setDealCards(dealt.cards);
    setDealPieces(dealt.pieces);
    setBonded(new Map());
    setBrokenOrders({});
    setMissCounts({});
    setSelected(null);
    setWrongKeys([]);
    setScatteredKeys([]);
    setDragState(null);
    setHoverKey(null);
    setTempC(DENATURE_START_C);
    setCue('');
    setFinal(null);
    setSubphase('synthesis');
    setPhase('playing');
  };

  const exit = () => {
    setFinal(null);
    setBonded(new Map());
    setBrokenOrders({});
    setSelected(null);
    setWrongKeys([]);
    setTempC(DENATURE_START_C);
    setSubphase('synthesis');
    setCue('');
    setPhase('ready');
  };

  if (!bondsEligible(cards)) {
    return (
      <section className="card sheet" aria-label="Bond Lab">
        <p className="meta">
          Bond Lab needs at least three cards with different terms and definitions. This set has {bondUsablePairs(cards)} usable pair
          {bondUsablePairs(cards) === 1 ? '' : 's'}.
        </p>
      </section>
    );
  }

  if (phase === 'ready' || phase === 'done') {
    return (
      <section className={`game-intro card sheet${calm ? ' is-calm' : ''}`} aria-label="Bond Lab">
        {final ? (
          <>
            <p className="display-num" role="status">
              {final.score}
            </p>
            <h3 className="card-title">
              {final.record ? 'New best score.' : `Best: ${best ?? final.score}`}
            </h3>
            <p className="meta">
              Stability {final.stability}% · molecule:{' '}
              {[...BOND_ORDERS].reverse().map((order) => `${BOND_SYMBOL[order]} ${final.counts[order]}`).join(' · ')}
              {final.counts.broken > 0 && ` · broken ${final.counts.broken}`}
            </p>
            {final.weakCards.length > 0 ? (
              <>
                <p className="meta">Missed or weak interactions — these are in Review tomorrow:</p>
                <ul className="bonds-weak-list">
                  {final.weakCards.map((card) => (
                    <li key={card.id}>
                      <Md>{card.term}</Md> → <Md>{card.definition}</Md>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="meta">Every bond held strong.</p>
            )}
          </>
        ) : (
          <>
            <h3 className="card-title">
              How to play
            </h3>
            <p className="meta">
              Join each piece to its partner to form a bond. Fast, sure answers make strong interactions; hesitant ones make weak
              ones. Then the heat comes on: weak interactions break and you rebuild them stronger. Real proteins unfold over a range
              of temperatures as hydrogen bonds, hydrophobic contacts and salt bridges give way — the steps here are simplified — and
              disulfide bridges, being covalent, hold unless a reducing agent breaks them.
              {best !== null && <> Best: {best}.</>}
            </p>
            <ul className="bonds-legend" aria-label="Interaction strength legend">
              {[...BOND_ORDERS].reverse().map((order) => (
                <li key={order}>
                  <span className="bond-symbol" aria-hidden="true">
                    {BOND_SYMBOL[order]}
                  </span>
                  {BOND_LABEL[order]}
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="card-foot">
          <button type="button" className="btn btn-primary" onClick={start} autoFocus={Boolean(final)}>
            {final ? 'Play again' : 'Start game'}
          </button>
          <button type="button" className="btn btn-outline" aria-pressed={calm} onClick={toggleCalm}>
            Calm mode{calm ? ': on' : ': off'}
          </button>
        </div>
      </section>
    );
  }

  const tempRounded = Math.round(tempC);
  const gaugeFraction = Math.min(1, Math.max(0, (tempC - DENATURE_START_C) / (DENATURE_END_C - DENATURE_START_C)));

  return (
    <section className={`game bonds-game${calm ? ' is-calm' : ''}`} aria-label="Bond Lab" onKeyDown={onKeyDown}>
      <div className="game-bar">
        {subphase === 'synthesis' ? (
          <span className="meta">
            Synthesis · {bonded.size} / {total} bonded
          </span>
        ) : (
          <span className="display-num bonds-temp" aria-label={`Temperature ${tempRounded} degrees Celsius`}>
            {tempRounded}°C
          </span>
        )}
        <span className="game-bar-actions">
          <button type="button" className="btn btn-outline btn-sm" aria-pressed={calm} onClick={toggleCalm}>
            Calm mode{calm ? ': on' : ': off'}
          </button>
          <button type="button" className="btn btn-outline btn-sm" onClick={exit}>
            Exit
          </button>
        </span>
      </div>

      {subphase === 'denature' && (
        <div className="bonds-heat">
          <div
            className="bonds-gauge"
            role="progressbar"
            aria-label="Temperature"
            aria-valuemin={DENATURE_START_C}
            aria-valuemax={DENATURE_END_C}
            aria-valuenow={tempRounded}
            aria-valuetext={`${tempRounded} degrees Celsius`}
          >
            <span className="bonds-gauge-fill" style={{ width: `${gaugeFraction * 100}%` }} />
            {[...new Set(Object.values(BREAK_TEMPERATURES).filter((t) => Number.isFinite(t)))].map((at) => (
              <span
                key={at}
                className="bonds-gauge-tick"
                style={{ left: `${((at - DENATURE_START_C) / (DENATURE_END_C - DENATURE_START_C)) * 100}%` }}
                aria-hidden="true"
              />
            ))}
          </div>
          <p className="meta bonds-heat-note">
            Heat adds energy; the weakest interactions give way first — that is what denaturing a protein does.
          </p>
          {calm && (
            <button type="button" className="btn btn-outline btn-sm" onClick={() => raiseHeat()} aria-label={`Raise heat by ${CALM_HEAT_STEP_C} degrees`}>
              Raise heat (+{CALM_HEAT_STEP_C}°)
            </button>
          )}
        </div>
      )}

      {cue && (
        <p className="game-feedback bonds-cue" role="status">
          {cue}
        </p>
      )}

      <span id={`${sideId}-term`} hidden>
        Term piece
      </span>
      <span id={`${sideId}-definition`} hidden>
        Definition piece
      </span>

      <h3 className="bonds-area-title">Lab bench</h3>
      <p className="meta bonds-hint">
        Drag a piece onto its partner, or tap one piece then the other. Arrow keys move between pieces; <kbd>Esc</kbd> clears the
        selection.
      </p>
      <div className="bonds-bench" ref={benchRef}>
        {benchPieces.map((piece) => {
          const element = firstElementSymbol(piece.text);
          const tileColors = element ? elementTileColors(element) : null;
          const isDragging = dragState?.key === piece.key;
          const className = [
            'bond-piece',
            `is-${piece.side}`,
            selected === piece.key ? 'is-selected' : '',
            wrongKeys.includes(piece.key) ? 'is-wrong' : '',
            scatteredKeys.includes(piece.key) ? 'is-scattered' : '',
            hoverKey === piece.key && piece.key !== selected ? 'is-hover' : '',
            isDragging ? 'is-dragging' : ''
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button
              key={piece.key}
              type="button"
              className={className}
              data-piece-key={piece.key}
              data-card-id={piece.cardId}
              data-side={piece.side}
              aria-pressed={selected === piece.key}
              aria-describedby={`${sideId}-${piece.side}`}
              style={isDragging ? { transform: `translate(${dragState.dx}px, ${dragState.dy}px)` } : undefined}
              onClick={() => pick(piece)}
              onPointerDown={(event) => onPiecePointerDown(event, piece)}
              onPointerMove={onPiecePointerMove}
              onPointerUp={(event) => endDrag(event, false)}
              onPointerCancel={(event) => endDrag(event, true)}
            >
              <span
                className={`bond-tile${tileColors ? '' : ' is-mode'}`}
                style={tileColors ? { backgroundColor: tileColors.background, color: tileColors.color } : undefined}
                aria-hidden="true"
              >
                {element ?? '•'}
              </span>
              <span className="bond-piece-side" aria-hidden="true">
                {piece.side === 'term' ? 'Term' : 'Definition'}
              </span>
              <span className="bond-piece-text">
                <PieceText text={piece.text} />
              </span>
            </button>
          );
        })}
        {benchPieces.length === 0 && <p className="meta bonds-bench-empty">The bench is clear — every piece is bonded.</p>}
      </div>

      <h3 className="bonds-area-title">Molecule</h3>
      <div className="bonds-molecules">
        {dealCards.filter((card) => bonded.has(card.id)).length === 0 && (
          <p className="meta">No molecules yet — join a pair on the bench to form a bond.</p>
        )}
        {dealCards
          .filter((card) => bonded.has(card.id))
          .map((card) => {
            const order = bonded.get(card.id)!;
            return (
              <div className="bond-molecule" key={card.id}>
                <span className={`bond-mol-piece is-term is-${order}`}>
                  <PieceText text={card.term} />
                </span>
                <span className="bond-mol-link">
                  <span className={`bond-symbol is-${order}`} aria-hidden="true">
                    {BOND_SYMBOL[order]}
                  </span>
                  <span className="bond-symbol-label">{BOND_LABEL[order]}</span>
                </span>
                <span className={`bond-mol-piece is-definition is-${order}`}>
                  <PieceText text={card.definition} />
                </span>
              </div>
            );
          })}
      </div>
    </section>
  );
}

import type { ReactNode } from 'react';
import type { StudyModeId } from '../modes';
import { breakLines, crossing, fitLine, lineWidth, pieces, type TileCard } from '../tileWords';
import '../styles/tiles.css';

/**
 * A close-up of each mode's own screen, with words from the learner's cards:
 * ink and white on the mode's flat colour (--c), no placeholder shapes. Drawn
 * rather than downloaded, so it works offline. Colours are the mp-* classes in
 * tiles.css. Phones show only x=28 to x=172, and a tall row shows some of what
 * is below y=112, so words stay inside that and paper runs on past the bottom.
 */
const text = (x: number, y: number, words: string, size = 15, cls = 'mp-text') => (
  <text x={x} y={y} fontSize={size} className={cls}>
    {words}
  </text>
);
const centred = (x: number, y: number, words: string, size = 15, cls = 'mp-text') => text(x, y, words, size, `${cls} mp-mid`);
/** The largest of the sizes at which the words fit, given how wide a letter is for its size. */
const sizeFor = (words: string, width: number, max: number) => Math.min(max, Math.floor((width / (lineWidth(words) * 0.6)) * 2) / 2);

const CELL = 24;
/** The answer picked on each row of the test sheet. */
const PICKED = [1, 3, 0, 2];
/** A term as it looks while being typed: the last letters are still to come. */
const half = (term: string) => [...fitLine(term, 9).replace('…', '')].slice(0, -2).join('') || term.slice(0, 1);

const ART: Record<StudyModeId, (cards: readonly TileCard[]) => ReactNode> = {
  blanks: ([card]) => (
    <>
      <rect x="20" y="14" width="190" height="200" className="mp-paper" />
      <rect x="32" y="24" width="92" height="24" className="mp-tint" />
      <rect x="32" y="46" width="92" height="2" className="mp-ink" />
      {text(38, 41, `${half(card!.term)}|`)}
      {breakLines(card!.definition, 16, 2).map((line, i) => (
        <g key={line}>{text(32, 69 + i * 24, line)}</g>
      ))}
    </>
  ),
  flashcards: ([card]) => (
    <>
      <rect x="50" y="28" width="122" height="70" className="mp-paper mp-edge" />
      <rect x="36" y="14" width="122" height="70" className="mp-paper mp-edge is-front-card" />
      {centred(97, 49 + sizeFor(card!.term, 106, 34) * 0.36, card!.term, sizeFor(card!.term, 106, 34))}
    </>
  ),
  learn: (cards) =>
    [cards[1]!, cards[0]!, cards[2]!].map(({ term }, i) => {
      const y = 12 + i * 31;
      const picked = i === 1;
      return (
        <g key={term}>
          <rect x="28" y={y} width="180" height="27" className={picked ? 'mp-ink' : 'mp-paper'} />
          {text(38, y + 18.5, String(i + 1), 13, picked ? 'mp-text-on' : 'mp-text')}
          {text(56, y + 18.5, fitLine(term, 14), sizeFor(fitLine(term, 14), 114, 15), picked ? 'mp-text-on' : 'mp-text')}
        </g>
      );
    }),
  test: () => (
    <>
      <rect x="34" y="12" width="132" height="200" className="mp-paper" />
      {PICKED.map((answer, row) => (
        <g key={row}>
          {text(47, 33.5 + row * 24, String(row + 1), 13)}
          {[...'ABCD'].map((letter, k) => (
            <g key={letter}>
              <circle cx={76 + k * 23} cy={29 + row * 24} r="8.5" className={k === answer ? 'mp-ink' : 'mp-paper mp-edge'} />
              {centred(76 + k * 23, 32.5 + row * 24, letter, 9.5, k === answer ? 'mp-text-on' : 'mp-text')}
            </g>
          ))}
        </g>
      ))}
    </>
  ),
  recall: (cards) => (
    <>
      <rect x="20" y="16" width="160" height="200" className="mp-paper" />
      {text(34, 47, `${fitLine(cards[1]!.term, 12)},`, 18)}
      {text(34, 75, `${half(cards[2]!.term)}|`, 18)}
    </>
  ),
  match: (cards) => {
    const meaning = breakLines(cards[0]!.definition, 11, 2);
    const tile = (x: number, y: number, cls: string) => <rect key={`${x}-${y}`} x={x} y={y} width="72" height="47" className={cls} />;
    const term = (x: number, y: number, words: string, cls?: string) => centred(x, y, fitLine(words, 12), sizeFor(fitLine(words, 12), 64, 16), cls);
    return (
      <>
        {/* The neighbouring tiles only show past the edges: the sides on wide pictures, the row below on tall phone ones. */}
        {[-50, 178].flatMap((x) => [7, 58, 113].map((y) => tile(x, y, 'mp-paper')))}
        {tile(26, 113, 'mp-paper')}
        {tile(102, 113, 'mp-paper')}
        {tile(26, 7, 'mp-ink')}
        {tile(102, 7, 'mp-paper')}
        {tile(26, 58, 'mp-paper')}
        {tile(102, 58, 'mp-ink')}
        {term(62, 36, cards[0]!.term, 'mp-text-on')}
        {term(138, 36, cards[2]!.term)}
        {term(62, 87, cards[1]!.term)}
        {meaning.map((line, i) => (
          <g key={line}>{centred(138, (meaning.length > 1 ? 78 : 86) + i * 15, line, sizeFor(line, 66, 13), 'mp-text-on')}</g>
        ))}
      </>
    );
  },
  truefalse: (cards) => {
    const claim = fitLine(cards[2]!.definition, 18);
    return (
      <>
        <rect x="28" y="12" width="144" height="48" className="mp-paper" />
        {centred(100, 32, cards[1]!.term, sizeFor(cards[1]!.term, 132, 15))}
        {centred(100, 50, claim, sizeFor(claim, 134, 14))}
        <rect x="28" y="65" width="70" height="35" className="mp-ink" />
        <rect x="102" y="65" width="70" height="35" className="mp-ink" />
        <path d="M37 78.5l8 8M45 78.5l-8 8" className="mp-mark-on" />
        {text(50, 87.5, 'False', 14.5, 'mp-text-on')}
        <path d="M112 83l3.5 3.5l6.5-8" className="mp-mark-on" />
        {text(127, 87.5, 'True', 14.5, 'mp-text-on')}
      </>
    );
  },
  crossword: (cards) => {
    const { across, down, at } = crossing(cards);
    const [col, up] = at ?? [0, 0];
    const cells = [
      ...[...across].map((letter, i) => ({ x: i, y: 0, letter, clue: i === 0 ? 2 : 0 })),
      ...(at ? [...down].map((letter, i) => ({ x: col, y: i - up, letter, clue: 0 })).filter((cell) => cell.y !== 0 && cell.y > -3) : [])
    ].filter((cell) => cell.x < 7);
    return cells.map(({ x: cx, y: cy, letter, clue }) => {
      const x = 28 + cx * CELL;
      const y = 43 + cy * CELL;
      // What is still to fill in: the word going down, past where it crosses.
      const empty = cy > 0;
      return (
        <g key={`${cx}-${cy}`}>
          <rect x={x} y={y} width={CELL} height={CELL} className={cy === 1 ? 'mp-cursor mp-edge' : 'mp-paper mp-edge'} />
          {clue > 0 && text(x + 2.5, y + 8, String(clue), 7)}
          {!empty && centred(x + CELL / 2 + (clue ? 1.5 : 0), y + 18, letter)}
        </g>
      );
    });
  },
  assemble: (cards) => {
    const parts = pieces(cards);
    const placed = Math.max(1, Math.floor(parts.length / 2));
    const left = (count: number) => (200 - count * 35 + 3) / 2;
    const piece = (x: number, y: number, words: string) => (
      <g key={`${x}-${y}`}>
        <rect x={x} y={y} width="32" height="36" className="mp-paper" />
        <rect x={x} y={y + 34} width="32" height="4" className="mp-ink" />
        {centred(x + 16, y + 23, words, sizeFor(words, 28, 15))}
      </g>
    );
    const tray = parts.slice(placed).reverse();
    return (
      <>
        {parts.map((part, i) =>
          i < placed ? piece(left(parts.length) + i * 35, 12, part) : <rect key={i} x={left(parts.length) + i * 35 + 1} y="13" width="30" height="36" className="mp-slot" />
        )}
        {tray.map((part, i) => piece(left(tray.length) + i * 35, 62, part))}
      </>
    );
  },
  sort: (cards) => {
    const paper = (x: number, y: number, words: string) => (
      <g key={`${x}-${y}`}>
        <rect x={x + 5} y={y} width="58" height="26" className="mp-paper" />
        {centred(x + 34, y + 17.5, fitLine(words, 11), sizeFor(fitLine(words, 11), 62, 14))}
      </g>
    );
    return (
      <>
        {[28, 104].map((x) => (
          <rect key={x} x={x} y="40" width="68" height="170" className="mp-bin" />
        ))}
        {paper(28, 78, cards[0]!.term)}
        {paper(104, 47, cards[1]!.term)}
        {cards[3] && paper(104, 78, cards[3].term)}
        {/* The next one, on its way down. */}
        <g transform="rotate(-5 66 40)">
          <rect x="31" y="22" width="70" height="34" className="mp-ink" />
          {centred(66, 44, fitLine(cards[2]!.term, 11), sizeFor(fitLine(cards[2]!.term, 11), 60, 15), 'mp-text-on')}
        </g>
      </>
    );
  }
};

/** `waiting`: the cards are still loading, so the picture holds back its words. */
export default function ModeArt({ mode, cards, waiting = false }: { mode: StudyModeId; cards: readonly TileCard[]; waiting?: boolean }) {
  return (
    <svg className={`mode-art-svg${waiting && mode !== 'test' ? ' is-waiting' : ''}`} viewBox="0 0 200 112" aria-hidden="true" focusable="false">
      {ART[mode](cards)}
    </svg>
  );
}

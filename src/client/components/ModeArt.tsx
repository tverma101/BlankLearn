import type { ReactNode } from 'react';
import type { StudyModeId } from '../modes';

/**
 * A close-up of each mode's own screen, with words from the built-in sample:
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

const CELL = 24;
/** [column, row, letter, clue number]: OXYGEN across, with GLYCOLYSIS and NADH running off the edges. */
const CROSSWORD: ReadonlyArray<readonly [number, number, string, number?]> = [
  [2, -2, 'G'], [2, -1, 'L'], [2, 1, 'C'], [2, 2, ''], [2, 3, ''], [2, 4, ''],
  [0, 0, 'O', 2], [1, 0, 'X'], [2, 0, 'Y'], [3, 0, 'G'], [4, 0, 'E'], [5, 0, 'N', 3],
  [5, 1, ''], [5, 2, ''], [5, 3, '']
];
const PIECE_X = (i: number) => 31.5 + i * 35;
/** The answer picked on each row of the test sheet. */
const PICKED = [1, 3, 0, 2];

const ART: Record<StudyModeId, ReactNode> = {
  blanks: (
    <>
      <rect x="20" y="14" width="190" height="200" className="mp-paper" />
      {text(32, 41, 'Glucose splits')}
      {text(32, 69, 'into two')}
      <rect x="96" y="52" width="76" height="24" className="mp-tint" />
      <rect x="96" y="74" width="76" height="2" className="mp-ink" />
      {text(102, 69, 'pyruv')}
      <rect x="144" y="56" width="2" height="16" className="mp-ink" />
      {text(32, 97, 'in the cytoplasm.')}
    </>
  ),
  flashcards: (
    <>
      <rect x="50" y="28" width="122" height="70" className="mp-paper mp-edge" />
      <rect x="36" y="14" width="122" height="70" className="mp-paper mp-edge" />
      {centred(97, 61, 'ATP', 34)}
    </>
  ),
  learn: ['Krebs cycle', 'Glycolysis', 'Fermentation'].map((term, i) => {
    const y = 12 + i * 31;
    const picked = i === 1;
    return (
      <g key={term}>
        <rect x="28" y={y} width="180" height="27" className={picked ? 'mp-ink' : 'mp-paper'} />
        {text(38, y + 18.5, String(i + 1), 13, picked ? 'mp-text-on' : 'mp-text')}
        {text(56, y + 18.5, term, 15, picked ? 'mp-text-on' : 'mp-text')}
      </g>
    );
  }),
  test: (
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
  recall: (
    <>
      <rect x="20" y="16" width="160" height="200" className="mp-paper" />
      {text(34, 47, 'glucose, ATP,', 18)}
      {text(34, 75, 'Krebs cyc', 18)}
      <rect x="118" y="58" width="2.5" height="22" className="mp-ink" />
    </>
  ),
  match: (
    <>
      {/* The neighbouring tiles only show past the edges: the sides on wide pictures, the row below on tall phone ones. */}
      {[-50, 178].flatMap((x) => [7, 58, 113].map((y) => <rect key={`${x}-${y}`} x={x} y={y} width="72" height="47" className="mp-paper" />))}
      <rect x="26" y="113" width="72" height="47" className="mp-paper" />
      <rect x="102" y="113" width="72" height="47" className="mp-paper" />
      <rect x="26" y="7" width="72" height="47" className="mp-ink" />
      <rect x="102" y="7" width="72" height="47" className="mp-paper" />
      <rect x="26" y="58" width="72" height="47" className="mp-paper" />
      <rect x="102" y="58" width="72" height="47" className="mp-ink" />
      {centred(62, 36, 'ATP', 16, 'mp-text-on')}
      {centred(138, 35.5, 'Oxygen')}
      {centred(62, 86.5, 'NADH')}
      {centred(138, 78, 'carries', 14, 'mp-text-on')}
      {centred(138, 94, 'energy', 14, 'mp-text-on')}
    </>
  ),
  truefalse: (
    <>
      <rect x="28" y="12" width="144" height="48" className="mp-paper" />
      {centred(100, 32, 'Fermentation')}
      {centred(100, 50, 'needs oxygen')}
      <rect x="28" y="65" width="70" height="35" className="mp-ink" />
      <rect x="102" y="65" width="70" height="35" className="mp-paper" />
      <path d="M37 78.5l8 8M45 78.5l-8 8" className="mp-mark-on" />
      {text(50, 87.5, 'False', 14.5, 'mp-text-on')}
      <path d="M112 83l3.5 3.5l6.5-8" className="mp-mark" />
      {text(127, 87.5, 'True', 14.5)}
    </>
  ),
  crossword: CROSSWORD.map(([col, row, letter, clue]) => {
    const x = 28 + col * CELL;
    const y = 43 + row * CELL;
    return (
      <g key={`${col}-${row}`}>
        <rect x={x} y={y} width={CELL} height={CELL} className={clue === 3 ? 'mp-cursor mp-edge' : 'mp-paper mp-edge'} />
        {clue && text(x + 2.5, y + 8, String(clue), 7)}
        {letter && centred(x + CELL / 2 + (clue ? 1.5 : 0), y + 18, letter)}
      </g>
    );
  }),
  assemble: (
    <>
      {['Gly', 'co', '', ''].map((piece, i) =>
        piece ? (
          <g key={i}>
            <rect x={PIECE_X(i)} y="12" width="32" height="36" className="mp-paper" />
            <rect x={PIECE_X(i)} y="46" width="32" height="4" className="mp-ink" />
            {centred(PIECE_X(i) + 16, 35, piece)}
          </g>
        ) : (
          <rect key={i} x={PIECE_X(i) + 1} y="13" width="30" height="36" className="mp-slot" />
        )
      )}
      {['sis', 'ly'].map((piece, i) => (
        <g key={piece}>
          <rect x={PIECE_X(i + 1)} y="62" width="32" height="36" className="mp-paper" />
          <rect x={PIECE_X(i + 1)} y="96" width="32" height="4" className="mp-ink" />
          {centred(PIECE_X(i + 1) + 16, 85, piece)}
        </g>
      ))}
    </>
  )
};

export default function ModeArt({ mode }: { mode: StudyModeId }) {
  return (
    <svg className="mode-art-svg" viewBox="0 0 200 112" aria-hidden="true" focusable="false">
      {ART[mode]}
    </svg>
  );
}

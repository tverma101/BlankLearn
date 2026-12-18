import type { ReactNode } from 'react';
import type { StudyModeId } from '../modes';

/**
 * A small picture of each mode, drawn rather than downloaded so it works
 * offline, follows the theme and takes the mode's colour (--c). Shapes use the
 * art-* classes in tiles.css: paper, ink lines, the accent and text on it.
 */
const W = 200;
const H = 112;

const bar = (x: number, y: number, w: number, cls = 'art-ink', h = 6) => <rect x={x} y={y} width={w} height={h} rx={h / 2} className={cls} />;

const ART: Record<StudyModeId, ReactNode> = {
  blanks: (
    <>
      <rect x="28" y="14" width="144" height="86" rx="8" className="art-paper" />
      {bar(42, 28, 72)}
      {bar(120, 28, 38)}
      {bar(42, 46, 28)}
      <rect x="75" y="41" width="50" height="16" rx="4" className="art-accent art-pop" />
      {bar(82, 46, 28, 'art-on', 6)}
      <rect x="114" y="44" width="2" height="10" rx="1" className="art-on art-blink" />
      {bar(130, 46, 28)}
      {bar(42, 64, 54)}
      <rect x="101" y="61" width="40" height="12" rx="3" className="art-slot" />
      {bar(42, 82, 96)}
    </>
  ),
  flashcards: (
    <>
      <g transform="rotate(-9 100 56)">
        <rect x="52" y="22" width="96" height="64" rx="8" className="art-paper" />
      </g>
      <g transform="rotate(5 100 56)">
        <rect x="52" y="22" width="96" height="64" rx="8" className="art-paper" />
      </g>
      <g className="art-flip">
        <rect x="52" y="22" width="96" height="64" rx="8" className="art-accent" />
        {bar(70, 44, 60, 'art-on', 7)}
        {bar(80, 58, 40, 'art-on-soft', 5)}
      </g>
      <path d="M156 34c10 6 12 18 6 28" className="art-stroke" />
      <path d="M158 63l4 0l0-5" className="art-stroke" />
    </>
  ),
  learn: (
    <>
      <circle cx="66" cy="56" r="34" className="art-paper" />
      <circle cx="66" cy="56" r="23" className="art-ring" />
      <circle cx="66" cy="56" r="12" className="art-accent art-pop" />
      <circle cx="66" cy="56" r="4" className="art-on" />
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <rect x="112" y={28 + i * 20} width="64" height="14" rx="7" className={i < 2 ? 'art-accent' : 'art-paper'} />
          {i < 2 ? <path d={`M119 ${35 + i * 20}l3 3l5-6`} className="art-check-on" /> : bar(119, 32 + i * 20, 30, 'art-ink', 6)}
          {i < 2 && bar(133, 32 + i * 20, 34, 'art-on-soft', 6)}
        </g>
      ))}
    </>
  ),
  test: (
    <>
      <rect x="44" y="10" width="112" height="94" rx="8" className="art-paper" />
      {bar(58, 22, 50, 'art-strong')}
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <circle cx="63" cy={44 + i * 18} r="5.5" className={i < 2 ? 'art-accent' : 'art-ring'} />
          {i < 2 && <path d={`M60.5 ${44 + i * 18}l2 2l3.5-4`} className="art-check-on" />}
          {bar(74, 41 + i * 18, i === 1 ? 46 : 64)}
        </g>
      ))}
      <g className="art-pop">
        <circle cx="150" cy="24" r="17" className="art-accent" />
        <text x="150" y="28.5" textAnchor="middle" className="art-label-on">
          A+
        </text>
      </g>
    </>
  ),
  recall: (
    <>
      <rect x="40" y="14" width="104" height="86" rx="8" className="art-paper" />
      <path d="M52 32c6-4 10 4 16 0s10 4 16 0s10 4 16 0s8 4 14 0" className="art-scribble" />
      <path d="M52 48c6-4 10 4 16 0s10 4 16 0s10 4 16 0" className="art-scribble" />
      <path d="M52 64c6-4 10 4 16 0s10 4 16 0s10 4 16 0s8 4 14 0s8 4 10 0" className="art-scribble" />
      <rect x="52" y="76" width="56" height="12" rx="3" className="art-slot" />
      <g className="art-pop">
        <circle cx="152" cy="36" r="20" className="art-accent" />
        <path d="M146 44h12M147 48h10M152 24a8 8 0 0 0-5 14v2h10v-2a8 8 0 0 0-5-14z" className="art-stroke-on" />
      </g>
    </>
  ),
  match: (
    <>
      {[0, 1, 2].map((i) => (
        <g key={i}>
          <rect x="22" y={18 + i * 28} width="56" height="20" rx="6" className={i === 1 ? 'art-accent' : 'art-paper'} />
          {bar(32, 25 + i * 28, 30, i === 1 ? 'art-on' : 'art-ink')}
          <rect x="122" y={18 + i * 28} width="56" height="20" rx="6" className={i === 2 ? 'art-accent' : 'art-paper'} />
          {bar(132, 25 + i * 28, 36, i === 2 ? 'art-on' : 'art-ink')}
        </g>
      ))}
      <path d="M78 28c22 0 22 28 44 28" className="art-link-soft" />
      <path d="M78 56c22 0 22 28 44 28" className="art-link art-draw" />
      <path d="M78 84c22 0 22-56 44-56" className="art-link-soft" />
    </>
  ),
  memory: (
    <>
      {Array.from({ length: 8 }, (_, i) => {
        const x = 30 + (i % 4) * 36;
        const y = 16 + Math.floor(i / 4) * 42;
        const up = i === 1 || i === 6;
        return (
          <g key={i} className={up ? 'art-pop' : undefined}>
            <rect x={x} y={y} width="30" height="36" rx="5" className={up ? 'art-accent' : 'art-paper'} />
            {up ? (
              <path d={`M${x + 15} ${y + 10}l6 8l-6 8l-6-8z`} className="art-on" />
            ) : (
              <text x={x + 15} y={y + 23} textAnchor="middle" className="art-label">
                ?
              </text>
            )}
          </g>
        );
      })}
    </>
  ),
  truefalse: (
    <>
      <rect x="42" y="10" width="116" height="54" rx="8" className="art-paper" />
      {bar(56, 24, 60, 'art-strong')}
      {bar(56, 38, 88)}
      {bar(56, 48, 50)}
      <g className="art-pop">
        <circle cx="76" cy="86" r="16" className="art-accent" />
        <path d="M69 86l5 5l9-10" className="art-check-on art-thick" />
      </g>
      <circle cx="124" cy="86" r="16" className="art-ring" />
      <path d="M118 80l12 12M130 80l-12 12" className="art-stroke art-thick" />
    </>
  ),
  crossword: (
    <>
      {(
        [
          [0, 1, 'C'],
          [1, 1, 'E'],
          [2, 1, 'L'],
          [3, 1, 'L'],
          [2, 0, ''],
          [2, 2, 'Y'],
          [2, 3, ''],
          [4, 1, ''],
          [4, 2, ''],
          [4, 3, '']
        ] as const
      ).map(([c, r, letter]) => {
        const x = 42 + c * 24;
        const y = 6 + r * 24;
        const active = r === 1;
        return (
          <g key={`${c}-${r}`}>
            <rect x={x} y={y} width="22" height="22" rx="3" className={active ? 'art-accent' : 'art-paper'} />
            {letter && (
              <text x={x + 11} y={y + 15.5} textAnchor="middle" className={active ? 'art-label-on' : 'art-label'}>
                {letter}
              </text>
            )}
          </g>
        );
      })}
      <rect x="164" y="30" width="2.5" height="22" rx="1" className="art-accent art-blink" />
    </>
  ),
  assemble: (
    <>
      <rect x="30" y="16" width="140" height="30" rx="8" className="art-slot" />
      <rect x="36" y="21" width="44" height="20" rx="5" className="art-accent" />
      <text x="58" y="35" textAnchor="middle" className="art-label-on">
        MITO
      </text>
      <g transform="rotate(-6 66 78)" className="art-float">
        <rect x="44" y="68" width="44" height="20" rx="5" className="art-paper" />
        <text x="66" y="82" textAnchor="middle" className="art-label">
          DRIA
        </text>
      </g>
      <g transform="rotate(5 128 80)" className="art-float art-float-2">
        <rect x="106" y="70" width="44" height="20" rx="5" className="art-paper" />
        <text x="128" y="84" textAnchor="middle" className="art-label">
          CHON
        </text>
      </g>
    </>
  )
};

export default function ModeArt({ mode }: { mode: StudyModeId }) {
  return (
    <svg className="mode-art-svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true" focusable="false">
      {ART[mode]}
    </svg>
  );
}

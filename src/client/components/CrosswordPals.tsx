import { useEffect, useRef, type ReactNode } from 'react';

/**
 * A few small characters around the crossword sheet, drawn here (original,
 * not from any game). Their eyes follow the pointer, they bob when it comes
 * near, and they cheer when a word is solved. Purely decorative: hidden from
 * assistive tech and still under prefers-reduced-motion.
 */
type Props = {
  /** Bumped on every solve; a change makes everyone cheer. */
  cheer: number;
  /** The first letter of the last solved word, held up on a tile ("?" before any). */
  tile: string;
  /** A Check found wrong letters: they look worried for a moment. */
  worried: boolean;
};

const Eyes = ({ cx, cy, gap = 6, r = 2.6 }: { cx: number; cy: number; gap?: number; r?: number }) => (
  <g className="pal-eyes">
    {[cx - gap / 2, cx + gap / 2].map((x) => (
      <g key={x}>
        <circle cx={x} cy={cy} r={r} className="pal-eye-white" />
        <circle cx={x} cy={cy} r={r * 0.5} className="pal-pupil" />
      </g>
    ))}
  </g>
);

/** A gnome: pointed hat, round face, cloud beard. `hand` is what it holds. */
const Gnome = ({ hat, coat, hand }: { hat: string; coat: string; hand?: ReactNode }) => (
  <svg viewBox="0 0 44 56" className="pal-svg" aria-hidden="true" focusable="false">
    <ellipse cx="22" cy="53" rx="11" ry="2.5" className="pal-shadow" />
    <rect x="12" y="34" width="20" height="17" rx="7" fill={coat} />
    <rect x="13" y="47" width="7" height="5" rx="2.5" className="pal-boot" />
    <rect x="24" y="47" width="7" height="5" rx="2.5" className="pal-boot" />
    <circle cx="22" cy="27" r="9.5" className="pal-skin" />
    <path d="M12 29c2 9 18 9 20 0c-2 4-6 6-10 6s-8-2-10-6z" className="pal-beard" />
    <path d="M10.5 24.5C12 14 18 5 27 2c-2 5-1 10 3.5 15.5c1.6 2 2.3 4.6 2.5 7z" fill={hat} className="pal-hat" />
    <circle cx="22" cy="29.5" r="2.1" className="pal-nose" />
    <Eyes cx={22} cy={25} />
    {hand}
  </svg>
);

const PALS: Array<{ id: string; draw: (tile: string) => ReactNode }> = [
  {
    id: 'pencil',
    draw: () => (
      <Gnome
        hat="#e5484d"
        coat="#3e63dd"
        hand={
          <g transform="rotate(-35 38 40)">
            <rect x="34" y="30" width="4" height="18" rx="1" fill="#f5c84c" />
            <path d="M34 48h4l-2 4z" fill="#e9d7b5" />
            <rect x="34" y="28" width="4" height="3" rx="1" fill="#ef8aa0" />
          </g>
        }
      />
    )
  },
  {
    id: 'blot',
    draw: () => (
      <svg viewBox="0 0 44 40" className="pal-svg" aria-hidden="true" focusable="false">
        <ellipse cx="22" cy="37" rx="12" ry="2.5" className="pal-shadow" />
        <path d="M8 30c-5-6-2-16 6-19c3-6 13-7 17-1c8 1 11 11 6 17c2 4-1 8-5 7c-3 3-9 3-12 0c-5 2-11 0-12-4z" className="pal-ink" />
        <circle cx="6" cy="34" r="2" className="pal-ink" />
        <circle cx="39" cy="12" r="1.6" className="pal-ink" />
        <Eyes cx={22} cy={21} gap={9} r={4} />
        <path d="M18 29q4 3 8 0" className="pal-mouth" />
      </svg>
    )
  },
  {
    id: 'glass',
    draw: () => (
      <Gnome
        hat="#30a46c"
        coat="#8e4ec6"
        hand={
          <g>
            <circle cx="38" cy="38" r="5" className="pal-lens" />
            <rect x="35" y="42" width="2.6" height="8" rx="1.2" transform="rotate(25 36 46)" fill="#8d6e4c" />
          </g>
        }
      />
    )
  },
  {
    id: 'shroom',
    draw: () => (
      <svg viewBox="0 0 40 40" className="pal-svg" aria-hidden="true" focusable="false">
        <ellipse cx="20" cy="38" rx="10" ry="2" className="pal-shadow" />
        <path d="M13 22h14l-1.5 13a3 3 0 0 1-3 2.5h-5a3 3 0 0 1-3-2.5z" className="pal-stem" />
        <path d="M3 22C3 10 11 4 20 4s17 6 17 18c0 1.5-1 2.2-2.5 2.2H5.5C4 24.2 3 23.5 3 22z" fill="#e5484d" />
        <circle cx="12" cy="13" r="2.6" className="pal-dot" />
        <circle cx="24" cy="9" r="2" className="pal-dot" />
        <circle cx="30" cy="17" r="2.4" className="pal-dot" />
        <circle cx="19" cy="18" r="1.5" className="pal-dot" />
        <Eyes cx={20} cy={29} gap={6} r={2.4} />
      </svg>
    )
  },
  {
    id: 'tile',
    draw: (tile) => (
      <Gnome
        hat="#f76b15"
        coat="#12a594"
        hand={
          <g className="pal-held">
            <rect x="27" y="33" width="15" height="15" rx="2" className="pal-tile-face" />
            <text x="34.5" y="44.5" textAnchor="middle" className="pal-tile-letter">
              {tile}
            </text>
          </g>
        }
      />
    )
  }
];

const NEAR_PX = 120;
const PUPIL_PX = 1.6;

export default function CrosswordPals({ cheer, tile, worried }: Props) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = box.current;
    if (!root || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    let frame = 0;
    let last: PointerEvent | null = null;
    const update = () => {
      frame = 0;
      if (!last) return;
      for (const pal of root.querySelectorAll<HTMLElement>('.pal')) {
        const rect = pal.getBoundingClientRect();
        const dx = last.clientX - (rect.left + rect.width / 2);
        const dy = last.clientY - (rect.top + rect.height * 0.45);
        const dist = Math.hypot(dx, dy) || 1;
        pal.style.setProperty('--px', `${((dx / dist) * PUPIL_PX).toFixed(2)}px`);
        pal.style.setProperty('--py', `${((dy / dist) * PUPIL_PX).toFixed(2)}px`);
        pal.classList.toggle('is-near', dist < NEAR_PX);
      }
    };
    const onMove = (event: PointerEvent) => {
      last = event;
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);
  return (
    <div ref={box} className={`crossword-pals${worried ? ' is-worried' : ''}`} aria-hidden="true">
      {PALS.map(({ id, draw }) => (
        // Re-keyed on each solve so the cheer animation plays again.
        <span key={`${id}-${cheer}`} className={`pal pal-${id}${cheer > 0 ? ' is-cheer' : ''}`}>
          {draw(tile)}
        </span>
      ))}
    </div>
  );
}

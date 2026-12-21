import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatActionId, QuickMakeId } from '../ai/chat';
import '../styles/tiles.css';

/**
 * What an empty chat offers: a row of small chips under the box. A chip that makes something
 * also names its quick make, which runs at once when there is already a topic
 * or attached notes; otherwise the tile puts its request in the box.
 */
export type StartTile = { id: Exclude<ChatActionId, 'notes'>; label: string; hint: string; color: string; make?: QuickMakeId };

export const START_TILES: readonly StartTile[] = [
  { id: 'pack', label: 'Study pack', hint: 'Notes, cards, a quiz and slides together', color: 'c-amber', make: 'everything' },
  { id: 'flashcards', label: 'Flashcards', hint: 'A set you can study in every mode', color: 'c-cobalt', make: 'cards' },
  { id: 'makequiz', label: 'Quiz', hint: 'Questions, saved to take again', color: 'c-mint', make: 'quiz' },
  { id: 'writenotes', label: 'Notes', hint: 'The main ideas, written up', color: 'c-violet', make: 'notes' },
  { id: 'slides', label: 'Presentation', hint: 'Slides with speaker notes', color: 'c-coral', make: 'slides' },
  { id: 'explain', label: 'Explain', hint: 'A hard idea in plain words', color: 'c-sky' },
  { id: 'tutor', label: 'Tutor me', hint: 'Questions instead of answers', color: 'c-rose' },
  { id: 'plan', label: 'Study plan', hint: 'Short sessions until your exam', color: 'c-teal' }
];

/**
 * One bold symbol per tile, on a 48-unit square. These pictures are too small
 * for the readable close-ups the mode tiles use (ModeArt). Outlines are ink;
 * mp-paper and mp-ink are the fills, and the tile's own colour shows through
 * anything left unfilled.
 */
const ICON: Partial<Record<StartTile['id'], ReactNode>> = {
  pack: (
    <>
      <path d="M13 20V5h22v15" className="mp-paper" />
      <path d="M19 12h10" />
      <path d="M5 20h38v22H5z" className="mp-paper" />
      <path d="M18 28h12" />
    </>
  ),
  flashcards: (
    <>
      <path d="M15 6h27v27H15z" />
      <path d="M6 15h27v27H6z" className="mp-paper" />
    </>
  ),
  makequiz: (
    <>
      <circle cx="14" cy="14" r="8" className="mp-paper" />
      <circle cx="34" cy="14" r="8" className="mp-ink" />
      <circle cx="14" cy="34" r="8" className="mp-paper" />
      <circle cx="34" cy="34" r="8" className="mp-paper" />
    </>
  ),
  writenotes: (
    <>
      <path d="M9 5h21l9 9v29H9z" className="mp-paper" />
      <path d="M30 5v9h9M16 22h16M16 29h16M16 36h9" />
    </>
  ),
  slides: (
    <>
      <path d="M5 7h38v25H5z" className="mp-paper" />
      <path d="M24 32v5M15 43l9-6l9 6M15 25v-4M24 25V14M33 25v-7" />
    </>
  ),
  explain: (
    <>
      <path d="M5 6h38v27H24l-10 9v-9H5z" className="mp-paper" />
      <path d="M13 15h22M13 23h14" />
    </>
  ),
  tutor: (
    <>
      <path d="M5 6h38v27H24l-10 9v-9H5z" className="mp-paper" />
      <path d="M19.5 16a4.5 4.5 0 1 1 6.5 4c-1.6.8-2 1.5-2 3M24 27.5v.1" />
    </>
  ),
  plan: (
    <>
      <path d="M5 9h38v34H5z" className="mp-paper" />
      <path d="M5 9h38v10H5z" className="mp-ink" />
      <path d="M15 4v6M33 4v6M15 31l6 6l12-12" />
    </>
  )
};

/** The chips an empty chat shows first; More adds the rest in place. */
export const START_CHIPS: readonly StartTile['id'][] = ['pack', 'flashcards', 'makequiz', 'writenotes', 'explain'];

export default function AskStart({ onPick }: { onPick: (tile: StartTile) => void }) {
  const [all, setAll] = useState(false);
  const firstRevealed = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (all) firstRevealed.current?.focus();
  }, [all]);
  const tiles = all ? START_TILES : START_TILES.filter((tile) => START_CHIPS.includes(tile.id));
  return (
    <ul className="as-tiles" aria-label="Start with">
      {tiles.map((tile) => (
        <li key={tile.id}>
          <button ref={tile.id === 'slides' ? firstRevealed : undefined} type="button" className={`as-tile ${tile.color}`} title={tile.hint} onClick={() => onPick(tile)}>
            <span className="mode-art" aria-hidden="true">
              <svg className="as-tile-icon" viewBox="0 0 48 48" focusable="false">
                {ICON[tile.id]}
              </svg>
            </span>
            <span className="as-tile-label">{tile.label}</span>
          </button>
        </li>
      ))}
      {!all && (
        <li>
          <button type="button" className="as-tile is-more" title="Presentation, Tutor me and Study plan" onClick={() => setAll(true)}>
            <span className="as-tile-label">More…</span>
          </button>
        </li>
      )}
    </ul>
  );
}

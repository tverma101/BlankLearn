import type { GameProps } from '../gameShared';

/** Crossword: placeholder until the game lands. */
export default function Crossword({ cards }: GameProps) {
  return (
    <section className="game-shell" aria-label="Crossword">
      <p className="meta">Crossword is on its way. This set has {cards.length} cards ready for it.</p>
    </section>
  );
}

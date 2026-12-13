import type { GameProps } from '../gameShared';

/** Assemble: placeholder until the game lands. */
export default function Assemble({ cards }: GameProps) {
  return (
    <section className="game-shell" aria-label="Assemble">
      <p className="meta">Assemble is on its way. This set has {cards.length} cards ready for it.</p>
    </section>
  );
}

import type { GameProps } from '../gameShared';

/** Helix: placeholder until the game lands. */
export default function Helix({ cards }: GameProps) {
  return (
    <section className="game-shell" aria-label="Helix">
      <p className="meta">Helix is on its way. This set has {cards.length} cards ready for it.</p>
    </section>
  );
}

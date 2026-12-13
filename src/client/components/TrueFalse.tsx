import type { GameProps } from '../gameShared';

/** True or false: placeholder until the game lands. */
export default function TrueFalse({ cards }: GameProps) {
  return (
    <section className="game-shell" aria-label="True or false">
      <p className="meta">True or false is on its way. This set has {cards.length} cards ready for it.</p>
    </section>
  );
}

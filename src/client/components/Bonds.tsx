import type { GameProps } from '../gameShared';

/** Bond Lab: placeholder until the game lands. */
export default function Bonds({ cards }: GameProps) {
  return (
    <section className="game-shell" aria-label="Bond Lab">
      <p className="meta">Bond Lab is on its way. This set has {cards.length} cards ready for it.</p>
    </section>
  );
}

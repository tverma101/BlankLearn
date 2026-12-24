import { useMemo } from 'react';
import type { ModeCard } from '../games';
import type { StudyModeId } from '../modes';
import { tileCards } from '../tileWords';
import ModeArt from './ModeArt';

/** The other half of a start screen: the game itself, close up, with the learner's own words on it. */
export default function StartArt({ mode, cards }: { mode: StudyModeId; cards: readonly ModeCard[] }) {
  const words = useMemo(() => tileCards(cards), [cards]);
  if (mode !== 'match') {
    return (
      <div className="start-art" aria-hidden="true">
        <ModeArt mode={mode} cards={words} />
      </div>
    );
  }
  const three = words.slice(0, 3);
  return (
    <div className="start-art is-tiles" aria-hidden="true">
      {[...three.map((card) => card.term), ...three.map((card) => card.definition)].map((text, i) => (
        <span key={i}>
          <span>{text}</span>
        </span>
      ))}
    </div>
  );
}

/** A quiz's: the four letters its answers go by. */
export function LettersArt() {
  return (
    <div className="start-art is-tiles is-letters" aria-hidden="true">
      {[...'ABCD'].map((letter) => (
        <span key={letter}>{letter}</span>
      ))}
    </div>
  );
}

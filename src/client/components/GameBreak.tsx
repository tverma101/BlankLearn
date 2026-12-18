import { useEffect, useMemo, useRef } from 'react';
import '../styles/gamesettings.css';

type Props = {
  /** Questions answered so far this round. */
  answered: number;
  total: number;
  /** Right answers among them. */
  correct: number;
  /** Current run of right answers. */
  streak: number;
  onContinue: () => void;
  random?: () => number;
};

type Shout = { art: string; title: string; line: string };

/** Pick one shout-out that fits how the round is going, with some variety. */
function shoutFor(correct: number, answered: number, streak: number, random: () => number): Shout {
  const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)] ?? list[0]!;
  const rate = answered > 0 ? correct / answered : 0;
  if (streak >= 5) return pick([
    { art: '🔥🔥🔥', title: `${streak} in a row`, line: 'Someone call the fire brigade.' },
    { art: '🚀', title: `${streak}-streak`, line: 'Leaving the atmosphere. Keep the engines on.' },
    { art: '🐐', title: 'Certified GOAT run', line: `${streak} straight. Do not look down.` }
  ]);
  if (rate === 1) return pick([
    { art: '💯', title: 'Flawless so far', line: 'Not one miss. Suspiciously good.' },
    { art: '🧠✨', title: 'Big brain energy', line: 'Every single one right.' },
    { art: '🎯', title: 'Bullseye', line: 'All hits, no misses.' }
  ]);
  if (rate >= 0.6) return pick([
    { art: '😎', title: 'Solid run', line: 'More right than wrong. The misses come back in Review.' },
    { art: '🏄', title: 'Riding the wave', line: 'Nice rhythm. Keep it rolling.' },
    { art: '🍕', title: 'Snack break', line: 'You earned a slice. Then back to it.' }
  ]);
  return pick([
    { art: '🐢', title: 'Slow and steady', line: 'Misses now are wins in Review tomorrow.' },
    { art: '🧗', title: 'Tough climb', line: 'The hard ones stick better once you miss them.' },
    { art: '🌱', title: 'Growing', line: 'Every miss is a card you will know next time.' }
  ]);
}

/**
 * A short break between stretches of a round: an emoji shout-out, how it is
 * going, and Keep going (Enter works). Nothing is timed while it shows.
 */
export default function GameBreak({ answered, total, correct, streak, onContinue, random = Math.random }: Props) {
  const shout = useMemo(() => shoutFor(correct, answered, streak, random), [correct, answered, streak, random]);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    button.current?.focus();
  }, []);
  return (
    <section className="game-break" aria-label="Break">
      <p className="game-break-art" aria-hidden="true">
        {shout.art}
      </p>
      <h3 className="game-break-title">{shout.title}</h3>
      <p className="game-break-line">{shout.line}</p>
      <div className="game-break-stats" aria-label="How the round is going">
        <span>
          <strong>{correct}</strong> / {answered} right
        </span>
        <span>
          <strong>{total - answered}</strong> to go
        </span>
        {streak > 1 && (
          <span>
            <strong>{streak}</strong> streak
          </span>
        )}
      </div>
      <div className="game-break-progress" aria-hidden="true">
        <span style={{ width: `${Math.round((answered / Math.max(1, total)) * 100)}%` }} />
      </div>
      <button ref={button} type="button" className="btn btn-primary" onClick={onContinue}>
        Keep going
      </button>
    </section>
  );
}

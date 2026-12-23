const PIXELS = 10;

/** A row of squares that fill as the learner gets on. One lights up for any start; the last waits for the whole. */
export default function PixelBar({ part }: { part: number }) {
  const lit = part <= 0 ? 0 : part >= 1 ? PIXELS : Math.min(PIXELS - 1, Math.max(1, Math.round(part * PIXELS)));
  return (
    <span className="pixel-bar" aria-hidden="true">
      {Array.from({ length: PIXELS }, (_, i) => (
        <i key={i} className={i < lit ? 'is-lit' : undefined} />
      ))}
    </span>
  );
}

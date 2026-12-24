/** One square per card up to this many; past it each square stands for a share. */
const SQUARES = 20;

/** Progress as squares, like the Study page's bars. */
export default function Squares({ done, total }: { done: number; total: number }) {
  const n = Math.min(total, SQUARES);
  // Never all or nothing by rounding alone.
  const lit = done === 0 || done === total ? (done ? n : 0) : Math.min(n - 1, Math.max(1, Math.round((done / total) * n)));
  return (
    <span className="home-squares" aria-hidden="true">
      {Array.from({ length: n }, (_, i) => (
        <i key={i} className={i < lit ? 'is-lit' : undefined} />
      ))}
    </span>
  );
}

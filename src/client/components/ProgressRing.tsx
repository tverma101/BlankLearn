/**
 * A small ring filled to value/max, e.g. cards memorized out of a set's cards.
 * Decorative: it always sits beside the same numbers written out.
 */
export default function ProgressRing({ value, max, size = 18 }: { value: number; max: number; size?: number }) {
  const r = 7;
  const c = 2 * Math.PI * r;
  const share = max > 0 ? Math.min(1, Math.max(0, value / max)) : 0;
  return (
    <svg className={`ring${share === 1 ? ' is-full' : ''}`} width={size} height={size} viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <circle className="ring-track" cx="9" cy="9" r={r} />
      {share > 0 && <circle className="ring-fill" cx="9" cy="9" r={r} strokeDasharray={`${c * share} ${c}`} transform="rotate(-90 9 9)" />}
    </svg>
  );
}

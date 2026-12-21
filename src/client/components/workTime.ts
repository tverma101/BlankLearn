/** A duration as the work log shows it: "1s", "8s", "1m 4s". Its own module so the Ask AI status line can show it without loading the work log. */
export function formatWorkMs(ms: number): string {
  const total = Number.isFinite(ms) ? Math.max(1, Math.round(ms / 1000)) : 1;
  if (total < 60) return `${total}s`;
  return `${Math.floor(total / 60)}m ${total % 60}s`;
}

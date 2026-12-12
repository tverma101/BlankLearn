/**
 * Refuse growth past `maxChars` (a giant paste into a controlled text box)
 * by cutting the incoming value, while leaving an already-over-limit saved
 * value untouched so it can still be edited down by deletion.
 */
export function capTextGrowth(next: string, current: string, maxChars: number): string {
  return next.length > maxChars && current.length <= maxChars ? next.slice(0, maxChars) : next;
}

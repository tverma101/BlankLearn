/**
 * Refuse growth past `maxChars` (a giant paste into a controlled text box)
 * by cutting the incoming value, while leaving an already-over-limit saved
 * value untouched so it can still be edited down by deletion.
 */
export function capTextGrowth(next: string, current: string, maxChars: number): string {
  return next.length > maxChars && current.length <= maxChars ? next.slice(0, maxChars) : next;
}

/** UTF-8 bytes in one string, the unit the notes engine enforces. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes;
}

/**
 * `capTextGrowth` in UTF-8 bytes, for text whose hard limit is a byte limit.
 * The cut never lands inside a multi-byte character or surrogate pair.
 */
export function capTextByteGrowth(next: string, current: string, maxBytes: number): string {
  if (utf8Length(next) <= maxBytes || utf8Length(current) > maxBytes) return next;
  let bytes = 0;
  let end = 0;
  for (const ch of next) {
    const code = ch.codePointAt(0) ?? 0;
    const size = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes + size > maxBytes) break;
    bytes += size;
    end += ch.length;
  }
  return next.slice(0, end);
}

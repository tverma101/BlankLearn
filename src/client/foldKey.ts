/**
 * Fold card text to the key the games compare by: NFC, lower case, and
 * every run of non-letter/non-digit characters collapsed to one space.
 * Two texts that differ only by case, spacing or punctuation ("Capital
 * is Paris" / "capital is paris") fold to the same key, so game dedupe
 * and True-or-False claim exclusion never treat a card's own definition
 * in different dress as a different card's.
 */
export function foldCardKey(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

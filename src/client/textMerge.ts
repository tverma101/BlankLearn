/** Put two edits of one text together. Shared by tabs (clientStorage.ts), the note page and account sync. */

type Change = { start: number; end: number; parts: string[] };

/** The one stretch of the old text a version replaced, in lines or words. */
function changeOf(was: readonly string[], now: readonly string[]): Change {
  let start = 0;
  while (start < was.length && start < now.length && was[start] === now[start]) start += 1;
  let end = 0;
  while (end < was.length - start && end < now.length - start && was[was.length - 1 - end] === now[now.length - 1 - end]) end += 1;
  return { start, end: was.length - end, parts: now.slice(start, now.length - end) };
}

function mergeParts(was: readonly string[], local: readonly string[], remote: readonly string[]): string[] | null {
  const [mine, theirs] = [changeOf(was, local), changeOf(was, remote)];
  if (mine.start === theirs.start && mine.end === theirs.end) {
    // Both wrote in one place: what they wrote alike once, then the rest of each.
    let alike = 0;
    while (alike < mine.parts.length && alike < theirs.parts.length && mine.parts[alike]!.trim() === theirs.parts[alike]!.trim()) alike += 1;
    // Spacing before words that differ belongs to those words.
    while (alike && !mine.parts[alike - 1]!.trim()) alike -= 1;
    if (alike || mine.start === mine.end) return [...was.slice(0, mine.start), ...mine.parts, ...theirs.parts.slice(alike), ...was.slice(mine.end)];
  }
  const [first, second] = mine.start < theirs.start || (mine.start === theirs.start && mine.end <= theirs.end) ? [mine, theirs] : [theirs, mine];
  if (first.end > second.start) return null;
  return [...was.slice(0, first.start), ...first.parts, ...was.slice(first.end, second.start), ...second.parts, ...was.slice(second.end)];
}

/**
 * Both edits of one text, by line or else by word, with every word either side
 * wrote. Null when both rewrote the same words, and only a person can choose.
 */
export function mergeText(base: string, local: string, remote: string): string | null {
  if (local === remote || remote === base) return local;
  if (local === base) return remote;
  const lines = (text: string) => text.split(/(?<=\n)/).filter(Boolean);
  const byLine = mergeParts(lines(base), lines(local), lines(remote));
  // A last line has no line break of its own; followed by another it needs one.
  if (byLine) return byLine.map((line, i) => (i < byLine.length - 1 && !line.endsWith('\n') ? `${line}\n` : line)).join('');
  const words = (text: string) => text.split(/(\s+)/).filter(Boolean);
  const byWord = mergeParts(words(base), words(local), words(remote));
  // Two words only ever meet where the two versions do.
  if (byWord) return byWord.map((word, i) => (i && /\S/.test(word) && /\S/.test(byWord[i - 1]!) ? ` ${word}` : word)).join('');
  // Spacing alone is not worth a second note.
  if (bare(local) === bare(base)) return remote;
  if (bare(remote) === bare(base)) return local;
  return longerText(local, remote);
}

const bare = (text: string) => text.replace(/\s+/g, ' ').trim();
/** Of two versions with no shared past, the one that starts with all of the other; null when each has words of its own. */
export function longerText(local: string, remote: string): string | null {
  const [mine, theirs] = [bare(local), bare(remote)];
  if (theirs.startsWith(mine)) return remote;
  return mine.startsWith(theirs) ? local : null;
}

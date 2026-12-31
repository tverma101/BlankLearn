/**
 * Split imported text into parts that fit one study set, keeping blocks
 * (paragraphs, lists, whole code fences and math blocks) intact and
 * preferring a heading near the end of a part.
 */

import { byteLength } from './readNotes';

/** Room for the title line within the 100 KB a study set can hold. */
export const MAX_PART_BYTES = 96 * 1024;

/** The text's blocks (paragraphs, lists, whole code fences and math blocks), so a split never lands inside one. */
function blocksOf(text: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const flush = () => {
    if (current.length) blocks.push(current.join('\n'));
    current = [];
  };
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const mark = /^(`{3,}|~{3,}|\$\$)/.exec(trimmed)?.[1];
    if (fence !== null) {
      current.push(line);
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = null;
      else if (fence === '$$' && trimmed.endsWith('$$')) fence = null;
      continue;
    }
    if (!trimmed) {
      flush();
      continue;
    }
    if (/^#{1,6}\s/.test(trimmed)) flush();
    // A fence or math block starts its own block, so a cut can wrap it whole.
    if (mark && current.length) flush();
    current.push(line);
    if (mark && !(mark === '$$' && trimmed.length > 2 && trimmed.endsWith('$$'))) fence = mark;
  }
  flush();
  return blocks;
}

/** One block too big for a part on its own, cut at line ends, then at spaces. */
function cutBlock(block: string, max: number): string[] {
  const out: string[] = [];
  let current = '';
  const push = (piece: string, joiner: string) => {
    const next = current ? `${current}${joiner}${piece}` : piece;
    if (byteLength(next) <= max) {
      current = next;
      return;
    }
    if (current) out.push(current);
    current = piece;
  };
  for (const line of block.split('\n')) {
    if (byteLength(line) <= max) push(line, '\n');
    else {
      // Built word by word in chunks: measuring the whole run per word would be quadratic.
      let run = '';
      let bytes = 0;
      for (const word of line.match(/\S+\s*|\s+/g) ?? []) {
        const n = byteLength(word);
        if (run && bytes + n > max) {
          push(run.trimEnd(), '\n');
          run = '';
          bytes = 0;
        }
        if (n > max) {
          const chars = [...word];
          const step = Math.max(1, Math.floor(max / 4));
          for (let i = 0; i < chars.length; i += step) push(chars.slice(i, i + step).join(''), '\n');
          continue;
        }
        run += word;
        bytes += n;
      }
      if (run.trim()) push(run.trimEnd(), '\n');
    }
  }
  if (current) out.push(current);
  return out;
}

/** One oversized block, wrapped again in its fence or math delimiters when it is cut. */
function cutOversizedBlock(block: string, max: number): string[] {
  const lines = block.split('\n');
  let closingAt = lines.length - 1;
  while (closingAt > 0 && !lines[closingAt]!.trim()) closingAt -= 1;
  const first = lines[0]!.trim();
  const openFence = /^(`{3,}|~{3,})/.exec(first)?.[1];
  if (openFence && closingAt > 0) {
    const closeLine = lines[closingAt]!.trim();
    if (closeLine[0] === openFence[0] && closeLine.length >= openFence.length) {
      const open = lines[0]!;
      const close = lines[closingAt]!;
      const overhead = byteLength(open) + byteLength(close) + 2;
      if (max > overhead + 1) {
        const inner = lines.slice(1, closingAt).join('\n');
        return cutBlock(inner, max - overhead).map((piece) => `${open}\n${piece}\n${close}`);
      }
    }
  }
  const start = block.indexOf('$$');
  const end = block.lastIndexOf('$$');
  if (block.trimStart().startsWith('$$') && block.trimEnd().endsWith('$$') && end > start + 1) {
    const overhead = 6; // $$\n + \n$$
    if (max > overhead + 1) {
      const inner = block.slice(start + 2, end).trim();
      if (inner) return cutBlock(inner, max - overhead).map((piece) => `$$\n${piece}\n$$`);
    }
  }
  return cutBlock(block, max);
}

/** Text in parts of at most `max` bytes, cut at a heading when one is near the end of a part. */
export function splitLongText(text: string, max = MAX_PART_BYTES): string[] {
  if (byteLength(text) <= max) return [text];
  const blocks = blocksOf(text).flatMap((block) => (byteLength(block) > max ? cutOversizedBlock(block, max) : [block]));
  const sizes = blocks.map((block) => byteLength(block) + 2);
  const parts: string[] = [];
  let from = 0;
  while (from < blocks.length) {
    let to = from;
    let total = 0;
    while (to < blocks.length && total + (sizes[to] as number) <= max + 2) {
      total += sizes[to] as number;
      to += 1;
    }
    if (to === from) to = from + 1;
    if (to < blocks.length) {
      // Prefer ending before the last heading in the back half of the part.
      let kept = total;
      for (let i = to; i > from + 1; i -= 1) {
        if (i < to) kept -= sizes[i] as number;
        if (kept < max / 2) break;
        if (/^\s*#{1,3}\s/.test(blocks[i] as string)) {
          to = i;
          break;
        }
      }
    }
    parts.push(blocks.slice(from, to).join('\n\n'));
    from = to;
  }
  return parts;
}

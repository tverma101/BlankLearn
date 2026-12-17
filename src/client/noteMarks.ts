/**
 * Splits one line of a note into runs for the editor to colour: the Markdown
 * marks, and the words they apply to. The runs always join back into exactly
 * the line they came from, so styling can never change what was written.
 */
export type MarkRun = { text: string; kind?: 'mark' | 'heading' | 'bold' | 'code' | 'link' };

/** Code and maths come first, so a * inside them is never read as emphasis. */
const INLINE = /(`+)([^`]+)\1|(\$\$?)(?=\S)[^$]+?\3|!?\[([^\]\n]*)\]\(([^)\s]*)\)|(\*\*|__)(?=\S)(.+?)(?<=\S)\6|(?<![\w*])([*_])(?=[^\s*_])([^*_]+?)(?<=\S)\8(?![\w*])/g;
/** What a line opens with before its words: a heading, quote, list or task mark. */
export const LEAD = /^(\s{0,3}#{1,6}(?=\s|$)\s*|\s*(?:>\s?)+|\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?)/;

function inline(text: string, kind?: MarkRun['kind']): MarkRun[] {
  const runs: MarkRun[] = [];
  let from = 0;
  for (const match of text.matchAll(INLINE)) {
    const [whole, tick, code, , label, , strong, strongText, em, emText] = match;
    if (match.index > from) runs.push({ text: text.slice(from, match.index), kind });
    from = match.index + whole.length;
    if (tick) runs.push({ text: tick, kind: 'mark' }, { text: code, kind: 'code' }, { text: tick, kind: 'mark' });
    else if (label !== undefined) {
      const open = whole.indexOf('[') + 1;
      runs.push({ text: whole.slice(0, open), kind: 'mark' }, { text: label, kind: 'link' }, { text: whole.slice(open + label.length), kind: 'mark' });
    } else if (strong) runs.push({ text: strong, kind: 'mark' }, { text: strongText, kind: 'bold' }, { text: strong, kind: 'mark' });
    else if (em) runs.push({ text: em, kind: 'mark' }, { text: emText, kind }, { text: em, kind: 'mark' });
    else runs.push({ text: whole, kind: 'code' });
  }
  if (from < text.length) runs.push({ text: text.slice(from), kind });
  return runs.filter((run) => run.text !== '');
}

export function markRuns(line: string): MarkRun[] {
  const lead = LEAD.exec(line)?.[0] ?? '';
  const rest = inline(line.slice(lead.length), lead.trimStart().startsWith('#') ? 'heading' : undefined);
  return lead ? [{ text: lead, kind: 'mark' }, ...rest] : rest;
}

/** Which lines sit in a code fence (the fence lines included): nothing in there is Markdown. */
export function fencedLines(lines: readonly string[]): boolean[] {
  let fence: string | null = null;
  return lines.map((line) => {
    const mark = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence === null) {
      if (!mark) return false;
      fence = mark[1];
      return true;
    }
    if (mark && mark[1][0] === fence[0] && mark[1].length >= fence.length && !mark[2].trim()) fence = null;
    return true;
  });
}

/**
 * Where in the note the learner clicked, from the rendered words around the
 * click. Rendered text has no marks, so it is looked up in the source; -1 when
 * it is not there as written (maths, a diagram). When the same line appears
 * more than once, the occurrence the click is in is the one mapped (#364).
 */
export function sourceOffset(body: string, rendered: string, at: number): number {
  const line = rendered.slice(0, at).lastIndexOf('\n') + 1;
  const end = rendered.indexOf('\n', at);
  const words = rendered.slice(line, end === -1 ? undefined : end);
  if (!words.trim()) return -1;
  // How many times this line already appeared before the click.
  const before = rendered.slice(0, line);
  const step = Math.max(1, words.length);
  let occurrence = 0;
  for (let seen = before.indexOf(words); seen !== -1; seen = before.indexOf(words, seen + step)) occurrence += 1;
  let found = body.indexOf(words);
  for (let n = 0; n < occurrence && found !== -1; n += 1) found = body.indexOf(words, found + step);
  return found === -1 ? -1 : found + (at - line);
}

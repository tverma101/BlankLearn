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
function plainSourceMap(line: string): { plain: string; caret: number[] } {
  let plain = '';
  let source = 0;
  let end = 0;
  const caret: number[] = [];
  for (const run of markRuns(line)) {
    if (run.kind === 'mark') {
      source += run.text.length;
      continue;
    }
    for (let i = 0; i < run.text.length; i += 1) caret[plain.length + i] = source + i;
    plain += run.text;
    end = source + run.text.length;
    source += run.text.length;
  }
  caret[plain.length] = end;
  return { plain, caret };
}

function sourceBlockTag(line: string): string | null {
  const heading = /^\s{0,3}(#{1,6})(?=\s|$)/.exec(line);
  if (heading) return `h${heading[1]?.length}`;
  if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) return 'li';
  if (/^\s*(?:>\s?)+/.test(line)) return 'blockquote';
  if (line.trimStart().startsWith('|')) return null;
  return 'p';
}

export function sourceOffset(body: string, rendered: string, at: number, occurrence = 0, blockTag?: string): number {
  if (!rendered.trim()) return -1;
  let lineStart = 0;
  let seen = 0;
  for (const line of body.split('\n')) {
    const { plain, caret } = plainSourceMap(line);
    if ((!blockTag || sourceBlockTag(line) === blockTag) && plain === rendered) {
      if (seen === occurrence) {
        const point = Math.max(0, Math.min(at, plain.length));
        return lineStart + (caret[point] ?? line.length);
      }
      seen += 1;
    }
    lineStart += line.length + 1;
  }
  const step = Math.max(1, rendered.length);
  let found = body.indexOf(rendered);
  for (let n = 0; n < occurrence && found !== -1; n += 1) found = body.indexOf(rendered, found + step);
  return found === -1 ? -1 : found + at;
}

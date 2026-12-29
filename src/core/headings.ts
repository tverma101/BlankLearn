/** A heading in the notes: its 1-based line, level (1 to 6) and text as written (inline Markdown and math). */
export type NoteHeading = { line: number; level: number; title: string };

export const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
export const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;

/** The notes' headings in order, leaving out front matter and code, and the 0-based line the notes themselves start on. */
export function noteHeadings(lines: readonly string[]): { headings: NoteHeading[]; start: number } {
  const headings: NoteHeading[] = [];
  let fence: string | null = null;
  let i = 0;
  // Front matter at the very top is not notes.
  if (/^(---|\+\+\+)\s*$/.test(lines[0] ?? '')) {
    const close = lines.findIndex((l, n) => n > 0 && l.trim() === lines[0]?.trim());
    if (close > 0) i = close + 1;
  }
  const start = i;
  for (; i < lines.length; i += 1) {
    const line = lines[i] as string;
    const f = FENCE.exec(line);
    if (f) {
      // A shorter fence line inside a longer fence is code, not the close:
      // only a run at least as long as the opener (and of its mark) closes it.
      const run = f[1] as string;
      if (fence === null) fence = run;
      else if (run[0] === fence[0] && run.length >= fence.length) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const h = HEADING.exec(line);
    if (h) headings.push({ line: i + 1, level: (h[1] as string).length, title: (h[2] as string).replace(/\s+/g, ' ').trim() });
  }
  return { headings, start };
}

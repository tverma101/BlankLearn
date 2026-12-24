/**
 * Cuts long Markdown into pieces that render the same apart as together, so
 * a big note can be drawn a piece at a time. Pure.
 */

/** Shorter text renders fast enough in one go. */
export const CHUNK_FROM = 40_000;
const CHUNK_SIZE = 8_000;

export type MarkdownChunk = {
  text: string;
  /** Where the piece starts in the whole text. */
  at: number;
};

/** A line that opens a code fence or a $$ block, which both run on past blank lines. */
const OPEN = /^( {0,3})(?:(`{3,})[^`]*|(~{3,}).*|(\${2,})[^$]*)$/;
/** HTML that runs on past blank lines, and footnotes, which are numbered over the whole text. */
const WHOLE_ONLY = /^ {0,3}(?:<(?:script|pre|style|textarea)\b|<!|<\?|\[\^[^\]]+\]:)/im;
const LIST_ITEM = /^(?:[-+*]|\d{1,9}[.)])(?:\s|$)/;
const DEFINITION = /^ {0,3}\[([^\]]+)\]:/;
const FOOTNOTE_DEFINITION = /^ {0,3}\[\^[^\]]+\]:/;
/** A definition after container prefixes (block quote or list item) is still a definition to remark. */
function containerDefinition(line: string): boolean {
  let rest = line;
  let stripped = false;
  for (;;) {
    const quote = /^[ \t]*>[ \t]?/.exec(rest);
    if (quote) {
      rest = rest.slice(quote[0].length);
      stripped = true;
      continue;
    }
    const item = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+/.exec(rest);
    if (item) {
      rest = rest.slice(item[0].length);
      stripped = true;
      continue;
    }
    break;
  }
  return stripped && (FOOTNOTE_DEFINITION.test(rest) || DEFINITION.test(rest));
}

/**
 * A cut falls only at a blank line followed by an unindented line that is not
 * a list item: there, every list, quote, table and paragraph before it has
 * ended. Text this simple reading can't be sure of comes back in one piece.
 */
export function markdownChunks(text: string, from = CHUNK_FROM, size = CHUNK_SIZE): MarkdownChunk[] {
  const whole = [{ text, at: 0 }];
  if (text.length < from || WHOLE_ONLY.test(text)) return whole;
  const cuts = [0];
  const labels = new Set<string>();
  const definitions: string[] = [];
  let open: { close: RegExp; indented: boolean } | null = null;
  let afterBlank = true;
  let afterDefinition = false;
  for (let at = 0; at < text.length; ) {
    const newline = text.indexOf('\n', at);
    const next = newline < 0 ? text.length : newline + 1;
    const line = text.slice(at, next).trimEnd();
    const flush = line !== '' && !/^\s/.test(line);
    let definition = false;
    if (open) {
      // An indented fence may belong to a list item, which ends here and ends the fence with it.
      if (open.indented && afterBlank && flush) return whole;
      if (open.close.test(line)) open = null;
    } else {
      if (containerDefinition(line)) return whole;
      if (flush && afterBlank && at - cuts[cuts.length - 1]! >= size && !LIST_ITEM.test(line)) cuts.push(at);
      const opened = OPEN.exec(line);
      const label = DEFINITION.exec(line);
      if (opened) {
        const marks = (opened[2] ?? opened[3] ?? opened[4])!;
        open = { close: new RegExp(`^ {0,3}\\${marks[0]}{${marks.length},}$`), indented: opened[1] !== '' };
      } else if (label && (afterBlank || afterDefinition)) {
        const name = label[1]!.trim().replace(/\s+/g, ' ').toLowerCase();
        // An address on the next line, or a second meaning for one name.
        if (line === label[0] || labels.has(name)) return whole;
        labels.add(name);
        definitions.push(line);
        definition = true;
      } else if (afterDefinition && /^\s*["'(]/.test(line)) return whole; // The title of the link above.
    }
    afterBlank = line === '';
    afterDefinition = definition;
    at = next;
  }
  if (cuts.length === 1 || (open && definitions.length)) return whole;
  // Every piece carries the note's link addresses, which draw nothing.
  const links = definitions.length ? `\n\n${definitions.join('\n')}` : '';
  return cuts.map((at, i) => ({ text: text.slice(at, cuts[i + 1]) + links, at }));
}

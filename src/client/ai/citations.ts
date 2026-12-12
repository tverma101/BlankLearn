/**
 * Cited answers (#295): the model quotes the learner's own notes inline as
 * [[cite: <exact words>]], and this module decides, in code, whether that
 * quote really occurs in a saved note or set. A quote that is not found is
 * never presented as a source: the chat marks it unverified instead. The
 * check is local only; nothing about it leaves the browser.
 *
 * Comparison is on plain text: Markdown emphasis, code ticks and math
 * dollars are stripped from both sides and whitespace is collapsed, so a
 * quote copied without the marks (or across a line break) still verifies,
 * while invented words do not.
 */

export type CiteSource = {
  /** A note id or a set id. */
  id: string;
  kind: 'note' | 'set';
  title: string;
  text: string;
};

export type CitePart =
  | { type: 'text'; text: string }
  | { type: 'cite'; quote: string; verified: boolean; source: CiteSource | null };

const MARKER = '[[cite:';
const MAX_QUOTE_CHARS = 500;
/** A quote shorter than this proves nothing, so it never verifies. */
const MIN_QUOTE_CHARS = 3;
/** How much of one source a check reads; attached material is capped far below this. */
const MAX_SOURCE_CHARS = 300_000;

const curly = (s: string) =>
  s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...');

/** Plain form for comparison: marks and math dollars out, whitespace collapsed, case folded. */
export function plainCiteText(text: string): string {
  return curly(text)
    .replace(/\*\*|__/g, '')
    .replace(/[*`$]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export type PreparedSource = { source: CiteSource; plain: string };

/** Sources with their plain form computed once, for checking many quotes. */
export function prepareCiteSources(sources: readonly CiteSource[]): PreparedSource[] {
  return sources.map((source) => ({ source, plain: plainCiteText(source.text.slice(0, MAX_SOURCE_CHARS)) }));
}

/** The first prepared source whose plain text contains the quote, or null. */
export function findCiteSource(prepared: readonly PreparedSource[], quote: string): CiteSource | null {
  const needle = plainCiteText(quote.slice(0, MAX_QUOTE_CHARS));
  if (needle.length < MIN_QUOTE_CHARS) return null;
  for (const entry of prepared) {
    if (entry.plain.includes(needle)) return entry.source;
  }
  return null;
}

/** True when the quote really occurs in this one source text. */
export function quoteInSource(quote: string, sourceText: string): boolean {
  const needle = plainCiteText(quote.slice(0, MAX_QUOTE_CHARS));
  if (needle.length < MIN_QUOTE_CHARS) return false;
  return plainCiteText(sourceText.slice(0, MAX_SOURCE_CHARS)).includes(needle);
}

/**
 * Split a reply at its citation markers. An unterminated marker (a reply
 * still streaming) stays plain text, so half a quote is never shown as a
 * source. Quotes are trimmed and capped; emptiness is kept as a citation
 * part so the renderer can mark it unverified rather than hide it.
 */
export function splitCitations(text: string): CitePart[] {
  const parts: CitePart[] = [];
  let at = 0;
  for (;;) {
    const start = text.indexOf(MARKER, at);
    if (start < 0) break;
    const end = text.indexOf(']]', start + MARKER.length);
    if (end < 0) break;
    if (start > at) parts.push({ type: 'text', text: text.slice(at, start) });
    const quote = text.slice(start + MARKER.length, end).trim().slice(0, MAX_QUOTE_CHARS);
    parts.push({ type: 'cite', quote, verified: false, source: null });
    at = end + 2;
  }
  if (at < text.length) parts.push({ type: 'text', text: text.slice(at) });
  return parts.length ? parts : [{ type: 'text', text }];
}

/** Split and verify: each citation part learns whether its quote occurs in a source. */
export function citeParts(text: string, prepared: readonly PreparedSource[]): CitePart[] {
  return splitCitations(text).map((part) => {
    if (part.type !== 'cite') return part;
    const source = findCiteSource(prepared, part.quote);
    return { ...part, verified: source !== null, source };
  });
}

/** True when a reply carries at least one finished citation marker. */
export function hasCitations(text: string): boolean {
  const start = text.indexOf(MARKER);
  return start >= 0 && text.indexOf(']]', start + MARKER.length) >= 0;
}

// --- Handing a citation from the chat to the note page ---------------------
// The hash router owns the address, so the passage travels through session
// storage plus a window event (the note page may already be open behind the
// Ask AI dock). Neither the quote nor the note id is ever put in the URL.

export const CITE_KEY = 'blanklearn:cite:v1';
export const CITE_EVENT = 'blanklearn:cite';

export type PendingCitation = { noteId: string; quote: string };

export function pendingCitation(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): PendingCitation | null {
  try {
    const raw = storage?.getItem(CITE_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const { noteId, quote } = value as Record<string, unknown>;
    if (typeof noteId !== 'string' || !/^[a-z0-9]{1,40}$/.test(noteId)) return null;
    if (typeof quote !== 'string' || !quote.trim()) return null;
    return { noteId, quote: quote.slice(0, MAX_QUOTE_CHARS) };
  } catch {
    return null;
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof sessionStorage === 'undefined' ? undefined : sessionStorage;
  } catch {
    return undefined;
  }
}

/** Remember a passage, tell an open note page, and go to that note. */
export function openCitation(noteId: string, quote: string): void {
  try {
    safeStorage()?.setItem(CITE_KEY, JSON.stringify({ noteId, quote: quote.slice(0, MAX_QUOTE_CHARS) }));
  } catch {
    // A blocked store still leaves the event and the navigation below.
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CITE_EVENT, { detail: { noteId, quote } }));
    window.location.hash = `#/note/${noteId}`;
  }
}

export function clearPendingCitation(): void {
  try {
    safeStorage()?.removeItem(CITE_KEY);
  } catch {
    // Nothing to clear.
  }
}

/**
 * Wrap the first occurrence of `quote` in `container` in a `<mark>`,
 * comparing the rendered words (whitespace collapsed, case folded), so a
 * passage split across bold or link runs still matches. Returns false when
 * the passage is not on the page any more (the note was edited).
 */
export function highlightQuote(container: HTMLElement, quote: string): boolean {
  const needle = plainCiteText(quote.slice(0, MAX_QUOTE_CHARS));
  if (needle.length < MIN_QUOTE_CHARS) return false;
  const doc = container.ownerDocument;
  const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);

  // Normalised text with, per character, where it lives in the original nodes.
  let plain = '';
  const where: Array<{ node: Text; offset: number }> = [];
  let pendingSpace: { node: Text; offset: number } | null = null;
  const push = (ch: string, node: Text, offset: number) => {
    plain += ch;
    where.push({ node, offset });
  };
  for (const node of nodes) {
    const text = node.textContent ?? '';
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i] as string;
      if (/\s/.test(ch)) {
        if (plain && !pendingSpace) pendingSpace = { node, offset: i };
        continue;
      }
      if (pendingSpace) {
        push(' ', pendingSpace.node, pendingSpace.offset);
        pendingSpace = null;
      }
      const folded = curly(ch).toLowerCase();
      for (let j = 0; j < folded.length; j += 1) push(folded[j] as string, node, i);
    }
  }
  const at = plain.indexOf(needle);
  if (at < 0) return false;
  const start = where[at] as { node: Text; offset: number };
  const lastAt = at + needle.length - 1;
  const last = where[lastAt] as { node: Text; offset: number };

  const mark = doc.createElement('mark');
  mark.className = 'cite-highlight';
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(last.node, last.offset + 1);
  mark.appendChild(range.extractContents());
  range.insertNode(mark);
  mark.scrollIntoView?.({ block: 'center' });
  return true;
}

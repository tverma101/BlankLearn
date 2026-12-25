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
/** A quote shorter than this (or of fewer than MIN_QUOTE_WORDS words) proves nothing, so it never verifies: "the" occurs in every note. */
const MIN_QUOTE_CHARS = 12;
const MIN_QUOTE_WORDS = 3;
const tooShort = (needle: string): boolean => needle.length < MIN_QUOTE_CHARS || needle.split(' ').length < MIN_QUOTE_WORDS;
/** How much of one source a check reads; attached material is capped far below this. */
const MAX_SOURCE_CHARS = 300_000;

const curly = (s: string) =>
  s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/…/g, '...');

/** A quote as a person reads it: its Markdown marks and math dollars out. */
export const plainCiteMarks = (text: string): string => text.replace(/\*\*|__|[*`$]/g, '').replace(/\s+/g, ' ').trim();

/** Plain form for comparison: marks and math dollars out, whitespace collapsed, case folded. */
export function plainCiteText(text: string): string {
  return plainCiteMarks(curly(text)).toLowerCase();
}

export type PreparedSource = { source: CiteSource; plain: string };

/** Sources with their plain form computed once, for checking many quotes. */
export function prepareCiteSources(sources: readonly CiteSource[]): PreparedSource[] {
  return sources.map((source) => ({ source, plain: plainCiteText(source.text.slice(0, MAX_SOURCE_CHARS)) }));
}

/** The first prepared source whose plain text contains the quote, or null. */
export function findCiteSource(prepared: readonly PreparedSource[], quote: string): CiteSource | null {
  const needle = plainCiteText(quote.slice(0, MAX_QUOTE_CHARS));
  if (tooShort(needle)) return null;
  for (const entry of prepared) {
    if (entry.plain.includes(needle)) return entry.source;
  }
  return null;
}

/** True when the quote really occurs in this one source text. */
export function quoteInSource(quote: string, sourceText: string): boolean {
  const needle = plainCiteText(quote.slice(0, MAX_QUOTE_CHARS));
  if (tooShort(needle)) return false;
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

/** One citation of a reply, as its chip shows it. */
export type NumberedCite = {
  quote: string;
  /** Null when the quote is in none of the learner's notes or sets. */
  source: CiteSource | null;
  /** Its source's number in this reply, counted in the order sources come up; null without a source. */
  number: number | null;
};

/**
 * The reply with a `⟦cite N⟧` token where each citation stood, and what each
 * one is. citeMarkdown.ts turns the tokens into numbered chips. The space
 * before a token keeps an address the model wrote from running into it.
 */
export function numberCites(text: string, prepared: readonly PreparedSource[]): { text: string; cites: NumberedCite[] } {
  const cites: NumberedCite[] = [];
  const numbers = new Map<string, number>();
  const out = citeParts(text, prepared).map((part) => {
    if (part.type === 'text') return part.text;
    const { quote, source } = part;
    if (source && !numbers.has(source.id)) numbers.set(source.id, numbers.size + 1);
    cites.push({ quote, source, number: source ? numbers.get(source.id)! : null });
    return ` ⟦cite ${cites.length - 1}⟧`;
  });
  return { text: out.join(''), cites };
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

/** The CSS highlight name for a cited passage (styled with `::highlight(blanklearn-cite)`). */
export const CITE_HIGHLIGHT = 'blanklearn-cite';

type HighlightRegistry = { set: (name: string, value: unknown) => void; delete: (name: string) => void };
type HighlightCtor = new (...ranges: Range[]) => unknown;

function highlightApi(win: (Window & typeof globalThis) | null): { registry: HighlightRegistry; Highlight: HighlightCtor } | null {
  const css = (win as unknown as { CSS?: { highlights?: HighlightRegistry } } | null)?.CSS;
  const Highlight = (win as unknown as { Highlight?: HighlightCtor } | null)?.Highlight;
  return css?.highlights && typeof Highlight === 'function' ? { registry: css.highlights, Highlight } : null;
}

/**
 * Find the first occurrence of `quote` in `container` and mark it, comparing
 * the rendered words (whitespace collapsed, case folded), so a passage split
 * across bold or link runs still matches. The page's DOM is never changed:
 * React owns it, and moving its text nodes into a wrapper would break the
 * next render. The passage is painted with the CSS Custom Highlight API, or
 * selected where that API is missing, and scrolled into view. Returns the
 * range, or null when the passage is not on the page any more (the note was
 * edited).
 */
export function highlightQuote(container: HTMLElement, quote: string): Range | null {
  const needle = plainCiteText(quote.slice(0, MAX_QUOTE_CHARS));
  if (tooShort(needle)) return null;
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
  if (at < 0) return null;
  const start = where[at] as { node: Text; offset: number };
  const last = where[at + needle.length - 1] as { node: Text; offset: number };

  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(last.node, last.offset + 1);
  const win = doc.defaultView;
  const api = highlightApi(win);
  if (api) {
    api.registry.set(CITE_HIGHLIGHT, new api.Highlight(range));
  } else {
    const selection = win?.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  start.node.parentElement?.scrollIntoView?.({ block: 'center' });
  return range;
}

/** Take the passage highlight away (leaving the note, or editing it). */
export function clearQuoteHighlight(doc: Document = document): void {
  highlightApi(doc.defaultView)?.registry.delete(CITE_HIGHLIGHT);
}

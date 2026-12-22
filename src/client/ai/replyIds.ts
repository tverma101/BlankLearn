import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { internalRoute } from './chat';

/** A saved thing a reply may name: its id, what the learner calls it, and its address. */
export type ReplyItem = { title: string; href: string };

/** An in-app address with an item id in it: "#/set/<id>", "#/quiz/<id>/…". */
const ITEM_ADDRESS = /^#\/(?:set|note|quiz|deck|folder)\/([^/\s]+)/;
/** A list row that only names an id: "- Folder: `ab12cd34`". */
const ID_ROW = /^\s*[-*+]\s+[^:`\n]{0,40}:\s*`?([^`\s]+)`?\s*$/;
/** A heading such as "IDs for reference:" or "** IDs:**", however the bold came out. */
const IDS_HEADING = /^[\s#>*_]*(?:item\s+)?ids?(?:\s+for\s+(?:reference|later))?\s*:?[\s*_]*$/i;
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
type Point = { line: number; column: number; offset?: number };
type Node = { type: string; children?: Node[]; position?: { start: Point; end: Point } };
const protectedNode = (type: string) => ['code', 'math', 'inlineMath', 'html', 'link', 'linkReference', 'image', 'imageReference'].includes(type);
/** Shaped like an id the app makes: letters and digits, no spaces, with a digit in it. */
const ID_SHAPE = /^(?=[a-z0-9_-]*\d)[a-z0-9_-]{6,40}$/i;
const KIND_WORD: Readonly<Record<string, string>> = { set: 'set', note: 'note', quiz: 'quiz', deck: 'presentation', folder: 'folder' };
const linkText = (title: string) => title.replace(/[[\]]/g, '').trim() || 'Open';

/** "Open quiz", or "Open flashcards" for a set's study mode: an address whose item this browser does not hold. */
function addressLabel(address: string): string | null {
  const [, kind, , mode] = /^#\/(set|note|quiz|deck|folder)\/([^/\s]+)(?:\/([a-z-]+))?/.exec(address) ?? [];
  if (!kind) return null;
  return `Open ${mode ? mode.replace(/-/g, ' ') : KIND_WORD[kind]}`;
}

/**
 * Reply text without the ids a model sometimes prints for the learner:
 * an inline code span holding only a saved item's id, its exact title, or
 * an in-app address becomes a link (named for the item, or "Open quiz" when
 * this browser does not hold it), and an "IDs for reference" list of
 * nothing but ids is dropped. Only exact matches change, and fenced code is
 * left alone, so real code in a reply is never touched.
 */
export function tidyReplyIds(text: string, items: ReadonlyMap<string, ReplyItem>, live = false): string {
  if (!text.includes('`') && !/\bids?\b/i.test(text)) return text;
  // A title printed as code links only when exactly one saved thing has it.
  const byTitle = new Map<string, ReplyItem | null>();
  for (const item of items.values()) {
    const key = item.title.trim().toLowerCase();
    if (key) byTitle.set(key, byTitle.has(key) ? null : item);
  }
  const replaceSpan = (span: string, inner: string) => {
    const value = inner.trim();
    const item = items.get(value);
    if (item) return `[${linkText(item.title)}](${item.href})`;
    const address = internalRoute(value);
    if (address) {
      const owner = items.get(ITEM_ADDRESS.exec(address)?.[1] ?? '');
      const label = owner ? linkText(owner.title) : addressLabel(address);
      return label ? `[${label}](${address})` : span;
    }
    const titled = byTitle.get(value.toLowerCase());
    if (titled) return `[${linkText(titled.title)}](${titled.href})`;
    return titled === null ? value : span;
  };
  // Markdown recognizes CR, LF and CRLF alike. Keep every original separator
  // and use parser offsets against the exact same source, not guessed columns.
  const split = text.split(/(\r\n|\r|\n)/);
  const lines = split.filter((_, i) => i % 2 === 0);
  const endings = split.filter((_, i) => i % 2 === 1);
  const starts = [0];
  for (let i = 0; i + 1 < lines.length; i++) starts.push(starts[i]! + lines[i]!.length + endings[i]!.length);
  // Ordinary streams rarely mention an exact saved item in code. Avoid a
  // second Markdown parse altogether when nothing could be rewritten.
  const mayChange = lines.some((line) => {
    if (IDS_HEADING.test(line)) return true;
    // Include overlapping pairs: an escaped or nested tick before a valid
    // span must not hide a genuine link candidate from this fast path.
    for (const [, span] of line.matchAll(/(?=(`[^`\n]+`))/g)) {
      if (span && replaceSpan(span, span.slice(1, -1)) !== span) return true;
    }
    return false;
  });
  if (!mayChange) return text;
  // A conservative plain-prose fast path: paired single ticks within one
  // line, no containers, links, escapes, math, autolinks or ID-list headings.
  // This avoids parsing even long normal streams with exact saved-item spans.
  const simple = !/[\\[\]<>$~@|]|https?:\/\/|www\.|``/i.test(text) && lines.every((line) =>
    !/^(?:\s|[-+*]|\d+[.)])/.test(line) && !IDS_HEADING.test(line) && ((line.match(/`/g)?.length ?? 0) % 2 === 0));
  if (simple) return lines.map((line, i) => line.replace(/`([^`\n]+)`/g, replaceSpan) + (endings[i] ?? '')).join('');
  // Very long, syntactically ambiguous streaming replies otherwise incur a
  // second expensive parse on every chunk. Render their original Markdown
  // until completion, when the exact links are resolved once.
  if (live && text.length > 8192) return text;
  // Match the syntax the renderer understands rather than guessing where fences
  // begin and end (list items, quotes, indentation, and literal inline ticks).
  const inline = new Map<number, Array<{ start: number; end: number; replacement: string }>>();
  const protectedLines = new Set<number>();
  const visit = (node: Node) => {
    const { start, end } = node.position ?? {};
    if (protectedNode(node.type)) {
      if (start && end && ['code', 'math', 'html'].includes(node.type)) {
        for (let line = start.line; line <= end.line; line++) protectedLines.add(line - 1);
      }
      return;
    }
    if (node.type === 'inlineCode' && start?.offset !== undefined && end?.offset !== undefined && start.line === end.line) {
      const span = text.slice(start.offset, end.offset);
      const match = /^`([^`\n]+)`$/.exec(span);
      if (match) {
        const replacement = replaceSpan(span, match[1]!);
        if (replacement !== span) {
          const line = inline.get(start.line - 1) ?? [];
          const base = starts[start.line - 1]!;
          line.push({ start: start.offset - base, end: end.offset - base, replacement });
          inline.set(start.line - 1, line);
        }
      }
      return;
    }
    node.children?.forEach(visit);
  };
  visit(parser.parse(text));
  const idLike = (value: string) => items.has(value) || ID_SHAPE.test(value);
  const out: Array<{ text: string; ending: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (protectedLines.has(i)) {
      out.push({ text: line, ending: endings[i] ?? '' });
      continue;
    }
    if (IDS_HEADING.test(line) && line.trim()) {
      // Drop the heading only when every row under it is an id.
      let j = i + 1;
      while (j < lines.length && !lines[j]!.trim()) j++;
      let k = j;
      while (k < lines.length && !protectedLines.has(k) && idLike(ID_ROW.exec(lines[k]!)?.[1] ?? '')) k++;
      const end = k;
      if (end > j && (end === lines.length || !/^\s*[-*+]\s/.test(lines[end]!))) {
        i = end - 1;
        while (out.length && !out[out.length - 1]!.text.trim()) out.pop();
        // At the very start, the blank lines after the list go too.
        if (!out.length) while (i + 1 < lines.length && !lines[i + 1]!.trim()) i++;
        continue;
      }
    }
    let result = line;
    for (const { start, end, replacement } of (inline.get(i) ?? []).reverse()) {
      result = result.slice(0, start) + replacement + result.slice(end);
    }
    out.push({ text: result, ending: endings[i] ?? '' });
  }
  return out.map(({ text, ending }, i) => text + (i + 1 < out.length ? ending : '')).join('');
}

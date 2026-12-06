import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { ClozeWarning, ProtectedSpan, ProtectedSpanKind, SourceRange } from './types.js';
import type { BlockType, ParsedBlock, ParsedDocument, ParsedTextNode } from './internal.js';

/**
 * Minimal structural view of the mdast tree produced by remark.
 * Local types are used instead of importing `mdast` (not a direct dependency).
 */
type MdNode = {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  depth?: number;
  children?: MdNode[];
  position?: {
    start: { offset?: number };
    end: { offset?: number };
  };
};

type WalkCtx = {
  blockId: string | null;
  headingDepth?: number;
  inStrong: boolean;
  inEmphasis: boolean;
  inLink: boolean;
  inListItem: boolean;
  inBlockquote: boolean;
  inTableCell: boolean;
};

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

function pad(n: number): string {
  return String(n).padStart(4, '0');
}

/**
 * Parse Markdown into structural blocks, prose text nodes (with absolute
 * ranges into the *original* source), protected spans, and warnings.
 *
 * Invariants:
 * - `textNode.text === source.slice(textNode.range.start, textNode.range.end)`
 *   always (raw source, including any backslash escapes), so candidate
 *   offsets derived from text nodes are valid source offsets.
 * - Inline code, fenced/indented code, inline/display math, link
 *   destinations, HTML, and bare URLs/autolinks are protected spans.
 * - Unclosed inline code / math delimiters that remark leaves as plain text
 *   are detected by a secondary scan, warned about, and protected to the end
 *   of their text node.
 */
export function parseMarkdownDocument(sourceMarkdown: string): ParsedDocument {
  if (typeof sourceMarkdown !== 'string') {
    throw new TypeError('parseMarkdownDocument: sourceMarkdown must be a string');
  }
  const source = sourceMarkdown;
  const tree = processor.parse(source) as unknown as MdNode;

  const blocks: ParsedBlock[] = [];
  const textNodes: ParsedTextNode[] = [];
  const protectedSpans: ProtectedSpan[] = [];
  const warnings: ClozeWarning[] = [];
  const protectedKeys = new Set<string>();
  const demotedTextNodeIds = new Set<string>();
  let blockCounter = 0;
  let textCounter = 0;

  function rangeOf(node: MdNode): SourceRange | null {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (typeof start !== 'number' || typeof end !== 'number' || end < start) return null;
    return { start, end };
  }

  function newBlock(type: BlockType, range: SourceRange, depth?: number): ParsedBlock {
    blockCounter += 1;
    const block: ParsedBlock = {
      blockId: `block-${pad(blockCounter)}`,
      type,
      range: { start: range.start, end: range.end },
      ...(depth !== undefined ? { depth } : {}),
    };
    blocks.push(block);
    return block;
  }

  function addProtected(kind: ProtectedSpanKind, range: SourceRange, blockId?: string | null): void {
    const key = `${kind}:${range.start}:${range.end}`;
    if (protectedKeys.has(key)) return;
    protectedKeys.add(key);
    protectedSpans.push({
      kind,
      raw: source.slice(range.start, range.end),
      range: { start: range.start, end: range.end },
      ...(blockId ? { blockId } : {}),
    });
  }

  function addWarning(code: ClozeWarning['code'], message: string, range?: SourceRange): void {
    warnings.push({ code, message, ...(range ? { range: { start: range.start, end: range.end } } : {}) });
  }

  function addTextNode(range: SourceRange, ctx: WalkCtx, demoted = false): ParsedTextNode | null {
    if (range.end <= range.start) return null;
    textCounter += 1;
    const node: ParsedTextNode = {
      nodeId: `text-${pad(textCounter)}`,
      blockId: ctx.blockId ?? '',
      text: source.slice(range.start, range.end),
      range: { start: range.start, end: range.end },
      context: {
        ...(ctx.headingDepth !== undefined ? { headingDepth: ctx.headingDepth } : {}),
        inStrong: ctx.inStrong,
        inEmphasis: ctx.inEmphasis,
        inLink: ctx.inLink,
        inListItem: ctx.inListItem,
        inBlockquote: ctx.inBlockquote,
        inTableCell: ctx.inTableCell,
      },
    };
    textNodes.push(node);
    if (demoted) demotedTextNodeIds.add(node.nodeId);
    return node;
  }

  /** Locate the URL text (or the parenthesised destination) inside a link/image raw slice. */
  function findDestinationRange(raw: string, rawStart: number, url?: string): SourceRange | null {
    const parenIdx = raw.indexOf('(');
    if (url) {
      if (parenIdx >= 0) {
        const found = raw.indexOf(url, parenIdx);
        if (found >= 0) return { start: rawStart + found, end: rawStart + found + url.length };
      }
      const bare = raw.indexOf(url);
      if (bare >= 0) return { start: rawStart + bare, end: rawStart + bare + url.length };
    }
    if (parenIdx >= 0) {
      // Fall back to the whole (...) segment, honouring quotes/escapes/balanced parens.
      let depth = 0;
      let quote = '';
      for (let i = parenIdx; i < raw.length; i += 1) {
        const ch = raw[i] as string;
        if (ch === '\\') {
          i += 1;
          continue;
        }
        if (quote) {
          if (ch === quote) quote = '';
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '(') {
          depth += 1;
        } else if (ch === ')') {
          depth -= 1;
          if (depth === 0) return { start: rawStart + parenIdx, end: rawStart + i + 1 };
        }
      }
    }
    return null;
  }

  function walkChildren(parent: MdNode, ctx: WalkCtx): void {
    const children = parent.children ?? [];
    children.forEach((child, i) => {
      const next = children[i + 1];
      let nextStartsDigit = false;
      if (next && next.type === 'text') {
        const nr = rangeOf(next);
        if (nr) nextStartsDigit = /^\d/.test(source.slice(nr.start, nr.end));
      }
      walk(child, ctx, nextStartsDigit);
    });
  }

  /** Locate the visible label inside a bracketed Markdown link, excluding the brackets. */
  function findLinkLabelRange(raw: string, rawStart: number): SourceRange | null {
    if (!raw.startsWith('[')) return null;
    let depth = 0;
    for (let i = 0; i < raw.length; i += 1) {
      const ch = raw[i] as string;
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === '[') {
        depth += 1;
      } else if (ch === ']') {
        depth -= 1;
        if (depth === 0) {
          return i > 1 ? { start: rawStart + 1, end: rawStart + i } : null;
        }
      }
    }
    return null;
  }

  function handleLink(node: MdNode, ctx: WalkCtx, range: SourceRange): void {
    const raw = source.slice(range.start, range.end);
    const onlyChild = node.children && node.children.length === 1 ? node.children[0] : undefined;
    const childValue = onlyChild && onlyChild.type === 'text' ? onlyChild.value : undefined;
    // Bare autolink / GFM literal link / <email>: the whole raw slice is the destination.
    if (childValue !== undefined && (raw === childValue || raw === `<${childValue}>`)) {
      addProtected('link-destination', range, ctx.blockId);
      return;
    }
    const dest = findDestinationRange(raw, range.start, node.url);
    if (dest) addProtected('link-destination', dest, ctx.blockId);
    // Visible link text is protected as well as the destination. Blanking only
    // the label would leave the same term visible in many URLs, leaking the answer.
    const label = findLinkLabelRange(raw, range.start);
    if (label) addProtected('link-text', label, ctx.blockId);
    walkChildren(node, { ...ctx, inLink: true });
  }

  function handleImage(node: MdNode, ctx: WalkCtx, range: SourceRange): void {
    const raw = source.slice(range.start, range.end);
    const alt = node.alt ?? '';
    if (alt.trim() !== '') {
      const altStart = raw.startsWith('![') ? 2 : raw.indexOf('[') + 1;
      if (altStart >= 2 && raw.slice(altStart, altStart + alt.length) === alt) {
        addTextNode(
          { start: range.start + altStart, end: range.start + altStart + alt.length },
          { ...ctx, inLink: false },
        );
      }
    }
    const dest = findDestinationRange(raw, range.start, node.url);
    if (dest) addProtected('link-destination', dest, ctx.blockId);
  }

  function checkUnclosedFence(raw: string, range: SourceRange): void {
    const firstBreak = raw.indexOf('\n');
    const firstLine = firstBreak >= 0 ? raw.slice(0, firstBreak) : raw;
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(firstLine);
    if (!open) return;
    const fence = open[1] as string;
    const ch = fence[0] as string;
    const closing = new RegExp(`^ {0,3}${ch === '`' ? '`' : '~'}{${fence.length},}\\s*$`);
    const rest = firstBreak >= 0 ? raw.slice(firstBreak + 1) : '';
    const closed = rest.split('\n').some((line) => closing.test(line.replace(/\r$/, '')));
    if (!closed) {
      addWarning('UNCLOSED_CODE', 'Unclosed fenced code block; the remainder is protected as code.', {
        start: range.start,
        end: range.start + firstLine.length,
      });
    }
  }

  /**
   * A single-$ inlineMath node whose content starts with a number and ends
   * with whitespace (or is followed by a digit-starting text node) is almost
   * certainly a currency pair ("$5 and $10") swallowed by remark-math rather
   * than mathematics like "$5 + 3$". Demote it back to plain prose text.
   */
  function isCurrencyDemotion(node: MdNode, range: SourceRange, nextStartsDigit: boolean): boolean {
    const raw = source.slice(range.start, range.end);
    if (!raw.startsWith('$') || raw.startsWith('$$')) return false;
    const inner = node.value ?? raw.slice(1, Math.max(1, raw.length - 1));
    if (!/^\d/.test(inner)) return false;
    if (/\s$/.test(inner)) return true;
    return /^\d[\d,]*(?:\.\d+)?\s/.test(inner) && nextStartsDigit;
  }

  function walk(node: MdNode, ctx: WalkCtx, nextStartsDigit = false): void {
    const range = rangeOf(node);
    switch (node.type) {
      case 'root': {
        walkChildren(node, ctx);
        return;
      }
      case 'heading': {
        if (!range) return;
        const block = newBlock('heading', range, node.depth);
        walkChildren(node, { ...ctx, blockId: block.blockId, headingDepth: node.depth });
        return;
      }
      case 'paragraph': {
        if (!range) return;
        const blockId = ctx.blockId ?? newBlock('paragraph', range).blockId;
        walkChildren(node, { ...ctx, blockId });
        return;
      }
      case 'list': {
        walkChildren(node, ctx);
        return;
      }
      case 'listItem': {
        if (!range) return;
        const block = newBlock('list-item', range);
        walkChildren(node, { ...ctx, blockId: block.blockId, inListItem: true });
        return;
      }
      case 'blockquote': {
        if (!range) return;
        const block = newBlock('blockquote', range);
        walkChildren(node, { ...ctx, blockId: block.blockId, inBlockquote: true });
        return;
      }
      case 'table':
      case 'tableRow': {
        walkChildren(node, ctx);
        return;
      }
      case 'tableCell': {
        if (!range) return;
        const block = newBlock('table-cell', range);
        walkChildren(node, { ...ctx, blockId: block.blockId, inTableCell: true });
        return;
      }
      case 'code': {
        if (!range) return;
        const block = newBlock('code-block', range);
        addProtected('code-block', range, block.blockId);
        checkUnclosedFence(source.slice(range.start, range.end), range);
        return;
      }
      case 'math': {
        if (!range) return;
        const block = newBlock('other', range);
        addProtected('display-math', range, block.blockId);
        return;
      }
      case 'html': {
        if (!range) return;
        const blockId = ctx.blockId ?? newBlock('other', range).blockId;
        addProtected('html', range, blockId);
        return;
      }
      case 'text': {
        if (!range) return;
        const activeCtx: WalkCtx = ctx.blockId
          ? ctx
          : { ...ctx, blockId: newBlock('other', range).blockId };
        addTextNode(range, activeCtx);
        return;
      }
      case 'inlineCode': {
        if (!range) return;
        const blockId = ctx.blockId ?? newBlock('other', range).blockId;
        addProtected('inline-code', range, blockId);
        return;
      }
      case 'inlineMath': {
        if (!range) return;
        const blockId = ctx.blockId ?? newBlock('other', range).blockId;
        if (isCurrencyDemotion(node, range, nextStartsDigit)) {
          addTextNode(range, { ...ctx, blockId }, true);
          return;
        }
        const raw = source.slice(range.start, range.end);
        addProtected(raw.startsWith('$$') ? 'display-math' : 'inline-math', range, blockId);
        return;
      }
      case 'emphasis': {
        walkChildren(node, { ...ctx, inEmphasis: true });
        return;
      }
      case 'strong': {
        walkChildren(node, { ...ctx, inStrong: true });
        return;
      }
      case 'delete': {
        walkChildren(node, ctx);
        return;
      }
      case 'link': {
        if (!range) return;
        handleLink(node, ctx, range);
        return;
      }
      case 'linkReference': {
        if (range) {
          const raw = source.slice(range.start, range.end);
          const label = findLinkLabelRange(raw, range.start);
          if (label) addProtected('link-text', label, ctx.blockId);
        }
        walkChildren(node, { ...ctx, inLink: true });
        return;
      }
      case 'image':
      case 'imageReference': {
        if (!range) return;
        handleImage(node, ctx, range);
        return;
      }
      case 'definition': {
        if (!range) return;
        const block = newBlock('other', range);
        const raw = source.slice(range.start, range.end);
        const dest = findDestinationRange(raw, range.start, node.url) ?? range;
        addProtected('link-destination', dest, block.blockId);
        return;
      }
      case 'footnoteDefinition': {
        if (!range) return;
        const block = newBlock('other', range);
        walkChildren(node, { ...ctx, blockId: block.blockId });
        return;
      }
      case 'thematicBreak': {
        if (range) newBlock('other', range);
        return;
      }
      case 'yaml':
      case 'toml': {
        if (!range) return;
        const block = newBlock('other', range);
        addProtected('html', range, block.blockId);
        addWarning('UNSUPPORTED_MARKDOWN_SKIPPED', `Skipped ${node.type} block.`, range);
        return;
      }
      case 'break':
      case 'footnoteReference': {
        return;
      }
      default: {
        if (node.children) walkChildren(node, ctx);
        return;
      }
    }
  }

  /**
   * Secondary scan of prose text nodes for delimiter runs remark left as
   * text: unclosed `$math` / `` `code`` (warn + protect to end of node) and
   * closed `\(...\)` / `\[...\]` math (protect, no warning). Escaped
   * delimiters (\$, \`, \*) are literal characters and are skipped.
   */
  function scanTextNode(tp: ParsedTextNode): void {
    const raw = tp.text;
    const base = tp.range.start;
    const n = raw.length;
    const protect = (kind: ProtectedSpanKind, a: number, b: number) =>
      addProtected(kind, { start: base + a, end: base + b }, tp.blockId);

    let i = 0;
    while (i < n) {
      const ch = raw[i] as string;
      if (ch === '\\') {
        const nx = raw[i + 1];
        if (nx === '(' || nx === '[') {
          const isDisplay = nx === '[';
          const closer = isDisplay ? '\\]' : '\\)';
          const closeIdx = raw.indexOf(closer, i + 2);
          if (closeIdx >= 0) {
            protect(isDisplay ? 'display-math' : 'inline-math', i, closeIdx + 2);
            i = closeIdx + 2;
            continue;
          }
          addWarning('UNCLOSED_MATH', 'Unclosed math delimiter; the remainder of the text is protected as math.', {
            start: base + i,
            end: base + n,
          });
          protect(isDisplay ? 'display-math' : 'inline-math', i, n);
          return;
        }
        i += nx === undefined ? 1 : 2;
        continue;
      }
      if (ch === '`') {
        let runEnd = i + 1;
        while (runEnd < n && raw[runEnd] === '`') runEnd += 1;
        const runLen = runEnd - i;
        let j = runEnd;
        let closedEnd = -1;
        while (j < n) {
          const k = raw.indexOf('`', j);
          if (k < 0) break;
          let ke = k + 1;
          while (ke < n && raw[ke] === '`') ke += 1;
          if (ke - k === runLen) {
            closedEnd = ke;
            break;
          }
          j = ke;
        }
        if (closedEnd >= 0) {
          protect('inline-code', i, closedEnd);
          i = closedEnd;
          continue;
        }
        addWarning('UNCLOSED_CODE', 'Unclosed inline code delimiter; the remainder of the text is protected as code.', {
          start: base + i,
          end: base + n,
        });
        protect('inline-code', i, n);
        return;
      }
      if (ch === '$') {
        const prev = i > 0 ? (raw[i - 1] as string) : '';
        const next = i + 1 < n ? (raw[i + 1] as string) : '';
        const prevOk = !/[\p{L}\p{N}_\\]/u.test(prev);
        if (!prevOk || next === '' || /\s/.test(next)) {
          i += 1;
          continue;
        }
        if (next === '$') {
          const closeIdx = raw.indexOf('$$', i + 2);
          if (closeIdx >= 0) {
            protect('display-math', i, closeIdx + 2);
            i = closeIdx + 2;
            continue;
          }
          addWarning('UNCLOSED_MATH', 'Unclosed display math delimiter; the remainder of the text is protected as math.', {
            start: base + i,
            end: base + n,
          });
          protect('display-math', i, n);
          return;
        }
        let j = i + 1;
        let found = -1;
        while (j < n) {
          const k = raw.indexOf('$', j);
          if (k < 0) break;
          const after = k + 1 < n ? (raw[k + 1] as string) : '';
          if (!/\d/.test(after)) {
            found = k;
            break;
          }
          j = k + 1;
        }
        if (found >= 0) {
          protect('inline-math', i, found + 1);
          i = found + 1;
          continue;
        }
        addWarning('UNCLOSED_MATH', 'Unclosed inline math delimiter; the remainder of the text is protected as math.', {
          start: base + i,
          end: base + n,
        });
        protect('inline-math', i, n);
        return;
      }
      i += 1;
    }
  }

  walk(tree, {
    blockId: null,
    inStrong: false,
    inEmphasis: false,
    inLink: false,
    inListItem: false,
    inBlockquote: false,
    inTableCell: false,
  });

  for (const tp of textNodes) {
    if (!demotedTextNodeIds.has(tp.nodeId)) scanTextNode(tp);
  }

  protectedSpans.sort(
    (a, b) => a.range.start - b.range.start || a.range.end - b.range.end || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0),
  );
  warnings.sort(
    (a, b) =>
      (a.range?.start ?? Number.MAX_SAFE_INTEGER) - (b.range?.start ?? Number.MAX_SAFE_INTEGER) ||
      (a.code < b.code ? -1 : a.code > b.code ? 1 : 0),
  );

  // Word count over prose only: text outside every protected span.
  const wordRe = /[\p{L}\p{N}]+(?:['’ʼ-][\p{L}\p{N}]+)*/gu;
  let wordCount = 0;
  for (const tp of textNodes) {
    const overlaps = protectedSpans
      .filter((s) => s.range.start < tp.range.end && tp.range.start < s.range.end)
      .sort((a, b) => a.range.start - b.range.start);
    let cursor = tp.range.start;
    const countIn = (from: number, to: number) => {
      if (to <= from) return;
      const slice = source.slice(from, to);
      wordCount += (slice.match(wordRe) ?? []).length;
    };
    for (const s of overlaps) {
      const segEnd = Math.max(cursor, Math.min(s.range.start, tp.range.end));
      countIn(cursor, segEnd);
      cursor = Math.max(cursor, Math.min(s.range.end, tp.range.end));
    }
    countIn(cursor, tp.range.end);
  }

  return { sourceMarkdown: source, blocks, textNodes, protectedSpans, warnings, wordCount };
}

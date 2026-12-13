import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { ClozeWarning, ProtectedSpan, ProtectedSpanKind, SourceRange } from './types.js';
import type { BlockType, ParsedBlock, ParsedDocument, ParsedTextNode } from './internal.js';
import { detectIllustrativeContent } from './illustrative.js';
import { mergeRanges } from './ranges.js';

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
  tableHeaderRow?: boolean;
};

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

function pad(n: number): string {
  return String(n).padStart(4, '0');
}

/**
 * Detect a YAML (`---`) or TOML (`+++`) front matter block at the very start
 * of the document. remark is not configured with a front-matter plugin, so
 * without this pre-scan the block is parsed as a setext heading or paragraph
 * and its metadata becomes blankable prose. A closing delimiter must arrive
 * within a small bounded window, and the body must contain at least one
 * metadata-shaped key (or TOML table/entry). A horizontal-rule-delimited
 * lesson therefore stays prose instead of being swallowed.
 */
function looksLikeYamlFrontMatterBody(lines: readonly string[]): boolean {
  let keys = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    // YAML list items and indented continuations are part of a metadata
    // value; only explicit `key:` lines make the block metadata-shaped.
    if (/^\s*-\s+\S/.test(line)) continue;
    if (/^\s+\S/.test(line)) continue;
    if (!/^(?:"[^"]+"|'[^']+'|[A-Za-z_][A-Za-z0-9_.-]*)\s*:\s*.*$/.test(line)) {
      return false;
    }
    keys += 1;
  }
  return keys > 0;
}

function looksLikeTomlFrontMatterBody(lines: readonly string[]): boolean {
  let entries = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    if (/^\[\[[^\]]+\]\]$/.test(trimmed) || /^\[[^\]]+\]$/.test(trimmed)) {
      entries += 1;
      continue;
    }
    if (/^[A-Za-z0-9_.-]+\s*=\s*.+$/.test(trimmed)) {
      entries += 1;
      continue;
    }
    if (/^\s+\S/.test(line)) continue;
    return false;
  }
  return entries > 0;
}

function looksLikeFrontMatterBody(opener: '---' | '+++', lines: readonly string[]): boolean {
  return opener === '+++' ? looksLikeTomlFrontMatterBody(lines) : looksLikeYamlFrontMatterBody(lines);
}

function detectFrontMatterRange(source: string): SourceRange | null {
  const MAX_FRONT_MATTER_LINES = 200;
  const MAX_FRONT_MATTER_CHARS = 16 * 1024;
  let lineStart = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  const firstBreak = source.indexOf('\n', lineStart);
  const firstEnd = firstBreak === -1 ? source.length : firstBreak;
  const opener = source.slice(lineStart, firstEnd).replace(/\r$/, '');
  if (opener !== '---' && opener !== '+++') return null;
  if (firstBreak === -1) return null;

  let pos = firstBreak + 1;
  let lines = 0;
  const bodyLines: string[] = [];
  while (pos <= source.length && lines < MAX_FRONT_MATTER_LINES && pos - lineStart <= MAX_FRONT_MATTER_CHARS) {
    const nextBreak = source.indexOf('\n', pos);
    const lineEnd = nextBreak === -1 ? source.length : nextBreak;
    const line = source.slice(pos, lineEnd).replace(/\r$/, '');
    if (line === opener) {
      // A bare delimiter pair is a horizontal-rule lesson unless the body
      // actually looks like YAML/TOML metadata. This keeps `---` dividers
      // and their instructional prose from being skipped.
      if (!looksLikeFrontMatterBody(opener, bodyLines)) return null;
      return { start: 0, end: nextBreak === -1 ? source.length : nextBreak + 1 };
    }
    bodyLines.push(line);
    lines += 1;
    if (nextBreak === -1) break;
    pos = nextBreak + 1;
  }
  return null;
}

/**
 * A footnote definition is bibliographic when it carries a citation identity:
 * a DOI/URL, or a parenthesized year plus a source marker (journal, volume,
 * pages, issue) or a page range. Explanatory footnotes such as `ATP is made
 * in mitochondria` keep their ordinary prose treatment and remain studyable.
 */
function looksLikeCitation(text: string): boolean {
  const value = text.trim();
  if (!value) return false;
  if (/\b(?:doi|https?:\/\/|www\.)\b/i.test(value)) return true;
  if (!/\((?:19|20)\d{2}[a-z]?\)/i.test(value)) return false;
  return (
    /\b(?:journal|volume|vol\.|issue|pp?\.|pages?|press|springer|elsevier|wiley|jstor|pubmed)\b/i.test(
      value,
    ) ||
    /\b\d+\s*[-–]\s*\d+\b/.test(value) ||
    /\b\d+\(\d+\)/.test(value)
  );
}

/**
 * Bracket-density guard. remark's link scanning degrades quadratically on
 * bracket-heavy input (long unmatched `[`/`]` runs, or tens of thousands of
 * citation brackets), which would freeze the server event loop or the
 * browser tab for seconds on a note well under the size limit. Past the
 * thresholds below the document is skipped with a warning instead of
 * parsed, mirroring the parse-failure path: no candidates, source intact.
 * Fenced code is excluded from the count because brackets there are code,
 * not link attempts (and remark never link-scans fenced content).
 */
const MAX_BRACKET_RUN = 500;
const MAX_TOTAL_BRACKETS = 20000;

function bracketDensityTooHigh(source: string): boolean {
  let total = 0;
  let run = 0;
  let longestRun = 0;
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;
  for (const line of source.split('\n')) {
    const withoutCr = line.endsWith('\r') ? line.slice(0, -1) : line;
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(withoutCr);
    if (inFence) {
      if (
        fenceMatch &&
        fenceMatch[1]?.[0] === fenceChar &&
        (fenceMatch[1]?.length ?? 0) >= fenceLen &&
        (fenceMatch[2] ?? '').trim() === ''
      ) {
        inFence = false;
      }
      run = 0;
      continue;
    }
    if (fenceMatch && !(fenceMatch[1]?.startsWith('`') && (fenceMatch[2] ?? '').includes('`'))) {
      inFence = true;
      fenceChar = fenceMatch[1]?.[0] ?? '';
      fenceLen = fenceMatch[1]?.length ?? 0;
      run = 0;
      continue;
    }
    for (const ch of withoutCr) {
      if (ch === '[' || ch === ']') {
        total += 1;
        run += 1;
        if (run > longestRun) longestRun = run;
      } else {
        run = 0;
      }
    }
    run = 0;
  }
  return longestRun > MAX_BRACKET_RUN || total > MAX_TOTAL_BRACKETS;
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
  const frontMatterRange = detectFrontMatterRange(source);
  if (bracketDensityTooHigh(source)) {
    return {
      sourceMarkdown: source,
      blocks: [],
      textNodes: [],
      protectedSpans: frontMatterRange
        ? [{ kind: 'frontmatter', raw: source.slice(frontMatterRange.start, frontMatterRange.end), range: frontMatterRange }]
        : [],
      illustrativeSpans: [],
      warnings: [
        {
          code: 'UNSUPPORTED_MARKDOWN_SKIPPED',
          message: 'Skipped Markdown with too many bracket characters to parse safely; no blanks were made from it.',
        },
      ],
      wordCount: 0,
    };
  }
  const tree = processor.parse(source) as unknown as MdNode;

  const blocks: ParsedBlock[] = [];
  const textNodes: ParsedTextNode[] = [];
  const protectedSpans: ProtectedSpan[] = [];
  const warnings: ClozeWarning[] = [];
  const protectedKeys = new Set<string>();
  const demotedNodes: ParsedTextNode[] = [];
  // End offset of an escape-extended inline-math span (see the inlineMath
  // case): remark-math nodes starting inside it are fragments of the same
  // formula and must not be protected again on their own ranges.
  let coveredInlineMathEnd = -1;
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

  function addTextNode(range: SourceRange, ctx: WalkCtx): ParsedTextNode | null {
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

  // The mdast walk is iterative (explicit stack, depth-first order). Deep
  // nesting such as `> > > …` thousands of levels returns a tree whose
  // recursive walk overflowed the call stack; the stack form handles any
  // depth the parser itself survived, in the same visit order.
  type WalkFrame = { node: MdNode; ctx: WalkCtx; nextStartsDigit: boolean };
  const walkStack: WalkFrame[] = [];

  function schedule(node: MdNode, ctx: WalkCtx, nextStartsDigit = false): void {
    walkStack.push({ node, ctx, nextStartsDigit });
  }

  function walkChildren(parent: MdNode, ctx: WalkCtx): void {
    const children = parent.children ?? [];
    for (let i = children.length - 1; i >= 0; i -= 1) {
      const child = children[i] as MdNode;
      const next = children[i + 1];
      let nextStartsDigit = false;
      if (next && next.type === 'text') {
        const nr = rangeOf(next);
        if (nr) nextStartsDigit = /^\d/.test(source.slice(nr.start, nr.end));
      }
      schedule(child, ctx, nextStartsDigit);
    }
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
        const altRange = {
          start: range.start + altStart,
          end: range.start + altStart + alt.length,
        };
        // Alt text cannot become a visible input, so a blank there would be
        // unrecoverable. Keep the prose node for context, but protect it.
        addProtected('image-alt', altRange, ctx.blockId);
        addTextNode(altRange, { ...ctx, inLink: false });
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
    return /^\d[\d,]*(?:\.\d+)?[.,;:!?)]?\s/.test(inner) && nextStartsDigit;
  }

  function walk(rootNode: MdNode, rootCtx: WalkCtx): void {
    schedule(rootNode, rootCtx);
    while (walkStack.length > 0) {
      const frame = walkStack.pop() as WalkFrame;
      processFrame(frame.node, frame.ctx, frame.nextStartsDigit);
    }
  }

  function processFrame(node: MdNode, ctx: WalkCtx, nextStartsDigit = false): void {
    const range = rangeOf(node);
    // Front matter is metadata, not study content. Skip AST nodes wholly
    // inside it so it contributes no blocks, candidates, or heading context.
    if (
      frontMatterRange &&
      range &&
      range.start >= frontMatterRange.start &&
      range.end <= frontMatterRange.end
    ) {
      return;
    }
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
      case 'table': {
        // GFM's first table row is the header row. Its cells are column
        // labels, not study content, so mark them before extraction can
        // consider the labels as blank candidates.
        const rows = node.children ?? [];
        for (let rowIndex = rows.length - 1; rowIndex >= 0; rowIndex -= 1) {
          schedule(rows[rowIndex] as MdNode, { ...ctx, tableHeaderRow: rowIndex === 0 });
        }
        return;
      }
      case 'tableRow': {
        walkChildren(node, ctx);
        return;
      }
      case 'tableCell': {
        if (!range) return;
        const block = newBlock('table-cell', range);
        if (ctx.tableHeaderRow) block.isTableHeader = true;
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
        if (range.start < coveredInlineMathEnd) return;
        const blockId = ctx.blockId ?? newBlock('other', range).blockId;
        // remark-math ends a single-$ span at an escaped `\$`
        // ("$a \$ b$" reads as "$a \$" plus prose), splitting the formula.
        // Re-derive the span escape-aware: the closing dollar is the next
        // unescaped `$` in the block. Later remark nodes inside the
        // extended span are covered by it and skipped above.
        const mathRaw = source.slice(range.start, range.end);
        if (!mathRaw.startsWith('$$') && mathRaw.includes('\\$')) {
          const mathBlock = blocks.find((candidate) => candidate.blockId === blockId);
          const bound = mathBlock ? mathBlock.range.end : source.length;
          let closeEnd = -1;
          for (let i = range.start + 1; i < bound; i += 1) {
            const ch = source[i] as string;
            if (ch === '\\') {
              i += 1;
              continue;
            }
            if (ch === '$') {
              closeEnd = i + 1;
              break;
            }
          }
          if (closeEnd > range.end) {
            addProtected('inline-math', { start: range.start, end: closeEnd }, blockId);
            coveredInlineMathEnd = closeEnd;
            return;
          }
        }
        if (isCurrencyDemotion(node, range, nextStartsDigit)) {
          const demotedNode = addTextNode(range, { ...ctx, blockId });
          if (demotedNode) demotedNodes.push(demotedNode);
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
        // Reference definitions do not render as prose, but their labels must
        // keep resolving. Protect the whole definition so a blank can never
        // break `[label]: destination` links elsewhere in the document.
        addProtected('link-definition', range, block.blockId);
        return;
      }
      case 'footnoteDefinition': {
        if (!range) return;
        const block = newBlock('other', range);
        if (looksLikeCitation(source.slice(range.start, range.end))) {
          addProtected('citation', range, block.blockId);
        }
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
      if (ch === '&') {
        const entity =
          /^&(?:[A-Za-z][A-Za-z0-9]{1,31}|#\d{1,7}|#x[0-9A-Fa-f]{1,6});/.exec(raw.slice(i));
        if (entity) {
          protect('html', i, i + entity[0].length);
          i += entity[0].length;
          continue;
        }
      }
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
        // Currency opener in prose that also carries real math later ("$5
        // and the formula $x+1$"): the amount's `$` must not pair with the
        // math opener, or the formula loses its protection. An amount
        // followed by whitespace before the next `$` is currency prose.
        if (/^\d/.test(next)) {
          const probeEnd = raw.indexOf('$', i + 1);
          if (probeEnd > i && /^\d[\d,]*(?:\.\d+)?[.,;:!?)]?\s/.test(raw.slice(i + 1, probeEnd))) {
            i += 1;
            continue;
          }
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
        // A lone `$` immediately followed by an amount ("It costs $5.") is
        // currency, not an unclosed math delimiter. Treat it as literal text
        // so the rest of the sentence stays eligible and no false warning is
        // surfaced. A real unclosed formula usually starts with a command or
        // identifier, not a bare number.
        if (/^\d/.test(next)) {
          i += 1;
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

  if (frontMatterRange) addProtected('frontmatter', frontMatterRange);

  walk(tree, {
    blockId: null,
    inStrong: false,
    inEmphasis: false,
    inLink: false,
    inListItem: false,
    inBlockquote: false,
    inTableCell: false,
  });

  // Demotion pairs the currency `$` with the next `$` in the source, which
  // may be the opener of a real formula ("$5 and the formula $x+1$"). When a
  // demoted node ends with that stolen `$` and the following source is one
  // spaceless run ending in `$`, the run between the two dollars is math:
  // protect it (opening dollar included) so no fragment of it can be blanked.
  for (const demotedNode of demotedNodes) {
    if (source[demotedNode.range.end - 1] !== '$') continue;
    const block = blocks.find((candidate) => candidate.blockId === demotedNode.blockId);
    const bound = block ? block.range.end : source.length;
    const following = source.slice(demotedNode.range.end, bound);
    const close = /^[^\s$][^$\s]*\$/.exec(following);
    if (!close) continue;
    addProtected(
      'inline-math',
      { start: demotedNode.range.end - 1, end: demotedNode.range.end + close[0].length },
      demotedNode.blockId,
    );
  }

  // Demoted currency nodes are scanned too: demotion only reclassifies the
  // currency pair itself, and a later real math span in the same text node
  // must still be protected. The scanner's own currency rule skips the
  // amount opener instead of pairing it with a later math opener.
  for (const tp of textNodes) {
    scanTextNode(tp);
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
  // Protected spans are merged and walked with a per-node binary search, so
  // dense documents (thousands of spans) stay linear instead of quadratic.
  const wordRe = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’ʼ-][\p{L}\p{M}\p{N}]+)*/gu;
  const mergedProtected = mergeRanges(protectedSpans.map((span) => span.range));
  const sortedTextNodes = [...textNodes].sort(
    (a, b) => a.range.start - b.range.start || a.range.end - b.range.end,
  );
  let wordCount = 0;
  const countIn = (from: number, to: number) => {
    if (to <= from) return;
    const slice = source.slice(from, to);
    wordCount += (slice.match(wordRe) ?? []).length;
  };
  for (const tp of sortedTextNodes) {
    // First merged span whose end is after this node's start.
    let lo = 0;
    let hi = mergedProtected.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if ((mergedProtected[mid] as SourceRange).end <= tp.range.start) lo = mid + 1;
      else hi = mid;
    }
    let cursor = tp.range.start;
    for (let i = lo; i < mergedProtected.length; i += 1) {
      const span = mergedProtected[i] as SourceRange;
      if (span.start >= tp.range.end) break;
      const segEnd = Math.max(cursor, Math.min(span.start, tp.range.end));
      countIn(cursor, segEnd);
      cursor = Math.max(cursor, Math.min(span.end, tp.range.end));
      if (cursor >= tp.range.end) break;
    }
    countIn(cursor, tp.range.end);
  }

  let illustrativeSpans: ParsedDocument['illustrativeSpans'] = [];
  try {
    illustrativeSpans = detectIllustrativeContent({
      sourceMarkdown: source,
      blocks,
      textNodes,
    });
  } catch {
    // Example protection must never take the whole document down. Parsing
    // and generation still work; the warning keeps the degradation visible.
    addWarning(
      'UNSUPPORTED_MARKDOWN_SKIPPED',
      'Illustrative-content detection failed; example protection may be incomplete.',
    );
  }

  return {
    sourceMarkdown: source,
    blocks,
    textNodes,
    protectedSpans,
    illustrativeSpans,
    warnings,
    wordCount,
  };
}

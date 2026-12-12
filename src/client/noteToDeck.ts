/**
 * Turn a saved note into a slide deck, on this device and with no AI.
 * Pure and deterministic: no DOM, no clock, no randomness — the same note
 * always gives the same slides. Loaded only when the learner asks.
 *
 * The note's title becomes the title slide. Each heading starts a new
 * section; a heading with no content of its own before a subheading becomes
 * a section slide. Lists become points, short paragraphs become points and
 * long ones become body text, and a code block, table, math block or
 * chart/diagram block is kept whole as the slide's visual. Long sections
 * continue on further slides ("Photosynthesis (2)") within the deck caps
 * in decks.ts; past the slide limit the rest is reported, never dropped
 * silently. The note itself is never changed.
 */

import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { MAX_DECK_SLIDES } from './decks';
import type { Layout, Slide, SlidesSpec } from './visuals/artifacts/design';

export type NoteToDeckResult = {
  spec: SlidesSpec | null;
  /** True when the note had nothing to put on a slide. */
  empty: boolean;
  /** Slides past the limit that were left out. */
  omittedSlides: number;
  /** Titles of the first omitted slides, for saying what was left out. */
  omittedHeadings: string[];
};

/** Field caps, the same as decks.ts enforces when the deck is stored. */
const CAPS = { title: 140, subtitle: 240, point: 240, body: 600, quote: 400, visual: 6_200 };

/** Minimal structural view of the mdast tree (as in core/markdown.ts). */
type MdNode = {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  depth?: number;
  lang?: string | null;
  ordered?: boolean;
  start?: number | null;
  checked?: boolean | null;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

/** Clip by code point, so an emoji at the boundary stays whole. */
const clip = (s: string, max: number): string => ([...s].length <= max ? s : [...s].slice(0, max).join(''));

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

const sliceOf = (source: string, node: MdNode): string => {
  const from = node.position?.start.offset;
  const to = node.position?.end.offset;
  return from === undefined || to === undefined ? '' : source.slice(from, to);
};

/** The words a node says, without Markdown marks (heading titles). */
function plainText(node: MdNode): string {
  if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'math' || node.type === 'inlineMath') return node.value ?? '';
  if (node.type === 'image' || node.type === 'imageReference') return node.alt ?? '';
  if (node.type === 'break') return ' ';
  return (node.children ?? []).map(plainText).join('');
}

/** Drop a YAML front-matter block so its keys never become slides. */
function stripFrontMatter(body: string): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body);
  if (!m) return body;
  const lines = (m[1] ?? '').split(/\r?\n/);
  const looks = lines.every(
    (l) => !l.trim() || l.trim().startsWith('#') || /^\s*-\s/.test(l) || /^\s+\S/.test(l) || /^["'][^"']*["']\s*:/.test(l) || /^[A-Za-z_][\w.-]*\s*:/.test(l)
  );
  return looks && lines.some((l) => /^\S[^:\s][^:]*:/.test(l)) ? body.slice(m[0].length) : body;
}

/** Ranges of spans a split must never cut through: code, math and links. */
function protectedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const scan = (re: RegExp) => {
    for (const m of text.matchAll(re)) ranges.push([m.index, m.index + m[0].length]);
  };
  scan(/(`+)[\s\S]*?\1/g);
  scan(/\$\$[\s\S]*?\$\$/g);
  scan(/(?<!\$)\$(?!\$)[^$\n]*?\$/g);
  scan(/\[[^\]]*\]\([^)]*\)/g);
  scan(/\[[^\]]*\]\[[^\]]*\]/g);
  return ranges.sort((a, b) => a[0] - b[0]);
}

const isProtected = (ranges: Array<[number, number]>, at: number): boolean => ranges.some(([a, b]) => at > a && at < b);

/** Split long text into pieces of at most `max` chars, breaking only outside code, math and link spans when it can. */
function splitLong(text: string, max: number): string[] {
  const ranges = protectedRanges(text);
  const pieces: string[] = [];
  let rest = text;
  let offset = 0;
  while ([...rest].length > max) {
    const head = [...rest].slice(0, max).join('');
    let cut = -1;
    for (let i = head.length - 1; i > 0; i -= 1) {
      if (head[i] === ' ' && !isProtected(ranges, i + offset)) {
        cut = i;
        break;
      }
    }
    if (cut <= 0) {
      // No safe break before the limit: take the first safe space after it.
      for (let i = max; i < rest.length; i += 1) {
        if (rest[i] === ' ' && !isProtected(ranges, i + offset)) {
          cut = i;
          break;
        }
      }
    }
    if (cut <= 0) {
      cut = max;
      const lo = rest.charCodeAt(cut - 1);
      const hi = rest.charCodeAt(cut);
      if (lo >= 0xd800 && lo <= 0xdbff && hi >= 0xdc00 && hi <= 0xdfff) cut -= 1;
    }
    const piece = rest.slice(0, cut).trim();
    if (piece) pieces.push(piece);
    offset += cut;
    rest = rest.slice(cut);
    const skipped = rest.length - rest.trimStart().length;
    offset += skipped;
    rest = rest.trimStart();
  }
  if (rest.trim()) pieces.push(rest.trim());
  return pieces.length ? pieces : [text];
}

/** A visual clipped at a line boundary, so its fences stay whole. */
function capVisual(text: string): string {
  if ([...text].length <= CAPS.visual) return text;
  const cut = text.lastIndexOf('\n', CAPS.visual);
  return clip(text.slice(0, cut > 0 ? cut : CAPS.visual), CAPS.visual);
}

type Item =
  | { kind: 'point'; text: string }
  | { kind: 'body'; text: string }
  | { kind: 'visual'; text: string }
  | { kind: 'quote'; text: string };

type Section = { heading: string; depth: number; parent: string; items: Item[] };

/** Short paragraphs become points; long ones become body text in cap-sized pieces. */
function proseItems(text: string, into: Item[]): void {
  const one = flat(text);
  if (!one) return;
  if ([...one].length <= CAPS.point) into.push({ kind: 'point', text: one });
  else for (const piece of splitLong(one, CAPS.body)) into.push({ kind: 'body', text: piece });
}

/** One list item's own words (its nested list is handled separately, in order). */
function itemWords(source: string, item: MdNode): string {
  const parts: string[] = [];
  for (const child of item.children ?? []) {
    if (child.type === 'list') continue;
    const words = child.type === 'paragraph' ? flat(sliceOf(source, child)) : flat(plainText(child) || (child.type === 'code' ? child.value ?? '' : ''));
    if (words) parts.push(words);
  }
  return parts.join(' ');
}

function listItems(source: string, list: MdNode, depth: number, into: Item[]): void {
  let n = typeof list.start === 'number' && list.start !== null ? list.start : 1;
  for (const item of list.children ?? []) {
    const words = itemWords(source, item);
    if (words) {
      const mark =
        item.checked === true ? '☑ ' : item.checked === false ? '☐ ' : list.ordered ? `${n}. ` : depth > 0 ? '— ' : '';
      const text = `${mark}${words}`;
      if ([...text].length <= CAPS.point) into.push({ kind: 'point', text });
      else for (const piece of splitLong(words, CAPS.body)) into.push({ kind: 'body', text: piece });
    }
    n += 1;
    for (const child of item.children ?? []) if (child.type === 'list') listItems(source, child, depth + 1, into);
  }
}

function blockItems(source: string, node: MdNode, into: Item[]): void {
  switch (node.type) {
    case 'paragraph': {
      // A paragraph holding only a formula is a math block in one line.
      const only = node.children?.length === 1 ? node.children[0] : undefined;
      if (only?.type === 'math' || only?.type === 'inlineMath') into.push({ kind: 'visual', text: capVisual(sliceOf(source, node).trim()) });
      else proseItems(sliceOf(source, node), into);
      break;
    }
    case 'list':
      listItems(source, node, 0, into);
      break;
    case 'code': {
      // Kept whole, fence and all (an indented block gets a fence of its own).
      const raw = sliceOf(source, node);
      const text = /^ {0,3}(`{3,}|~{3,})/.test(raw) ? raw : `\`\`\`${node.lang ?? ''}\n${node.value ?? ''}\n\`\`\``;
      into.push({ kind: 'visual', text: capVisual(text.trim()) });
      break;
    }
    case 'math': {
      const raw = flat(sliceOf(source, node)) || `$$${node.value ?? ''}$$`;
      // The $$ form needs its line breaks back around a long formula.
      into.push({ kind: 'visual', text: capVisual(/^\$\$/.test(raw) ? sliceOf(source, node).trim() : `$$\n${node.value ?? ''}\n$$`) });
      break;
    }
    case 'table':
      into.push({ kind: 'visual', text: capVisual(sliceOf(source, node).trim()) });
      break;
    case 'blockquote': {
      const paras = (node.children ?? [])
        .filter((c) => c.type === 'paragraph')
        .map((c) => flat(sliceOf(source, c)))
        .filter(Boolean);
      const joined = paras.join('\n\n');
      if (joined && [...joined].length <= CAPS.quote) into.push({ kind: 'quote', text: joined });
      else for (const p of paras) proseItems(p, into);
      break;
    }
    default:
      break;
  }
}

const blankSlide = (layout: Layout, title: string, subtitle: string): Slide => ({
  layout,
  title,
  subtitle,
  points: [],
  body: '',
  quote: '',
  by: '',
  big: '',
  visual: '',
  notes: ''
});

/** "Photosynthesis (2)", clipped so the suffix always fits the title cap. */
function continuedTitle(heading: string, n: number): string {
  const suffix = ` (${n})`;
  return `${clip(heading, CAPS.title - suffix.length)}${suffix}`;
}

/** Pack one section's items into slides that respect every cap. */
function packSection(section: Section, docTitle: string, out: Slide[]): void {
  const base = section.heading || docTitle;
  let index = 0;
  let points: string[] = [];
  let bodyParts: string[] = [];
  let visual = '';
  let quote = '';
  const bodyLength = () => bodyParts.reduce((n, p) => n + p.length + 2, 0);

  const flush = () => {
    const hasBody = bodyParts.length > 0;
    const slide: Slide = {
      ...blankSlide('points', index === 0 ? base : continuedTitle(base, index + 1), clip(section.parent, CAPS.subtitle)),
      points,
      body: bodyParts.join('\n\n'),
      quote: quote && !hasBody ? quote : '',
      visual
    };
    if (quote && (hasBody || visual)) {
      // A quote sharing its slide with body text or a visual rides in the body.
      slide.body = [quote, ...bodyParts].join('\n\n');
      slide.quote = '';
    }
    slide.layout = visual ? (points.length || hasBody || quote ? 'split' : 'visual') : quote && !hasBody ? 'quote' : points.length || hasBody ? 'points' : 'section';
    if (!visual && !points.length && !hasBody && !quote) slide.layout = 'section';
    out.push(slide);
    index += 1;
    points = [];
    bodyParts = [];
    visual = '';
    quote = '';
  };
  const dirty = () => points.length > 0 || bodyParts.length > 0 || visual !== '' || quote !== '';

  for (const item of section.items) {
    if (item.kind === 'visual') {
      if (visual) flush();
      visual = item.text;
    } else if (item.kind === 'point') {
      if (points.length >= 8) flush();
      points.push(item.text);
    } else if (item.kind === 'body') {
      if (bodyLength() + item.text.length > CAPS.body && (dirty() || bodyParts.length)) flush();
      // A lone piece longer than the cap was already split to the cap.
      bodyParts.push(item.text);
    } else {
      if (!dirty()) quote = item.text;
      else if (bodyLength() + item.text.length <= CAPS.body) bodyParts.push(item.text);
      else {
        flush();
        quote = item.text;
      }
    }
  }
  if (dirty() || index === 0) flush();
}

/**
 * The deck for a note ({ title, body }), or an empty result when the note
 * has nothing to show. Pure: same note, same slides.
 */
export function noteToDeck(note: { title: string; body: string }): NoteToDeckResult {
  const source = stripFrontMatter(note.body ?? '');
  if (!source.trim()) return { spec: null, empty: true, omittedSlides: 0, omittedHeadings: [] };
  const root = processor.parse(source) as unknown as MdNode;
  const noteTitle = flat(note.title ?? '');
  const sections: Section[] = [];
  let docTitle = noteTitle;
  let sawHeading = false;
  let current: Section = { heading: '', depth: 0, parent: '', items: [] };
  sections.push(current);
  // Heading stack by depth, for each section's parent heading.
  const byDepth = new Map<number, string>();

  for (const node of root.children ?? []) {
    if (node.type === 'heading') {
      const text = clip(flat(plainText(node)), CAPS.title);
      const first = !sawHeading && sections.every((s) => s.items.length === 0);
      sawHeading = true;
      if (node.depth === 1 && first && (!docTitle || text.toLowerCase() === docTitle.toLowerCase())) {
        // The document's own title heading: it names the title slide.
        if (!docTitle) docTitle = text;
        continue;
      }
      const depth = node.depth ?? 2;
      const parent = [...byDepth.entries()]
        .filter(([d]) => d < depth)
        .sort((a, b) => b[0] - a[0])[0]?.[1] ?? '';
      current = { heading: text, depth, parent, items: [] };
      sections.push(current);
      byDepth.set(depth, text);
      for (const d of [...byDepth.keys()]) if (d > depth) byDepth.delete(d);
    } else {
      blockItems(source, node, current.items);
    }
  }

  const headingTexts = sections.map((s) => s.heading).filter(Boolean);
  const totalItems = sections.reduce((n, s) => n + s.items.length, 0);
  if (!headingTexts.length && totalItems === 0) return { spec: null, empty: true, omittedSlides: 0, omittedHeadings: [] };

  const title = clip(docTitle || headingTexts[0] || 'Untitled presentation', CAPS.title);
  const slides: Slide[] = [];
  for (const section of sections) {
    if (!section.heading && section.items.length === 0) continue;
    packSection(section, title, slides);
  }
  if (!slides.length) return { spec: null, empty: true, omittedSlides: 0, omittedHeadings: [] };

  // The title slide, unless the first slide already is a bare section
  // slide with the same title (then it simply becomes the title slide).
  const firstSlide = slides[0]!;
  if (firstSlide.layout === 'section' && firstSlide.title === title) firstSlide.layout = 'title';
  else slides.unshift(blankSlide('title', title, ''));

  const kept = slides.slice(0, MAX_DECK_SLIDES);
  const omitted = slides.slice(MAX_DECK_SLIDES);
  return {
    spec: { title, theme: 'auto', slides: kept },
    empty: false,
    omittedSlides: omitted.length,
    omittedHeadings: omitted.map((s) => s.title || s.subtitle).filter(Boolean).slice(0, 6)
  };
}

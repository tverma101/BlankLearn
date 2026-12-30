/**
 * Turn a saved note into a slide deck, on this device and with no AI. Pure and
 * deterministic: the same note always gives the same slides.
 *
 * The note's title becomes the title slide and each heading starts a new
 * slide; a heading with nothing under it but subheadings becomes a section
 * slide. Short paragraphs and plain lists become points. Numbered, nested and
 * checked lists, pictures, code, tables and formulas stay as they are written, in
 * the slide's text, and a chart or diagram is drawn beside it. A long section runs
 * on over further slides ("Photosynthesis (2)"), each kept to about what reads
 * from across a room. Past the slide limit the rest is reported, never
 * dropped silently. The note itself is never changed.
 */

import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { DECK_MAX_POINTS, DECK_SLIDE_CAPS as CAPS, MAX_DECK_SLIDES } from './decks';
import { visualFence, type Slide, type SlidesSpec } from './visuals/artifacts/design';

export type NoteToDeckResult = {
  /** Null when the note had nothing to put on a slide. */
  spec: SlidesSpec | null;
  /** Slides past the limit that were left out, and the titles of the first few. */
  omittedSlides: number;
  omittedHeadings: string[];
};

type MdNode = {
  type: string;
  value?: string;
  alt?: string | null;
  depth?: number;
  lang?: string | null;
  ordered?: boolean;
  checked?: boolean | null;
  children?: MdNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();
const isHighHalf = (code: number) => code >= 0xd800 && code <= 0xdbff;
/** The first `max` characters, never half an emoji. Caps count as the store does, in UTF-16 units. */
const clip = (s: string, max: number): string => (max <= 0 ? '' : s.length <= max ? s : s.slice(0, isHighHalf(s.charCodeAt(max - 1)) ? max - 1 : max));

const sliceOf = (source: string, node: MdNode): string => source.slice(node.position?.start.offset ?? 0, node.position?.end.offset ?? 0);

/** The words a node says, without Markdown marks (heading titles). */
function plainText(node: MdNode): string {
  if (node.type === 'image' || node.type === 'imageReference') return node.alt ?? '';
  if (node.type === 'break') return ' ';
  return node.value ?? (node.children ?? []).map(plainText).join('');
}

/** Drop a YAML front-matter block so its keys never become slides. */
function stripFrontMatter(body: string): string {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body);
  const lines = (m?.[1] ?? '').split(/\r?\n/);
  const yaml = lines.every((l) => /^\s*(?:$|#|-\s)|^\s+\S|^["']?[A-Za-z_][\w. -]*["']?\s*:/.test(l)) && lines.some((l) => /^\S[^:]*:/.test(l));
  return m && yaml ? body.slice(m[0].length) : body;
}

/** Spans a split should not cut through: code, math, links and marked text. */
function spansOf(text: string): Array<[number, number]> {
  return [
    /(`+)[\s\S]*?\1/g,
    /\$\$[\s\S]*?\$\$/g,
    /(?<!\$)\$(?!\$)[^$\n]*?\$/g,
    /\[[^\]]*\][([][^)\]]*[)\]]/g,
    /\*\*\*[\s\S]*?\*\*\*/g,
    /___[\s\S]*?___/g,
    /\*\*[\s\S]*?\*\*/g,
    /__[\s\S]*?__/g,
    /~~[\s\S]*?~~/g,
    /(?<!\*)\*(?!\*)[^*\n]*?\*(?!\*)/g,
    /(?<!_)_(?!_)[^_\n]*?_(?!_)/g
  ].flatMap((re) => [...text.matchAll(re)].map((m): [number, number] => [m.index, m.index + m[0].length]));
}

/** `text` in pieces of at most `max`, broken at the last sentence or space that isn't inside code, math or a link when there is one. */
function splitLong(text: string, max: number): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  const limit = Math.max(1, max);
  while (rest.length > limit) {
    const spans = spansOf(rest);
    const free = (at: number) => !spans.some(([a, b]) => at > a && at < b);
    const spaces = [...rest.slice(0, limit + 1).matchAll(/\s/g)].map((m) => m.index).filter((at) => at > 0);
    const sentence = spaces.filter((at) => at > limit / 2 && /[.!?]/.test(rest[at - 1]!) && free(at)).at(-1);
    let cut = sentence ?? spaces.filter(free).at(-1);
    if (cut === undefined) {
      // No free space: cut just before a span that fits in a piece of its own, or else inside one.
      // A piece over the cap would lose its end when the deck is saved.
      const before = spans.filter(([a, b]) => a > 0 && a <= limit && b > limit && b - a <= limit && free(a)).map(([a]) => a);
      cut = before.length ? Math.max(...before) : (spaces.at(-1) ?? clip(rest, limit).length);
    }
    if (cut <= 0) cut = Math.min(rest.length, limit);
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  return rest ? [...pieces, rest] : pieces;
}

/** `lines` gathered into blocks of at most `max`, each wrapped in `head` and `tail`: a long table keeps its header, long code its fences. */
function splitLines(lines: readonly string[], head: string, tail: string, max: number): string[] {
  const room = max - head.length - tail.length;
  // Code with a very long backtick run needs a fence that leaves little or no
  // room for the code itself, so it is split as plain text instead.
  if (room < max / 4) return splitLong(lines.join('\n'), max);
  const out: string[] = [];
  let held = '';
  for (const line of lines.flatMap((l) => (l.length < room ? [l] : splitLong(l, room - 1)))) {
    if (held && held.length + line.length + 1 > room) {
      out.push(head + held + tail);
      held = '';
    }
    held += held ? `\n${line}` : line;
  }
  return held || !out.length ? [...out, head + held + tail] : out;
}

/** A `line` is a short paragraph: a point, unless it lands in body text. `lines`: about how many lines of a full-width slide it takes. */
type Item = { kind: 'point' | 'line' | 'body' | 'visual' | 'quote'; text: string; lines: number };

/** Characters that fit across a slide, and lines that fit down it, at a size that reads from the back of a room. */
const ACROSS = 72;
const DOWN = 11;
const linesOf = (text: string) => text.split('\n').reduce((n, line) => n + Math.max(1, Math.ceil(line.length / ACROSS)), 0);
const item = (kind: Item['kind'], text: string, lines = linesOf(text)): Item => ({ kind, text, lines });

/** The most of a slide a picture takes (`.dz-text .media-img` keeps it to that): room for a line or two with it, not for another. */
const PICTURE_LINES = 8;
const picturesIn = (node: MdNode): number => (node.type === 'image' ? 1 : (node.children ?? []).reduce((n, child) => n + picturesIn(child), 0));

/** A paragraph: a point when it is short, body text when it is long. */
function prose(text: string): Item[] {
  const one = flat(text);
  if (!one) return [];
  return one.length <= CAPS.point ? [item('line', one)] : splitLong(one, CAPS.body).map((piece) => item('body', piece));
}

/** A paragraph, with each picture in it as body text of its own: a point can't show one. */
function paragraph(source: string, node: MdNode): Item[] {
  const say = (nodes: readonly MdNode[]) => prose(nodes.map((n) => sliceOf(source, n)).join('').replace(/^\s*>\s?/gm, ''));
  const out: Item[] = [];
  let words: MdNode[] = [];
  for (const child of node.children ?? []) {
    const picture = picturesIn(child) ? sliceOf(source, child) : '';
    if (!picture) {
      words.push(child);
      continue;
    }
    out.push(...say(words), ...(picture.length <= CAPS.body ? [item('body', picture, PICTURE_LINES)] : prose(plainText(child))));
    words = [];
  }
  return [...out, ...say(words)];
}

function listItems(source: string, list: MdNode): Item[] {
  const items = list.children ?? [];
  const isPlain = !list.ordered && !picturesIn(list) && items.every((li) => typeof li.checked !== 'boolean' && li.children?.length === 1 && li.children[0]!.type === 'paragraph' && sliceOf(source, li.children[0]!).length <= CAPS.point);
  if (isPlain) return items.map((li) => item('point', flat(sliceOf(source, li.children![0]!))));
  // Numbers, nesting and ticks only survive as Markdown. Each entry keeps its own number, so a list can run on to the next slide.
  return items.flatMap((li) => {
    const text = sliceOf(source, li).trimEnd();
    const pictures = picturesIn(li);
    if (text.length <= CAPS.body && pictures < 2) return text ? [item('body', text, linesOf(text) + pictures * PICTURE_LINES)] : [];
    const [first, ...others] = (li.children ?? []).flatMap((child) => (child.type === 'list' ? listItems(source, child) : blockItems(source, child)));
    if (!first) return [];
    // In pieces, the first one keeps the number or tick. Code, a formula or a table would break behind one.
    const mark = /^(?:\d+[.)]|[-*+] \[[ x]\]) /i.exec(text)?.[0] ?? '';
    const marked = mark && (first.kind === 'line' || first.kind === 'body') && !first.text.includes('\n') && mark.length + first.text.length <= CAPS.body;
    return [marked ? item('body', mark + first.text, first.lines) : first, ...others];
  });
}

function blockItems(source: string, node: MdNode): Item[] {
  const raw = sliceOf(source, node).trim();
  switch (node.type) {
    case 'paragraph':
      // A formula alone on its line is a display formula.
      return node.children?.length === 1 && node.children[0]!.type === 'inlineMath' ? mathItems(node.children[0]!.value ?? '') : picturesIn(node) ? paragraph(source, node) : prose(raw);
    case 'list':
      return listItems(source, node);
    case 'code': {
      const visual = visualFence(raw);
      if (visual) return [item('visual', visual, 0)];
      const value = node.value ?? '';
      const fence = '`'.repeat(Math.max(3, ...[...value.matchAll(/`+/g)].map((m) => m[0].length + 1)));
      // Two lines on top for the panel around it.
      return splitLines(value.split('\n'), `${fence}${/^[\w+#.-]{1,20}$/.test(node.lang ?? '') ? node.lang : ''}\n`, `\n${fence}`, CAPS.body).map((text) => item('body', text, text.split('\n').length));
    }
    case 'math':
      return mathItems(node.value ?? '');
    case 'table': {
      const [head = '', rule = '', ...rows] = raw.split('\n').map((l) => l.trim());
      const top = `${head}\n${rule}\n`;
      // A header too long to repeat can't be a table on a slide: its rows become text.
      if (top.length > CAPS.body / 2 || rows.some((r) => r.length + top.length >= CAPS.body)) return [head, ...rows].flatMap((r) => prose(r.replace(/^\||\|$/g, '').replace(/\s*\|\s*/g, ' · ')));
      return splitLines(rows, top, '', CAPS.body).map((text) => item('body', text, (text.split('\n').length - 1) * 1.4));
    }
    case 'blockquote': {
      const quote = !picturesIn(node) && (node.children ?? []).every((c) => c.type === 'paragraph') ? flat((node.children ?? []).map((c) => sliceOf(source, c).replace(/^\s*>\s?/gm, '')).join(' ')) : '';
      if (quote && quote.length <= CAPS.quote) return [item('quote', quote)];
      return (node.children ?? []).flatMap((child) => (child.type === 'paragraph' ? paragraph(source, child) : blockItems(source, child)));
    }
    case 'heading':
      // Only one inside a list or quote gets here: the others name slides.
      return prose(plainText(node));
    case 'html':
      return prose(raw.replace(/<!--[\s\S]*?-->/g, ''));
    default:
      return [];
  }
}

/** A display formula; one too long for a slide is kept as its source. */
function mathItems(tex: string): Item[] {
  const text = `$$\n${tex.trim()}\n$$`;
  if (!tex.trim()) return [];
  return text.length <= CAPS.body ? [item('body', text, 2)] : splitLines(tex.split('\n'), '```\n', '\n```', CAPS.body).map((piece) => item('body', piece));
}

const slideOf = (more: Partial<Slide>): Slide => ({ layout: 'points', title: '', subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '', ...more });

/** "Photosynthesis (2)", clipped so the number always fits. */
const pageTitle = (heading: string, page: number): string => (page === 1 ? heading : `${clip(heading, CAPS.title - 5)} (${page})`);

/**
 * One section's items as slides. A slide shows its points above its body text,
 * so once there is body text a later point joins it there as a line of its
 * own, and everything stays in the note's order.
 */
function sectionSlides(heading: string, parent: string, items: readonly Item[]): Slide[] {
  const slides: Slide[] = [];
  let points: string[] = [];
  let body = '';
  let visual = '';
  let lines = 0;
  const add = (more: Partial<Slide>) => slides.push(slideOf({ title: pageTitle(heading, slides.length + 1), subtitle: clip(parent, CAPS.subtitle), ...more }));
  const flush = () => {
    if (points.length || body || visual) add({ points, body, visual, layout: !visual ? 'points' : points.length || body ? 'split' : 'visual' });
    points = [];
    body = '';
    visual = '';
    lines = 0;
  };
  const isListLine = (text: string) => /^(?:[-*+]|\d+[.)])\s/.test(text);
  for (const next of items) {
    if (next.kind === 'quote') {
      flush();
      add({ layout: 'quote', quote: next.text });
      continue;
    }
    if (next.kind === 'visual') {
      // Beside a picture there is half the width, so only a little text shares its slide.
      if (visual || lines > DOWN / 2) flush();
      visual = next.text;
      lines *= 2;
      continue;
    }
    const cost = visual ? next.lines * 2 : next.lines;
    const pointed = next.kind !== 'body';
    const asPoint = pointed && !body;
    // Entries of one list stay one list; anything else starts a new paragraph.
    const text = next.kind === 'point' ? `- ${next.text}` : next.text;
    const joined = body ? `${body}${isListLine(text) && isListLine(body.split(/\n(?!\s)/).at(-1) ?? '') ? '\n' : '\n\n'}${text}` : next.text;
    if (lines > 0 && (lines + cost > DOWN || (asPoint ? points.length >= DECK_MAX_POINTS : joined.length > CAPS.body))) {
      flush();
      if (pointed) points.push(next.text);
      else body = next.text;
      lines = next.lines;
    } else {
      if (asPoint) points.push(next.text);
      else body = joined;
      lines += cost;
    }
  }
  flush();
  if (!slides.length) add({ layout: 'section' });
  return slides;
}

/** The deck for a note, or a null one when the note has nothing to show. */
export function noteToDeck(note: { title: string; body: string }): NoteToDeckResult {
  const source = stripFrontMatter(note.body);
  const root = processor.parse(source) as unknown as MdNode;
  type Section = { heading: string; parent: string; items: Item[] };
  let title = clip(flat(note.title), CAPS.title);
  const sections: Section[] = [{ heading: '', parent: '', items: [] }];
  /** The headings above this point, outermost first. */
  let above: Array<{ depth: number; text: string }> = [];
  for (const node of root.children ?? []) {
    const current = sections[sections.length - 1]!;
    if (node.type !== 'heading') {
      current.items.push(...blockItems(source, node));
      continue;
    }
    const text = clip(flat(plainText(node)), CAPS.title);
    if (!text) continue;
    // A first heading that is the note's own title names the title slide instead of making one.
    if (node.depth === 1 && sections.length === 1 && !current.items.length && (!title || text.toLowerCase() === title.toLowerCase())) {
      title ||= text;
      continue;
    }
    above = above.filter((h) => h.depth < (node.depth ?? 1));
    sections.push({ heading: text, parent: above.at(-1)?.text ?? '', items: [] });
    above.push({ depth: node.depth ?? 1, text });
  }

  const used = sections.filter((s) => s.heading || s.items.length);
  if (!used.length) return { spec: null, omittedSlides: 0, omittedHeadings: [] };
  title ||= used.find((s) => s.heading)?.heading ?? 'Untitled presentation';
  const slides = [slideOf({ layout: 'title', title }), ...used.flatMap((s) => sectionSlides(s.heading || title, s.parent, s.items))];
  const omitted = slides.slice(MAX_DECK_SLIDES);
  return {
    spec: { title, theme: 'auto', slides: slides.slice(0, MAX_DECK_SLIDES) },
    omittedSlides: omitted.length,
    omittedHeadings: omitted.map((s) => s.title).slice(0, 6)
  };
}

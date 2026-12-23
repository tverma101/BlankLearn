/**
 * A saved presentation as a real PowerPoint file, written in the browser and
 * loaded only when the learner asks for it. No server and no new dependency.
 *
 * It is built the way PowerPoint builds one: a theme, a master, and a layout
 * for each kind of slide, with every title, list and caption in its layout's
 * placeholder. So Outline view, "New Slide" and changing the theme all work.
 * Charts are PowerPoint charts with their data (pptx/chart.ts), tables are
 * tables, speaker notes are notes. A drawing PowerPoint has no form for (a
 * diagram, a graph) goes in as a picture the caller has drawn; one that
 * couldn't be drawn is named on its slide, with its text in the notes.
 *
 * Same deck and pictures, same bytes. Text is escaped and cleared of anything
 * XML can't hold, so no note can break the file.
 */

import { strToU8, zipSync } from 'fflate';
import { fileStem } from './cardNotes';
import { downloadBytesFile } from './exportAnki';
import { chartAlt, chartWorkbook, chartXml, readNativeChart } from './pptx/chart';
import { blocksOf, lineRuns, type Block, type Para, type Run } from './pptx/text';
import { contentTypesXml, esc, inches, NS_A, NS_C, NS_P, NS_R, RELS_TYPE, relsXml, XML_HEAD, ZIP_OPTIONS, type Rel } from './pptx/xml';
import { readSlide, type Slide, type Theme } from './visuals/artifacts/design';
import { KIND_LABEL, visualKind } from './visuals/specs';

export type PptxDeck = { title: string; theme: Theme; slides: readonly Slide[] };
export type Picture = { png: Uint8Array; width: number; height: number };
/** `undrawn`: how many drawings are only named on their slide. */
export type PptxResult = { bytes: Uint8Array; undrawn: number };

// --- colours -----------------------------------------------------------------------------

type Palette = { bg: string; fg: string; muted: string; line: string; accents: readonly string[] };

const ON_LIGHT = ['0F8F6B', '8A3FE0', 'D9480F', 'A36A00'];
const ON_DARK = ['17D69E', 'B58CFF', 'FF8A70', 'FFC81F'];
/** The slide colours in styles/design.css; "auto" is the app's light look. The last four accents only colour charts. */
const THEMES: Record<Theme, Palette> = {
  auto: { bg: 'EFF3F0', fg: '0A0E0C', muted: '5F6C64', line: 'C5D1CA', accents: ['1D4ED8', 'C6F135', ...ON_LIGHT] },
  paper: { bg: 'FBFAF7', fg: '1B1B1F', muted: '55555E', line: 'D9D6CF', accents: ['2F5FD0', 'B5421F', ...ON_LIGHT] },
  night: { bg: '0D1020', fg: 'EEF0FF', muted: 'A6ABC8', line: '2A3050', accents: ['8EA8FF', 'FFCF5C', ...ON_DARK] },
  ocean: { bg: '062A3A', fg: 'E8F7FB', muted: '9FC9D6', line: '154A5F', accents: ['4FD1E8', 'FFD36E', ...ON_DARK] },
  sunset: { bg: '2B1020', fg: 'FFF1EA', muted: 'E2B7B0', line: '5A2A3C', accents: ['FF8A5C', 'FFD166', ...ON_DARK] },
  forest: { bg: '0F2318', fg: 'ECF7EE', muted: 'A7C9B0', line: '24452F', accents: ['7DDC8F', 'E8D27A', ...ON_DARK] },
  mono: { bg: 'FFFFFF', fg: '111111', muted: '555555', line: 'D0D0D0', accents: ['111111', '777777', '444444', '999999', '2B2B2B', 'B0B0B0'] }
};
const NOTES_PALETTE: Palette = { ...THEMES.mono, fg: '000000' };

/** On every computer and in every viewer, so a slide never reflows in a stand-in font. */
const FONT = 'Arial';
const CODE_FONT = 'Courier New';

// --- where things go ---------------------------------------------------------------------

type Box = { x: number; y: number; w: number; h: number };
const W = 40 / 3;
const H = 7.5;
const LEFT = 0.93;
const WIDE = W - 2 * LEFT;
const BOTTOM = 6.8;

const TITLE: Box = { x: LEFT, y: 0.55, w: WIDE, h: 1 };
const RULE: Box = { x: LEFT, y: 1.66, w: 0.93, h: 0.06 };
const SUBTITLE: Box = { x: LEFT, y: 1.84, w: WIDE, h: 0.4 };
/** The content area, lower when a line of subtitle sits above it. */
const content = (subtitle: boolean): Box => {
  const y = subtitle ? 2.4 : 2.05;
  return { x: LEFT, y, w: WIDE, h: BOTTOM - y };
};
const half = (box: Box, right: boolean): Box => (right ? { ...box, x: LEFT + 5.55, w: WIDE - 5.55 } : { ...box, w: 5.15 });
const QUOTE: Box = { x: 1.4, y: 1.7, w: W - LEFT - 1.4, h: 2.6 };
const BIG: Box = { x: LEFT, y: 1.6, w: WIDE, h: 2.3 };

/**
 * The placeholders each layout offers. A slide fills the ones it has text for
 * and inherits the rest of the look (position, size, colour) from here.
 */
type Slot = { ph: string; name: string; box: Box; size: number; anchor?: 't' | 'ctr' | 'b'; color?: string; bold?: boolean; bullets?: boolean; prompt: string };
const slot = (ph: string, name: string, box: Box, size: number, more: Partial<Slot> = {}): Slot => ({ ph, name, box, size, prompt: 'Click to add text', ...more });

const SLOTS = {
  coverTitle: slot('type="ctrTitle"', 'Title', { x: LEFT, y: 1.7, w: WIDE, h: 2.2 }, 60, { anchor: 'b', bold: true, prompt: 'Click to add title' }),
  coverSubtitle: slot('type="subTitle" idx="1"', 'Subtitle', { x: LEFT, y: 4.1, w: WIDE, h: 1.5 }, 26, { color: 'tx2', prompt: 'Click to add subtitle' }),
  sectionTitle: slot('type="title"', 'Title', { x: LEFT, y: 1.7, w: WIDE, h: 2.2 }, 54, { anchor: 'b', bold: true, prompt: 'Click to add title' }),
  sectionText: slot('type="body" idx="1"', 'Text', { x: LEFT, y: 4.1, w: WIDE, h: 1.5 }, 26, { color: 'tx2' }),
  title: slot('type="title"', 'Title', TITLE, 38, { anchor: 'b', bold: true, prompt: 'Click to add title' }),
  subtitle: slot('type="body" sz="quarter" idx="13"', 'Subtitle', SUBTITLE, 18, { color: 'tx2', prompt: 'Click to add subtitle' }),
  main: slot('idx="1"', 'Content', content(false), 24, { bullets: true }),
  left: slot('sz="half" idx="1"', 'Content', half(content(false), false), 24, { bullets: true }),
  right: slot('sz="half" idx="2"', 'Content 2', half(content(false), true), 24, { bullets: true }),
  smallTitle: slot('type="title"', 'Title', { x: LEFT, y: 0.55, w: WIDE, h: 0.8 }, 28, { anchor: 'b', bold: true, prompt: 'Click to add title' }),
  quote: slot('type="body" idx="1"', 'Quote', QUOTE, 40, { anchor: 'ctr', bold: true, prompt: '“Click to add a quote”' }),
  by: slot('type="body" sz="quarter" idx="14"', 'Who said it', { ...QUOTE, y: 4.45, h: 0.45 }, 20, { color: 'tx2', prompt: '— Who said it' }),
  quoteSubtitle: slot('type="body" sz="quarter" idx="13"', 'Subtitle', { x: LEFT, y: 5, w: WIDE, h: 0.45 }, 20, { color: 'tx2', prompt: 'Click to add subtitle' }),
  quotePoints: slot('type="body" sz="quarter" idx="15"', 'Points', { x: LEFT, y: 5.5, w: WIDE, h: BOTTOM - 5.5 }, 18, { bullets: true, color: 'tx2' }),
  big: slot('type="body" idx="1"', 'Big number', BIG, 138, { anchor: 'ctr', bold: true, color: 'accent1', prompt: '100' }),
  bigSubtitle: slot('type="body" sz="quarter" idx="13"', 'Subtitle', { x: LEFT, y: 4.05, w: WIDE, h: 0.6 }, 24, { color: 'tx2', prompt: 'What the number means' }),
  bigPoints: slot('type="body" sz="quarter" idx="15"', 'Points', { x: LEFT, y: 4.85, w: WIDE, h: BOTTOM - 4.85 }, 20, { bullets: true, color: 'tx2' })
} satisfies Record<string, Slot>;

type Decoration = { name: string; box: Box; color: string };
type LayoutDef = { name: string; type: string; slots: Slot[]; shapes: Decoration[] };
const rule: Decoration = { name: 'Title rule', box: RULE, color: 'accent1' };
/** In the order the slides point at them: slideLayout1.xml is the first. */
const LAYOUTS = {
  title: { name: 'Title Slide', type: 'title', slots: [SLOTS.coverTitle, SLOTS.coverSubtitle], shapes: [{ name: 'Edge', box: { x: 0, y: 0, w: 0.16, h: H }, color: 'accent1' }] },
  content: { name: 'Title and Content', type: 'obj', slots: [SLOTS.title, SLOTS.main], shapes: [rule] },
  section: { name: 'Section Header', type: 'secHead', slots: [SLOTS.sectionTitle, SLOTS.sectionText], shapes: [] },
  two: { name: 'Two Content', type: 'twoObj', slots: [SLOTS.title, SLOTS.left, SLOTS.right], shapes: [rule] },
  contentSub: { name: 'Title, Subtitle and Content', type: '', slots: [SLOTS.title, SLOTS.subtitle, { ...SLOTS.main, box: content(true) }], shapes: [rule] },
  twoSub: { name: 'Title, Subtitle and Two Content', type: '', slots: [SLOTS.title, SLOTS.subtitle, { ...SLOTS.left, box: half(content(true), false) }, { ...SLOTS.right, box: half(content(true), true) }], shapes: [rule] },
  quote: { name: 'Quote', type: '', slots: [SLOTS.smallTitle, SLOTS.quote, SLOTS.by, SLOTS.quoteSubtitle, SLOTS.quotePoints], shapes: [{ name: 'Quote mark', box: { ...QUOTE, x: LEFT, w: 0.13 }, color: 'accent2' }] },
  big: { name: 'Big Number', type: '', slots: [SLOTS.smallTitle, SLOTS.big, SLOTS.bigSubtitle, SLOTS.bigPoints], shapes: [] }
} satisfies Record<string, LayoutDef>;
type LayoutName = keyof typeof LAYOUTS;
const LAYOUT_NAMES = Object.keys(LAYOUTS) as LayoutName[];

// --- text --------------------------------------------------------------------------------

/** Room a paragraph's nesting takes on the left, in inches. */
const INDENT = 0.36;

/**
 * About how many lines `text` wraps to. PowerPoint only shrinks text to fit
 * once someone edits it, so the file has to arrive with sizes that fit; this
 * errs a little long.
 */
function lineCount(text: string, size: number, width: number, wide = 0.53): number {
  const room = (width * 72) / size;
  let lines = 1;
  let used = 0;
  for (const word of text.split(/(?<=\s)/)) {
    let length = 0;
    for (const ch of word) length += (ch.codePointAt(0) ?? 0) > 0x2e7f ? 1 : wide;
    if (used && used + length > room) {
      lines += 1;
      used = 0;
    }
    used += length;
    while (used > room) {
      lines += 1;
      used -= room;
    }
  }
  return lines;
}

const textOf = (runs: readonly Run[]) => runs.map((r) => r.text).join('');
/** Height in inches of paragraphs set at `size` points, gaps included. */
const heightOf = (paras: readonly Para[], size: number, width: number, bold = false) =>
  paras.reduce((sum, p) => sum + (lineCount(textOf(p.runs), size, width - INDENT * ((p.level ?? 0) + (p.list ? 1 : 0)), bold ? 0.57 : 0.53) * 1.2 + 0.4) * size, -0.4 * size) / 72;
/** The largest size, from `from` down to 10, at which `fits` holds. */
function sizeFor(from: number, fits: (size: number) => boolean): number {
  for (let size = from; size > 10; size -= size > 40 ? 4 : size > 20 ? 2 : 1) if (fits(size)) return size;
  return 10;
}

const schemeFill = (name: string) => `<a:solidFill><a:schemeClr val="${name}"/></a:solidFill>`;

/** The links on one slide, each with the relationship it is reached through. */
class Links {
  readonly rels: Rel[] = [];
  constructor(private readonly nextId: () => string) {}
  id(url: string): string {
    const known = this.rels.find((r) => r.target === url);
    if (known) return known.id;
    const rel = { id: this.nextId(), type: 'hyperlink', target: url, external: true };
    this.rels.push(rel);
    return rel.id;
  }
}

/** Runs of text; `size` and `color` only where they differ from the placeholder's own. */
function runsXml(runs: readonly Run[], links: Links, size?: number, color?: string): string {
  return runs
    .map((r) => {
      const attrs = `lang="en-US"${size ? ` sz="${size * 100}"` : ''}${r.b ? ' b="1"' : ''}${r.i ? ' i="1"' : ''}${r.strike ? ' strike="sngStrike"' : ''}${r.shift ? ` baseline="${r.shift === 'sup' ? 30000 : -25000}"` : ''}`;
      const look = `${color ? schemeFill(color) : ''}${r.code ? `<a:latin typeface="${CODE_FONT}"/><a:cs typeface="${CODE_FONT}"/>` : ''}${r.href ? `<a:hlinkClick r:id="${links.id(r.href)}"/>` : ''}`;
      return `<a:r><a:rPr ${attrs}>${look}</a:rPr><a:t>${esc(r.text)}</a:t></a:r>`;
    })
    .join('');
}

/** Bullets come from the layout; numbers, plain lines and centred ones say so themselves. */
function parasXml(paras: readonly Para[], links: Links, size?: number, bullets = false, color?: string): string {
  if (!paras.length) return '<a:p><a:endParaRPr lang="en-US"/></a:p>';
  return paras
    .map((p) => {
      const level = Math.min(p.level ?? 0, 4);
      const at = level ? ` lvl="${level}"` : '';
      const pPr =
        p.list === 'bullet' && bullets
          ? at && `<a:pPr${at}/>`
          : p.list && p.list !== 'bullet'
            ? `<a:pPr${at}><a:buSzPct val="100000"/><a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"${p.list.start > 1 && p.list.start < 32767 ? ` startAt="${p.list.start}"` : ''}/></a:pPr>`
            : bullets
              ? `<a:pPr marL="${inches(INDENT * level)}"${at} indent="0"${p.center ? ' algn="ctr"' : ''}><a:buNone/></a:pPr>`
              : '';
      return `<a:p>${pPr}${runsXml(p.runs, links, size, color)}</a:p>`;
    })
    .join('');
}

// --- one slide ---------------------------------------------------------------------------

const xfrm = (b: Box, tag = 'a') => `<${tag}:xfrm><a:off x="${inches(b.x)}" y="${inches(b.y)}"/><a:ext cx="${inches(b.w)}" cy="${inches(b.h)}"/></${tag}:xfrm>`;
const TREE_HEAD = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const RECT = '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
const NO_INSETS = 'lIns="0" tIns="0" rIns="0" bIns="0"';

type Part = { path: string; data: string | Uint8Array; type?: string };
type Drawn = { xml: string; rels: Rel[]; parts: Part[]; undrawn: string };

/** What a drawing is called: "Diagram", "Chart", or "Interactive figure" for the rest. */
function visualName(visual: string): string {
  const lang = /^\s*`{3,}([\w-]+)/.exec(visual)?.[1] ?? '';
  const kind = visualKind(lang);
  const title = /"title"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(visual)?.[1]?.replace(/\\(.)/g, '$1').trim();
  return `${kind ? KIND_LABEL[kind] : 'Interactive figure'}${title ? `: ${title}` : ''}`;
}

/** Which slides hold a drawing PowerPoint has no form for, by position: the ones to draw as pictures. */
export function picturesNeeded(deck: PptxDeck): Array<{ index: number; visual: string }> {
  return deck.slides.flatMap((given, index) => {
    const slide = readSlide(given, index === 0);
    return slide?.visual && (slide.layout === 'split' || slide.layout === 'visual') && !readNativeChart(slide.visual) ? [{ index, visual: slide.visual }] : [];
  });
}

function drawSlide(slide: Slide, n: number, picture: Picture | undefined): Drawn & { layout: LayoutName } {
  let id = 1;
  let rel = 1;
  const nextRel = () => `rId${(rel += 1)}`;
  const links = new Links(nextRel);
  const rels: Rel[] = [];
  const parts: Part[] = [];
  const shapes: string[] = [];
  let undrawn = '';

  /** Text in a layout's placeholder: smaller than the layout's size only when it has to be to fit. */
  const fill = (s: Slot, paras: readonly Para[], size = sizeFor(s.size, (at) => heightOf(paras, at, s.box.w, s.bold) <= s.box.h), box?: Box) => {
    if (!paras.length) return;
    id += 1;
    shapes.push(
      `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${s.name} ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${s.ph}/></p:nvPr></p:nvSpPr><p:spPr>${box ? xfrm(box) : ''}</p:spPr>` +
        `<p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>${parasXml(paras, links, size === s.size ? undefined : size, s.bullets)}</p:txBody></p:sp>`
    );
  };
  const line = (s: Slot, text: string) => fill(s, text ? [{ runs: lineRuns(text) }] : []);
  const points = (items: readonly string[]): Para[] => items.map((p) => ({ runs: lineRuns(p), list: 'bullet' }));

  const textBox = (box: Box, inner: string, look = '', insets = NO_INSETS) => {
    id += 1;
    shapes.push(
      `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Text ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(box)}${RECT}${look || '<a:noFill/>'}</p:spPr>` +
        `<p:txBody><a:bodyPr wrap="square" ${insets}><a:normAutofit/></a:bodyPr><a:lstStyle/>${inner}</p:txBody></p:sp>`
    );
  };

  const CODE_PAD = 0.18;
  const CELL_PAD = 0.16;
  const columnsOf = (rows: Run[][][], width: number) => {
    // Columns as wide as their longest cell asks for, within reason, filling the box.
    const count = Math.max(1, ...rows.map((r) => r.length));
    const want = Array.from({ length: count }, (_, c) => Math.min(40, Math.max(6, ...rows.map((r) => textOf(r[c] ?? []).length))));
    const total = want.reduce((a, b) => a + b, 0);
    return want.map((w) => (w / total) * width);
  };
  const rowHeights = (rows: Run[][][], size: number, width: number) => {
    const columns = columnsOf(rows, width);
    return rows.map((row, r) => (Math.max(...columns.map((w, c) => lineCount(textOf(row[c] ?? []), size, w - CELL_PAD * 2, r === 0 ? 0.57 : 0.53))) * 1.2 * size) / 72 + 0.16);
  };
  const codeSize = (size: number) => Math.max(10, Math.min(18, size - 4));
  const blockHeight = (block: Block, size: number, width: number): number =>
    block.kind === 'text'
      ? heightOf(block.paras, size, width)
      : block.kind === 'code'
        ? (block.lines.reduce((sum, l) => sum + lineCount(l, codeSize(size), width - CODE_PAD * 2, 0.601), 0) * 1.2 * codeSize(size)) / 72 + CODE_PAD * 2
        : rowHeights(block.rows, size, width).reduce((a, b) => a + b, 0);

  const table = (rows: Run[][][], box: Box, size: number) => {
    id += 1;
    const columns = columnsOf(rows, box.w);
    const heights = rowHeights(rows, size, box.w);
    const none = (side: string) => `<a:ln${side} w="0"><a:noFill/></a:ln${side}>`;
    const cell = (runs: Run[], head: boolean) =>
      `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${runsXml(head ? runs.map((r) => ({ ...r, b: true })) : runs, links, size, head ? 'bg1' : 'tx1') || `<a:endParaRPr lang="en-US" sz="${size * 100}"/>`}</a:p></a:txBody>` +
      `<a:tcPr marL="${inches(CELL_PAD)}" marR="${inches(CELL_PAD)}" marT="${inches(0.08)}" marB="${inches(0.08)}" anchor="ctr">${none('L')}${none('R')}${none('T')}<a:lnB w="12700">${schemeFill('bg2')}</a:lnB>${head ? schemeFill('accent1') : '<a:noFill/>'}</a:tcPr></a:tc>`;
    shapes.push(
      `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm({ ...box, h: heights.reduce((a, b) => a + b, 0) }, 'p')}` +
        `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${columns.map((w) => `<a:gridCol w="${inches(w)}"/>`).join('')}</a:tblGrid>` +
        rows.map((row, r) => `<a:tr h="${inches(heights[r]!)}">${columns.map((_, c) => cell(row[c] ?? [], r === 0)).join('')}</a:tr>`).join('') +
        `</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`
    );
  };

  /** Points and body text down the content area: text in its placeholder, code in a panel, tables as tables, all at one size that fits. */
  const flow = (s: Slot, box: Box) => {
    const blocks: Block[] = [...(slide.points.length ? [{ kind: 'text' as const, paras: points(slide.points) }] : [])];
    for (const block of slide.body ? blocksOf(slide.body) : []) {
      const last = blocks[blocks.length - 1];
      if (block.kind === 'text' && last?.kind === 'text') last.paras.push(...block.paras);
      else blocks.push(block);
    }
    const GAP = 0.22;
    const total = (size: number) => blocks.reduce((sum, b) => sum + blockHeight(b, size, box.w), GAP * (blocks.length - 1));
    const size = sizeFor(s.size, (at) => total(at) <= box.h);
    let y = box.y;
    let filled = false;
    for (const block of blocks) {
      const height = blockHeight(block, size, box.w);
      const at = { ...box, y, h: height };
      if (block.kind === 'table') table(block.rows, at, size);
      else if (block.kind === 'code')
        textBox(at, block.lines.map((l) => `<a:p>${runsXml([{ text: l || ' ', code: true }], links, codeSize(size), 'tx1')}</a:p>`).join(''), schemeFill('bg2'), `lIns="${inches(CODE_PAD)}" tIns="${inches(CODE_PAD)}" rIns="${inches(CODE_PAD)}" bIns="${inches(CODE_PAD)}"`);
      else if (!filled) {
        // The only text takes the whole area, so there is room to type more.
        fill(s, block.paras, size, blocks.length === 1 ? undefined : at);
        filled = true;
      } else textBox(at, parasXml(block.paras.map((p) => (p.list === 'bullet' ? { ...p, runs: [{ text: '• ' }, ...p.runs] } : p)), links, size, false, 'tx1'));
      y += height + GAP;
    }
  };

  const draw = (s: Slot, box: Box) => {
    const chart = readNativeChart(slide.visual);
    if (chart) {
      id += 1;
      const chartRel = nextRel();
      rels.push({ id: chartRel, type: 'chart', target: `../charts/chart${n}.xml` });
      parts.push(
        { path: `ppt/charts/chart${n}.xml`, data: chartXml(chart), type: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml' },
        { path: `ppt/charts/_rels/chart${n}.xml.rels`, data: relsXml([{ id: 'rId1', type: 'package', target: `../embeddings/Microsoft_Excel_Sheet${n}.xlsx` }]) },
        { path: `ppt/embeddings/Microsoft_Excel_Sheet${n}.xlsx`, data: chartWorkbook(chart) }
      );
      shapes.push(
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Chart ${id}" descr="${esc(chartAlt(chart))}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr><p:ph ${s.ph}/></p:nvPr></p:nvGraphicFramePr>${xfrm(box, 'p')}` +
          `<a:graphic><a:graphicData uri="${NS_C}"><c:chart xmlns:c="${NS_C}" r:id="${chartRel}"/></a:graphicData></a:graphic></p:graphicFrame>`
      );
      return;
    }
    const name = visualName(slide.visual);
    if (!picture) {
      undrawn = `${name}\n${slide.visual.replace(/^\s*`+[^\n]*\n|\n?`+\s*$/g, '')}`;
      id += 1;
      shapes.push(
        `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Drawing ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(box)}${RECT}<a:noFill/><a:ln w="19050">${schemeFill('tx2')}<a:prstDash val="dash"/></a:ln></p:spPr>` +
          `<p:txBody><a:bodyPr wrap="square" anchor="ctr"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:pPr algn="ctr"/>${runsXml([{ text: name }], links, 20, 'tx1')}</a:p></p:txBody></p:sp>`
      );
      return;
    }
    id += 1;
    const scale = Math.min(box.w / picture.width, box.h / picture.height);
    const w = picture.width * scale;
    const h = picture.height * scale;
    const pictureRel = nextRel();
    rels.push({ id: pictureRel, type: 'image', target: `../media/image${n}.png` });
    parts.push({ path: `ppt/media/image${n}.png`, data: picture.png });
    shapes.push(
      `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}" descr="${esc(name)}"/><p:cNvPicPr><a:picLocks noGrp="1" noChangeAspect="1"/></p:cNvPicPr><p:nvPr><p:ph ${s.ph}/></p:nvPr></p:nvPicPr>` +
        `<p:blipFill><a:blip r:embed="${pictureRel}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm({ x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h })}${RECT}</p:spPr></p:pic>`
    );
  };

  let layout: LayoutName;
  switch (slide.layout) {
    case 'title':
      layout = 'title';
      line(SLOTS.coverTitle, slide.title);
      line(SLOTS.coverSubtitle, slide.subtitle);
      break;
    case 'section':
      layout = 'section';
      line(SLOTS.sectionTitle, slide.title);
      line(SLOTS.sectionText, slide.subtitle);
      break;
    case 'quote':
      layout = 'quote';
      line(SLOTS.smallTitle, slide.title);
      line(SLOTS.quote, `“${slide.quote.replace(/^["“]|["”]$/g, '')}”`);
      fill(SLOTS.by, slide.by ? [{ runs: [{ text: `— ${slide.by}` }] }] : []);
      line(SLOTS.quoteSubtitle, slide.subtitle);
      fill(SLOTS.quotePoints, points(slide.points));
      break;
    case 'big':
      layout = 'big';
      line(SLOTS.smallTitle, slide.title);
      // One line, whatever its length: a number broken in two is unreadable.
      fill(SLOTS.big, [{ runs: [{ text: slide.big }] }], sizeFor(SLOTS.big.size, (at) => lineCount(slide.big.replace(/\s/g, ' '), at, BIG.w, 0.62) === 1));
      line(SLOTS.bigSubtitle, slide.subtitle);
      fill(SLOTS.bigPoints, points(slide.points));
      break;
    default: {
      const hasText = slide.layout !== 'visual' && (slide.points.length > 0 || slide.body !== '');
      const hasVisual = slide.layout !== 'points' && slide.visual !== '';
      const two = hasText && hasVisual;
      const area = content(slide.subtitle !== '');
      layout = two ? (slide.subtitle ? 'twoSub' : 'two') : slide.subtitle ? 'contentSub' : 'content';
      line(SLOTS.title, slide.title);
      line(SLOTS.subtitle, slide.subtitle);
      if (hasText) flow(two ? SLOTS.left : SLOTS.main, two ? half(area, false) : area);
      if (hasVisual) draw(two ? SLOTS.right : SLOTS.main, two ? half(area, true) : area);
    }
  }
  id += 1;
  shapes.push(slideNumber(id, n));

  const xml = `${XML_HEAD}<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree>${TREE_HEAD}${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  return { xml, rels: [...rels, ...links.rels], parts, undrawn, layout };
}

/** The slide's number, in the master's corner; PowerPoint keeps it right as slides move. */
const slideNumber = (id: number, n: number | null) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Slide Number ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldNum" sz="quarter" idx="12"/></p:nvPr></p:nvSpPr><p:spPr/>` +
  `<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US"/><a:t>${n ?? '‹#›'}</a:t></a:fld><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>`;

// --- theme, master and layouts -----------------------------------------------------------

function themeXml(name: string, pal: Palette): string {
  const color = (tag: string, hex: string) => `<a:${tag}><a:srgbClr val="${hex}"/></a:${tag}>`;
  const ph = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const line = (w: number) => `<a:ln w="${w}" cap="flat" cmpd="sng" algn="ctr">${ph}<a:prstDash val="solid"/></a:ln>`;
  const font = `<a:latin typeface="${FONT}"/><a:ea typeface=""/><a:cs typeface=""/>`;
  return (
    `${XML_HEAD}<a:theme xmlns:a="${NS_A}" name="${name}"><a:themeElements><a:clrScheme name="${name}">` +
    color('dk1', pal.fg) + color('lt1', pal.bg) + color('dk2', pal.muted) + color('lt2', pal.line) +
    pal.accents.map((hex, i) => color(`accent${i + 1}`, hex)).join('') + color('hlink', pal.accents[0]!) + color('folHlink', pal.muted) +
    `</a:clrScheme><a:fontScheme name="${name}"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="${name}"><a:fillStyleLst>${ph.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${line(6350)}${line(12700)}${line(19050)}</a:lnStyleLst>` +
    `<a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${ph.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`
  );
}

const CLR_MAP = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
const BACKGROUND = `<p:bg><p:bgPr>${schemeFill('bg1')}<a:effectLst/></p:bgPr></p:bg>`;
const levels = (each: (level: number) => string) => Array.from({ length: 9 }, (_, i) => each(i + 1)).join('');
const runLook = (size: number, color: string, font: string, bold = false) => `<a:defRPr sz="${size * 100}" b="${bold ? 1 : 0}" kern="1200">${schemeFill(color)}<a:latin typeface="${font}"/><a:ea typeface="+mn-ea"/><a:cs typeface="+mn-cs"/></a:defRPr>`;
const GAP_BEFORE = '<a:lnSpc><a:spcPct val="100000"/></a:lnSpc><a:spcBef><a:spcPct val="40000"/></a:spcBef>';
const SQUARE = '<a:buClr><a:schemeClr val="accent1"/></a:buClr><a:buSzPct val="70000"/><a:buFont typeface="Arial"/><a:buChar char="■"/>';

const placeholderXml = (id: number, s: Slot, inMaster = false) => {
  const look = inMaster
    ? ''
    : s.bullets
      ? levels((l) => `<a:lvl${l}pPr><a:defRPr sz="${Math.max(12, s.size - (l - 1) * 2) * 100}">${schemeFill(s.color ?? 'tx1')}</a:defRPr></a:lvl${l}pPr>`)
      : `<a:lvl1pPr marL="0" indent="0"><a:buNone/><a:defRPr sz="${s.size * 100}" b="${s.bold ? 1 : 0}">${schemeFill(s.color ?? 'tx1')}</a:defRPr></a:lvl1pPr>`;
  return (
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${s.name} Placeholder ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${s.ph}/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(s.box)}${inMaster ? RECT : ''}</p:spPr>` +
    `<p:txBody><a:bodyPr ${NO_INSETS} anchor="${s.anchor ?? 't'}"><a:normAutofit/></a:bodyPr><a:lstStyle>${look}</a:lstStyle><a:p><a:r><a:rPr lang="en-US"/><a:t>${s.prompt}</a:t></a:r></a:p></p:txBody></p:sp>`
  );
};

function layoutXml({ name, type, slots, shapes }: LayoutDef): string {
  let id = 1;
  const decorations = shapes.map(
    (d) => `<p:sp><p:nvSpPr><p:cNvPr id="${(id += 1)}" name="${d.name}"/><p:cNvSpPr/><p:nvPr userDrawn="1"/></p:nvSpPr><p:spPr>${xfrm(d.box)}${RECT}${schemeFill(d.color)}<a:ln><a:noFill/></a:ln></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>`
  );
  return (
    `${XML_HEAD}<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"${type ? ` type="${type}"` : ' userDrawn="1"'} preserve="1"><p:cSld name="${name}"><p:spTree>${TREE_HEAD}` +
    `${decorations.join('')}${slots.map((s) => placeholderXml((id += 1), s)).join('')}${slideNumber((id += 1), null)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`
  );
}

function masterXml(): string {
  const number: Box = { x: W - LEFT - 1, y: 6.95, w: 1, h: 0.3 };
  const body = levels((l) => `<a:lvl${l}pPr marL="${inches(INDENT * l)}" indent="${-inches(INDENT)}" algn="l" defTabSz="914400" rtl="0" eaLnBrk="1" latinLnBrk="0" hangingPunct="1">${GAP_BEFORE}${SQUARE}${runLook(Math.max(14, 26 - l * 2), 'tx1', '+mn-lt')}</a:lvl${l}pPr>`);
  const other = levels((l) => `<a:lvl${l}pPr marL="${(l - 1) * 457_200}" algn="l" defTabSz="914400">${runLook(18, 'tx1', '+mn-lt')}</a:lvl${l}pPr>`);
  return (
    `${XML_HEAD}<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld>${BACKGROUND}<p:spTree>${TREE_HEAD}` +
    placeholderXml(2, SLOTS.title, true) + placeholderXml(3, { ...SLOTS.main, ph: 'type="body" idx="1"' }, true) +
    `<p:sp><p:nvSpPr><p:cNvPr id="4" name="Slide Number Placeholder 4"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldNum" sz="quarter" idx="4"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm(number)}${RECT}</p:spPr>` +
    `<p:txBody><a:bodyPr ${NO_INSETS} anchor="ctr"/><a:lstStyle><a:lvl1pPr algn="r"><a:defRPr sz="1200">${schemeFill('tx2')}</a:defRPr></a:lvl1pPr></a:lstStyle><a:p><a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="slidenum"><a:rPr lang="en-US"/><a:t>‹#›</a:t></a:fld><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>` +
    `</p:spTree></p:cSld>${CLR_MAP}<p:sldLayoutIdLst>${LAYOUT_NAMES.map((_, i) => `<p:sldLayoutId id="${2147483649 + i}" r:id="rId${i + 1}"/>`).join('')}</p:sldLayoutIdLst>` +
    `<p:txStyles><p:titleStyle><a:lvl1pPr algn="l" defTabSz="914400"><a:lnSpc><a:spcPct val="95000"/></a:lnSpc><a:spcBef><a:spcPct val="0"/></a:spcBef><a:buNone/>${runLook(SLOTS.title.size, 'tx1', '+mj-lt', true)}</a:lvl1pPr></p:titleStyle>` +
    `<p:bodyStyle>${body}</p:bodyStyle><p:otherStyle>${other}</p:otherStyle></p:txStyles></p:sldMaster>`
  );
}

// --- speaker notes -----------------------------------------------------------------------

const NOTES_SLIDE: Box = { x: 0.75, y: 1.25, w: 6, h: 3.375 };
const NOTES_TEXT: Box = { x: 0.75, y: 4.8, w: 6, h: 4 };
const notesShapes = (inner: string, master: boolean) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide Image Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"${master ? ' idx="2"' : ''}/></p:nvPr></p:nvSpPr><p:spPr>${master ? `${xfrm(NOTES_SLIDE)}${RECT}<a:noFill/><a:ln w="12700">${schemeFill('tx1')}</a:ln>` : ''}</p:spPr></p:sp>` +
  `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes Placeholder 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body"${master ? ' sz="quarter" idx="3"' : ' idx="1"'}/></p:nvPr></p:nvSpPr><p:spPr>${master ? `${xfrm(NOTES_TEXT)}${RECT}` : ''}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/>${inner}</p:txBody></p:sp>`;

const notesMasterXml = () =>
  `${XML_HEAD}<p:notesMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld>${BACKGROUND}<p:spTree>${TREE_HEAD}${notesShapes('<a:p><a:r><a:rPr lang="en-US"/><a:t>Click to edit notes</a:t></a:r></a:p>', true)}</p:spTree></p:cSld>${CLR_MAP}` +
  `<p:notesStyle>${levels((l) => `<a:lvl${l}pPr marL="${(l - 1) * 228_600}" algn="l" defTabSz="914400">${runLook(12, 'tx1', '+mn-lt')}</a:lvl${l}pPr>`)}</p:notesStyle></p:notesMaster>`;

/** Speaker notes are lines to say, so lists keep their marks as text and code stays as written. */
function notesXml(notes: string, undrawn: string): { xml: string; rels: Rel[] } {
  let rel = 2;
  const links = new Links(() => `rId${(rel += 1)}`);
  const paras: Para[] = blocksOf(notes).flatMap((block): Para[] => {
    if (block.kind === 'code') return block.lines.map((text) => ({ runs: [{ text: text || ' ', code: true }] }));
    if (block.kind === 'table') return block.rows.map((row) => ({ runs: row.flatMap((cell, i) => (i ? [{ text: ' | ' }, ...cell] : cell)) }));
    const counts: number[] = [];
    return block.paras.map((p) => {
      const level = p.level ?? 0;
      counts.length = level + 1;
      if (!p.list || p.list === 'bullet') counts[level] = 0;
      else counts[level] = counts[level] ? counts[level]! + 1 : p.list.start;
      const mark = !p.list ? '' : p.list === 'bullet' ? '• ' : `${counts[level]}. `;
      return { level, runs: mark ? [{ text: mark }, ...p.runs] : p.runs };
    });
  });
  for (const text of undrawn ? undrawn.split('\n') : []) paras.push({ runs: [{ text: text || ' ' }] });
  const inner = paras.map((p) => `<a:p>${p.level ? `<a:pPr lvl="${Math.min(p.level, 4)}"/>` : ''}${runsXml(p.runs, links)}</a:p>`).join('');
  return {
    xml: `${XML_HEAD}<p:notes xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld><p:spTree>${TREE_HEAD}${notesShapes(inner, false)}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`,
    rels: links.rels
  };
}

// --- the file ----------------------------------------------------------------------------

const PML = 'application/vnd.openxmlformats-officedocument.presentationml';
const PPTX_MIME = `${PML}.presentation`;

/** The `.pptx` bytes for a deck. `pictures` are the drawings picturesNeeded asked for, by slide position. */
export function buildPptx(deck: PptxDeck, pictures: ReadonlyMap<number, Picture> = new Map()): PptxResult {
  // Through the reader's own check, so the file holds exactly what the slides show.
  const slides = deck.slides.flatMap((given, i) => {
    const slide = readSlide(given, i === 0);
    return slide ? [{ slide, picture: pictures.get(i) }] : [];
  });
  const parts: Part[] = [];
  let undrawn = 0;

  slides.forEach(({ slide, picture }, i) => {
    const n = i + 1;
    const drawn = drawSlide(slide, n, picture);
    if (drawn.undrawn) undrawn += 1;
    const rels: Rel[] = [{ id: 'rId1', type: 'slideLayout', target: `../slideLayouts/slideLayout${LAYOUT_NAMES.indexOf(drawn.layout) + 1}.xml` }, ...drawn.rels];
    if (slide.notes.trim() || drawn.undrawn) {
      const notes = notesXml(slide.notes, drawn.undrawn);
      rels.push({ id: `rId${rels.length + 1}`, type: 'notesSlide', target: `../notesSlides/notesSlide${n}.xml` });
      parts.push(
        { path: `ppt/notesSlides/notesSlide${n}.xml`, data: notes.xml, type: `${PML}.notesSlide+xml` },
        {
          path: `ppt/notesSlides/_rels/notesSlide${n}.xml.rels`,
          data: relsXml([{ id: 'rId1', type: 'notesMaster', target: '../notesMasters/notesMaster1.xml' }, { id: 'rId2', type: 'slide', target: `../slides/slide${n}.xml` }, ...notes.rels])
        }
      );
    }
    parts.push({ path: `ppt/slides/slide${n}.xml`, data: drawn.xml, type: `${PML}.slide+xml` }, { path: `ppt/slides/_rels/slide${n}.xml.rels`, data: relsXml(rels) }, ...drawn.parts);
  });

  LAYOUT_NAMES.forEach((name, i) =>
    parts.push(
      { path: `ppt/slideLayouts/slideLayout${i + 1}.xml`, data: layoutXml(LAYOUTS[name]), type: `${PML}.slideLayout+xml` },
      { path: `ppt/slideLayouts/_rels/slideLayout${i + 1}.xml.rels`, data: relsXml([{ id: 'rId1', type: 'slideMaster', target: '../slideMasters/slideMaster1.xml' }]) }
    )
  );
  const themeType = 'application/vnd.openxmlformats-officedocument.theme+xml';
  const docProps = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties';
  const firstSlide = 5;
  parts.push(
    { path: 'ppt/slideMasters/slideMaster1.xml', data: masterXml(), type: `${PML}.slideMaster+xml` },
    {
      path: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      data: relsXml([...LAYOUT_NAMES.map((_, i) => ({ id: `rId${i + 1}`, type: 'slideLayout', target: `../slideLayouts/slideLayout${i + 1}.xml` })), { id: `rId${LAYOUT_NAMES.length + 1}`, type: 'theme', target: '../theme/theme1.xml' }])
    },
    { path: 'ppt/notesMasters/notesMaster1.xml', data: notesMasterXml(), type: `${PML}.notesMaster+xml` },
    { path: 'ppt/notesMasters/_rels/notesMaster1.xml.rels', data: relsXml([{ id: 'rId1', type: 'theme', target: '../theme/theme2.xml' }]) },
    { path: 'ppt/theme/theme1.xml', data: themeXml('BlankLearn', THEMES[deck.theme] ?? THEMES.auto), type: themeType },
    { path: 'ppt/theme/theme2.xml', data: themeXml('BlankLearn Notes', NOTES_PALETTE), type: themeType },
    { path: 'ppt/presProps.xml', data: `${XML_HEAD}<p:presentationPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"/>`, type: `${PML}.presProps+xml` },
    { path: 'ppt/tableStyles.xml', data: `${XML_HEAD}<a:tblStyleLst xmlns:a="${NS_A}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`, type: `${PML}.tableStyles+xml` },
    {
      path: 'ppt/presentation.xml',
      data:
        `${XML_HEAD}<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>` +
        `<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${firstSlide + i}"/>`).join('')}</p:sldIdLst><p:sldSz cx="${inches(W)}" cy="${inches(H)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
      type: `${PML}.presentation.main+xml`
    },
    {
      path: 'ppt/_rels/presentation.xml.rels',
      data: relsXml([
        { id: 'rId1', type: 'slideMaster', target: 'slideMasters/slideMaster1.xml' },
        { id: 'rId2', type: 'notesMaster', target: 'notesMasters/notesMaster1.xml' },
        { id: 'rId3', type: 'presProps', target: 'presProps.xml' },
        { id: 'rId4', type: 'tableStyles', target: 'tableStyles.xml' },
        ...slides.map((_, i) => ({ id: `rId${firstSlide + i}`, type: 'slide', target: `slides/slide${i + 1}.xml` }))
      ])
    },
    {
      path: 'docProps/core.xml',
      data: `${XML_HEAD}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(deck.title)}</dc:title><dc:creator>BlankLearn</dc:creator></cp:coreProperties>`,
      type: 'application/vnd.openxmlformats-package.core-properties+xml'
    },
    { path: 'docProps/app.xml', data: `${XML_HEAD}<Properties xmlns="${docProps}"><Application>BlankLearn</Application><Slides>${slides.length}</Slides></Properties>`, type: 'application/vnd.openxmlformats-officedocument.extended-properties+xml' }
  );

  const types = contentTypesXml(
    { rels: RELS_TYPE, xml: 'application/xml', png: 'image/png', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    parts.flatMap((p) => (p.type ? [[p.path, p.type] as const] : []))
  );
  const root = relsXml([
    { id: 'rId1', type: 'officeDocument', target: 'ppt/presentation.xml' },
    { id: 'rId2', type: 'core-properties', target: 'docProps/core.xml' },
    { id: 'rId3', type: 'extended-properties', target: 'docProps/app.xml' }
  ]);
  const files = [{ path: '[Content_Types].xml', data: types }, { path: '_rels/.rels', data: root }, ...parts];
  return { bytes: zipSync(Object.fromEntries(files.map(({ path, data }) => [path, typeof data === 'string' ? strToU8(data) : data])), ZIP_OPTIONS), undrawn };
}

/** Draw what needs drawing, build the deck's `.pptx` and download it. */
export async function downloadDeckPptx(deck: PptxDeck): Promise<{ ok: boolean; undrawn: number; fileName: string }> {
  const needed = picturesNeeded(deck);
  const pictures = needed.length ? await (await import('./pptx/pictures')).drawPictures(needed) : undefined;
  const { bytes, undrawn } = buildPptx(deck, pictures);
  const fileName = `${fileStem(deck.title)}.pptx`;
  return { ok: downloadBytesFile(fileName, bytes, PPTX_MIME), undrawn, fileName };
}

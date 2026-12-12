/**
 * Export a saved presentation as a real PowerPoint `.pptx`, built entirely
 * in the browser: an OOXML zip written with fflate, loaded only when the
 * learner asks for the download. No server, no new dependency.
 *
 * Slides are 16:9 and every layout becomes real, editable text boxes with
 * real bullet lists (never pictures of text), in the deck theme's colours
 * from styles/design.css ("auto" uses the app's light look). Speaker notes
 * become real PowerPoint notes. Inline Markdown becomes formatted runs and
 * math becomes readable text.
 *
 * A chart or diagram cannot be drawn natively in PowerPoint, and the app
 * has no reliable way to rasterise a rendered visual into an image (it can
 * serialise the SVG already on screen, but slides that are not showing have
 * no drawing to capture), so each visual becomes a labelled box holding its
 * title and text, and the caller is told how many there were. Nothing is
 * dropped silently.
 *
 * Given the same deck, the bytes are identical: fixed zip dates, fixed ids,
 * no randomness. Text is stripped of characters XML 1.0 forbids and escaped,
 * so hostile note text cannot corrupt the file.
 */

import { zipSync } from 'fflate';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { fileStem } from './cardIO';
import { downloadBytesFile } from './exportAnki';
import type { Slide, Theme } from './visuals/artifacts/design';

export type PptxDeck = { title: string; theme: Theme; slides: readonly Slide[] };
export type PptxResult = { bytes: Uint8Array; visuals: number };

type Palette = { bg: string; fg: string; muted: string; accent: string; accent2: string; line: string };

/** The design.css theme colours, without '#'. "auto" is the app's light look. */
const THEMES: Record<Theme, Palette> = {
  auto: { bg: 'EFF3F0', fg: '0A0E0C', muted: '5F6C64', accent: '1D4ED8', accent2: 'C6F135', line: 'C5D1CA' },
  paper: { bg: 'FBFAF7', fg: '1B1B1F', muted: '55555E', accent: '2F5FD0', accent2: 'B5421F', line: 'D9D6CF' },
  night: { bg: '0D1020', fg: 'EEF0FF', muted: 'A6ABC8', accent: '8EA8FF', accent2: 'FFCF5C', line: '2A3050' },
  ocean: { bg: '062A3A', fg: 'E8F7FB', muted: '9FC9D6', accent: '4FD1E8', accent2: 'FFD36E', line: '154A5F' },
  sunset: { bg: '2B1020', fg: 'FFF1EA', muted: 'E2B7B0', accent: 'FF8A5C', accent2: 'FFD166', line: '5A2A3C' },
  forest: { bg: '0F2318', fg: 'ECF7EE', muted: 'A7C9B0', accent: '7DDC8F', accent2: 'E8D27A', line: '24452F' },
  mono: { bg: 'FFFFFF', fg: '111111', muted: '555555', accent: '111111', accent2: '777777', line: 'D0D0D0' }
};

const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

/** 16:9 slide size and layout measures, in EMU (914400 per inch). */
const W = 12_192_000;
const H = 6_858_000;
const MX = 685_800;
const CW = W - 2 * MX;
const BOTTOM = 502_920;

/** Remove characters XML 1.0 forbids (controls other than tab/newline, non-characters, lone surrogates). */
function xmlSafe(s: string): string {
  const text = s.replace(/\r\n?/g, '\n');
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    const bad = !(cp === 0x9 || cp === 0xa || (cp >= 0x20 && cp !== 0xfffe && cp !== 0xffff && !(cp >= 0xd800 && cp <= 0xdfff)));
    out += bad ? '\uFFFD' : ch;
  }
  return out;
}

const esc = (s: string): string =>
  xmlSafe(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s: string): string => esc(s).replace(/"/g, '&quot;');
const clip = (s: string, max: number): string => ([...s].length <= max ? s : [...s].slice(0, max).join(''));

/** LaTeX a learner can read in PowerPoint: fractions, symbols and scripts in plain form. */
export function readableMath(tex: string): string {
  const symbols: Array<[string, string]> = [
    ['\\cdot', '·'], ['\\times', '×'], ['\\div', '÷'], ['\\pm', '±'],
    ['\\leq', '≤'], ['\\le', '≤'], ['\\geq', '≥'], ['\\ge', '≥'], ['\\neq', '≠'],
    ['\\approx', '≈'], ['\\infty', '∞'], ['\\rightarrow', '→'], ['\\Rightarrow', '⇒'],
    ['\\leftarrow', '←'], ['\\to', '→'], ['\\sqrt', '√'], ['\\sum', '∑'], ['\\int', '∫'],
    ['\\partial', '∂'], ['\\nabla', '∇'], ['\\pi', 'π'], ['\\alpha', 'α'], ['\\beta', 'β'],
    ['\\gamma', 'γ'], ['\\delta', 'δ'], ['\\theta', 'θ'], ['\\lambda', 'λ'], ['\\mu', 'μ'],
    ['\\sigma', 'σ'], ['\\phi', 'φ'], ['\\omega', 'ω']
  ];
  let s = tex;
  for (let round = 0; round < 8; round += 1) {
    const next = s
      .replace(/\\d?frac\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, '($1)/($2)')
      .replace(/\\sqrt\s*\{([^{}]*)\}/g, '√($1)')
      .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname)\s*\{([^{}]*)\}/g, '$1');
    if (next === s) break;
    s = next;
  }
  // Any braces a leftover command grouped by come off; the words stay readable.
  for (let round = 0; round < 4; round += 1) {
    const next = s.replace(/\{([^{}]*)\}/g, '$1');
    if (next === s) break;
    s = next;
  }
  s = s
    .replace(/\\left|\\right|\\displaystyle|\\limits/g, '')
    .replace(/_\{([^{}]*)\}/g, '_$1')
    .replace(/\^\{([^{}]*)\}/g, '^$1');
  for (const [from, to] of symbols) s = s.split(from).join(to);
  return s
    .replace(/\\([a-zA-Z]+)/g, '$1')
    .replace(/\\(.)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ── Inline Markdown becomes formatted runs ─────────────────────────── */

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  alt?: string;
  ordered?: boolean;
  children?: MdNode[];
};

const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

type Run = { text: string; b?: boolean; i?: boolean; strike?: boolean; code?: boolean; href?: string };

function inlineRuns(nodes: readonly MdNode[], style: Omit<Run, 'text'>, out: Run[]): void {
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        if (node.value) out.push({ ...style, text: node.value.replace(/\s*\n\s*/g, ' ') });
        break;
      case 'inlineCode':
        out.push({ text: node.value ?? '', code: true });
        break;
      case 'emphasis':
        inlineRuns(node.children ?? [], { ...style, i: true }, out);
        break;
      case 'strong':
        inlineRuns(node.children ?? [], { ...style, b: true }, out);
        break;
      case 'delete':
        inlineRuns(node.children ?? [], { ...style, strike: true }, out);
        break;
      case 'link': {
        const url = node.url ?? '';
        const href = /^https?:/i.test(url) ? url : undefined;
        inlineRuns(node.children ?? [], { ...style, href }, out);
        break;
      }
      case 'linkReference':
        inlineRuns(node.children ?? [], style, out);
        break;
      case 'image':
      case 'imageReference':
        if (node.alt) out.push({ ...style, i: style.i ?? true, text: node.alt });
        break;
      case 'math':
      case 'inlineMath': {
        const text = readableMath(node.value ?? '');
        if (text) out.push({ ...style, text: `$${text}$` });
        break;
      }
      case 'break':
        out.push({ ...style, text: ' ' });
        break;
      default:
        if (node.children) inlineRuns(node.children, style, out);
        break;
    }
  }
}

/** Runs for a piece of inline Markdown (a title, a point, a quote). */
function runsOf(text: string): Run[] {
  if (!text.trim()) return [];
  const root = processor.parse(text) as unknown as MdNode;
  const out: Run[] = [];
  for (const block of root.children ?? []) {
    if (out.length) out.push({ text: ' ' });
    inlineRuns(block.children ?? [], {}, out);
  }
  return out.filter((r) => r.text !== '');
}

type Para = { runs: Run[]; bullet?: boolean; ordered?: boolean; level?: number; mono?: boolean };

function blockParas(node: MdNode, out: Para[]): void {
  switch (node.type) {
    case 'paragraph': {
      const runs: Run[] = [];
      inlineRuns(node.children ?? [], {}, runs);
      if (runs.length) out.push({ runs });
      break;
    }
    case 'heading': {
      const runs: Run[] = [];
      inlineRuns(node.children ?? [], { b: true }, runs);
      if (runs.length) out.push({ runs });
      break;
    }
    case 'list':
      for (const item of node.children ?? []) {
        const runs: Run[] = [];
        for (const child of item.children ?? []) {
          if (child.type === 'list') continue;
          if (child.type === 'paragraph') inlineRuns(child.children ?? [], {}, runs);
          else {
            const inner: Para[] = [];
            blockParas(child, inner);
            for (const p of inner) runs.push(...p.runs);
          }
        }
        if (runs.length) out.push({ runs, bullet: true, ordered: node.ordered === true });
        for (const child of item.children ?? []) {
          if (child.type === 'list') {
            const nested: Para[] = [];
            blockParas(child, nested);
            out.push(...nested.map((p) => ({ ...p, level: (p.level ?? 0) + 1 })));
          }
        }
      }
      break;
    case 'blockquote':
      for (const child of node.children ?? []) blockParas(child, out);
      break;
    case 'code':
      for (const line of (node.value ?? '').split('\n')) out.push({ runs: [{ text: line, code: true }], mono: true });
      break;
    case 'math':
      out.push({ runs: [{ text: readableMath(node.value ?? '') }] });
      break;
    case 'table':
      for (const row of node.children ?? []) {
        const cells = (row.children ?? []).map((c) => {
          const runs: Run[] = [];
          inlineRuns(c.children ?? [], {}, runs);
          return runs.map((r) => r.text).join('');
        });
        out.push({ runs: [{ text: cells.join('  |  ') }] });
      }
      break;
    default:
      break;
  }
}

/** Paragraphs for body text and speaker notes (full Markdown blocks). */
function parasOf(text: string): Para[] {
  if (!text.trim()) return [];
  const root = processor.parse(text) as unknown as MdNode;
  const out: Para[] = [];
  for (const block of root.children ?? []) blockParas(block, out);
  return out;
}

function runXml(run: Run, size: number, color: string, accent: string, links: ReadonlyMap<string, string>): string {
  const attrs = [`sz="${size}"`];
  if (run.b) attrs.push('b="1"');
  if (run.i) attrs.push('i="1"');
  if (run.strike) attrs.push('strike="sngStrike"');
  if (run.href) attrs.push('u="sng"');
  const latin = `<a:latin typeface="${run.code ? 'Consolas' : 'Calibri'}"/>`;
  const fill = `<a:solidFill><a:srgbClr val="${run.href ? accent : color}"/></a:solidFill>`;
  const relId = run.href ? links.get(run.href) : undefined;
  const click = relId ? `<a:hlinkClick r:id="${relId}"/>` : '';
  return `<a:r><a:rPr ${attrs.join(' ')}>${fill}${latin}${click}</a:rPr><a:t>${esc(run.text)}</a:t></a:r>`;
}

function paraXml(
  para: Para,
  size: number,
  color: string,
  accent: string,
  links: ReadonlyMap<string, string>,
  align: 'l' | 'ctr' | 'r' = 'l'
): string {
  if (!para.runs.length) return '<a:p/>';
  let pPr = '';
  const algn = align === 'l' ? '' : ` algn="${align}"`;
  if (para.bullet) {
    const level = para.level ?? 0;
    const marL = 228_600 * (level + 1);
    const bullet = para.ordered
      ? '<a:buAutoNum type="arabicPeriod"/>'
      : '<a:buChar char="•"/>';
    pPr =
      `<a:pPr lvl="${level}" marL="${marL}" indent="-228600"${algn}>` +
      `<a:buClr><a:srgbClr val="${accent}"/></a:buClr><a:buSzPct val="80000"/><a:buFont typeface="Arial"/>${bullet}</a:pPr>`;
  } else if (algn) {
    pPr = `<a:pPr${algn}/>`;
  }
  const runs = para.runs.map((r) => runXml(r, para.mono ? Math.min(size, 1400) : size, color, accent, links)).join('');
  return `<a:p>${pPr}${runs}<a:endParaRPr lang="en-GB"/></a:p>`;
}

const parasXml = (
  paras: readonly Para[],
  size: number,
  color: string,
  accent: string,
  links: ReadonlyMap<string, string>,
  align: 'l' | 'ctr' | 'r' = 'l'
): string => (paras.length ? paras.map((p) => paraXml(p, size, color, accent, links, align)).join('') : '<a:p/>');

/* ── Shapes ─────────────────────────────────────────────────────────── */

const NV_GRP =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';

const xfrm = (x: number, y: number, w: number, h: number): string =>
  `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${w}" cy="${h}"/></a:xfrm>`;

type ShapeCtx = { id: number; shapes: string[] };

function rectShape(ctx: ShapeCtx, x: number, y: number, w: number, h: number, fill: string, line?: string): void {
  const id = ++ctx.id;
  const ln = line
    ? `<a:ln w="19050"><a:solidFill><a:srgbClr val="${line}"/></a:solidFill><a:prstDash val="dash"/></a:ln>`
    : '<a:ln><a:noFill/></a:ln>';
  ctx.shapes.push(
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
      `<p:spPr>${xfrm(x, y, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>` +
      `<a:solidFill><a:srgbClr val="${fill}"/></a:solidFill>${ln}</p:spPr>` +
      `<p:txBody><a:bodyPr/><a:lstStyle/><a:p/></p:txBody></p:sp>`
  );
}

function textShape(ctx: ShapeCtx, x: number, y: number, w: number, h: number, inner: string, anchor: 't' | 'ctr' = 't'): void {
  const id = ++ctx.id;
  ctx.shapes.push(
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="TextBox ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
      `<p:spPr>${xfrm(x, y, w, h)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
      `<p:txBody><a:bodyPr wrap="square" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${inner}</p:txBody></p:sp>`
  );
}

/* ── A visual becomes a labelled text box ───────────────────────────── */

const VISUAL_LABELS: Record<string, string> = {
  mermaid: 'Diagram',
  'vega-lite': 'Chart',
  vegalite: 'Chart',
  vl: 'Chart',
  plot: 'Graph',
  graph: 'Graph',
  stats: 'Your progress'
};

function visualInfo(visual: string): { label: string; title: string; lines: string[] } {
  const fence = /^\s*(`{3,}|~{3,})([^\n]*)\n?([\s\S]*?)\n?\1\s*$/.exec(visual);
  const lang = (fence?.[2] ?? '').trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  let body = (fence?.[3] ?? visual).replace(/\s+$/, '');
  let label = VISUAL_LABELS[lang] ?? (lang ? `Code (${lang})` : 'Visual');
  let title = '';

  if (body.trim().startsWith('$$')) {
    label = 'Formula';
    body = readableMath(body.replace(/\$\$/g, ' '));
  } else if (/^\s*\|/.test(body)) {
    label = 'Table';
    body = body
      .split('\n')
      .map((l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').replace(/\s*\|\s*/g, '   '))
      .join('\n');
  } else {
    try {
      const parsed: unknown = JSON.parse(body);
      if (parsed && typeof parsed === 'object') {
        const t = (parsed as { title?: unknown }).title;
        const found = typeof t === 'string' ? t : (t as { text?: unknown } | undefined)?.text;
        if (typeof found === 'string' && found.trim()) title = found.trim().slice(0, 160);
      }
    } catch {
      // Not JSON: fall through to the first meaningful line below.
    }
    if (!title && lang === 'mermaid') {
      const line = body
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l && !l.startsWith('%%') && !/^(graph|flowchart|sequencediagram|classdiagram|statediagram|gantt|pie|journey|mindmap|timeline)\b/i.test(l));
      if (line) title = line.slice(0, 160);
    }
  }

  const capped = clip(body, 1600);
  return { label, title, lines: capped.split('\n') };
}

/* ── One slide ──────────────────────────────────────────────────────── */

type Rel = { id: string; type: string; target: string; external?: boolean };

const relXml = (rels: readonly Rel[]): string =>
  XML_HEAD +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  rels
    .map(
      (r) =>
        `<Relationship Id="${r.id}" Type="${NS_REL}/${r.type}" Target="${escAttr(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`
    )
    .join('') +
  `</Relationships>`;

function slideParts(
  slide: Slide,
  n: number,
  total: number,
  pal: Palette,
  hasNotes: boolean
): { xml: string; rels: Rel[] } {
  const titleParas: Para[] = slide.title ? [{ runs: runsOf(slide.title) }] : [];
  const subtitleParas: Para[] = slide.subtitle ? [{ runs: runsOf(slide.subtitle) }] : [];
  const pointParas: Para[] = slide.points.map((p) => ({ runs: runsOf(p), bullet: true }));
  const contentParas: Para[] = [...pointParas, ...parasOf(slide.body)];
  const quoteParas: Para[] = slide.quote
    ? [
        { runs: runsOf(slide.quote) },
        ...(slide.by ? [{ runs: [{ text: `— ${slide.by}` }] } as Para] : [])
      ]
    : [];
  const visual = slide.visual ? visualInfo(slide.visual) : null;
  const visualLabelParas: Para[] = visual
    ? [
        { runs: [{ text: `${visual.label}${visual.title ? ` — ${visual.title}` : ''}`, b: true }] },
        { runs: [{ text: 'The picture itself is not in PowerPoint; the text of the visual is below.', i: true }] }
      ]
    : [];
  const visualLineParas: Para[] = visual ? visual.lines.map((text) => ({ runs: [{ text, code: true }], mono: true })) : [];

  const hrefs: string[] = [];
  const collect = (paras: readonly Para[]) => {
    for (const p of paras)
      for (const r of p.runs)
        if (r.href && !hrefs.includes(r.href)) hrefs.push(r.href);
  };
  collect(titleParas);
  collect(subtitleParas);
  collect(contentParas);
  collect(quoteParas);
  const linkBase = hasNotes ? 3 : 2;
  const links = new Map(hrefs.map((url, i) => [url, `rId${linkBase + i}`]));

  const ctx: ShapeCtx = { id: 1, shapes: [] };
  rectShape(ctx, 0, 0, W, H, pal.bg);

  const contentChars = slide.points.reduce((sum, p) => sum + p.length, 0) + slide.body.length;
  const contentSize = contentChars > 900 ? 1600 : contentChars > 550 ? 1800 : 2000;

  const box = (x: number, y: number, w: number, h: number, inner: string, anchor: 't' | 'ctr' = 't') =>
    textShape(ctx, x, y, w, h, inner, anchor);
  const contentBox = (x: number, y: number, w: number, h: number) => {
    if (contentParas.length) box(x, y, w, h, parasXml(contentParas, contentSize, pal.fg, pal.accent, links));
  };
  const visualBox = (x: number, y: number, w: number, h: number) => {
    if (!visual) return;
    rectShape(ctx, x, y, w, h, pal.line, pal.accent2);
    const inset = 228_600;
    box(
      x + inset,
      y + inset,
      w - inset * 2,
      h - inset * 2,
      parasXml(visualLabelParas, 1600, pal.fg, pal.accent, links) + parasXml(visualLineParas, 1100, pal.muted, pal.accent, links)
    );
  };
  /** Points/body and the visual share whatever space a centred layout leaves. */
  const stack = (x: number, y: number, w: number, h: number) => {
    if (visual && contentParas.length) {
      contentBox(x, y, w, Math.floor(h / 2) - 114_300);
      visualBox(x, y + Math.ceil(h / 2) + 114_300, w, Math.floor(h / 2) - 114_300);
    } else if (visual) visualBox(x, y, w, h);
    else contentBox(x, y, w, h);
  };
  const titleBlock = (size: number) => {
    if (slide.title) box(MX, 411_480, CW, 822_960, parasXml(titleParas, size, pal.fg, pal.accent, links));
    rectShape(ctx, MX, 1_295_400, 914_400, 63_500, pal.accent);
    if (slide.subtitle) box(MX, 1_440_780, CW, 457_200, parasXml(subtitleParas, 1600, pal.muted, pal.accent, links));
  };
  const contentTop = slide.subtitle ? 2_011_680 : 1_645_920;
  const restH = H - contentTop - BOTTOM;

  switch (slide.layout) {
    case 'title':
      rectShape(ctx, 0, 0, 152_400, H, pal.accent);
      if (slide.title)
        box(1_066_800, 2_286_000, W - 1_066_800 - MX, 1_371_600, parasXml(titleParas, 4000, pal.fg, pal.accent, links), 'ctr');
      if (slide.subtitle)
        box(1_066_800, 3_795_240, W - 1_066_800 - MX, 685_800, parasXml(subtitleParas, 2000, pal.muted, pal.accent, links));
      stack(1_066_800, 4_572_000, W - 1_066_800 - MX, H - 4_572_000 - BOTTOM);
      break;
    case 'section':
      if (slide.title)
        box(MX, 2_286_000, CW, 1_371_600, parasXml(titleParas, 4400, pal.fg, pal.accent, links, 'ctr'), 'ctr');
      if (slide.subtitle)
        box(MX, 3_795_240, CW, 685_800, parasXml(subtitleParas, 2000, pal.muted, pal.accent, links, 'ctr'));
      stack(MX, 4_752_480, CW, H - 4_752_480 - BOTTOM);
      break;
    case 'quote':
      if (slide.title) box(MX, 457_200, CW, 685_800, parasXml(titleParas, 2400, pal.fg, pal.accent, links));
      rectShape(ctx, MX, 1_828_800, 76_200, 2_057_400, pal.accent2);
      if (quoteParas.length)
        box(
          MX + 228_600,
          1_828_800,
          CW - 228_600,
          2_057_400,
          parasXml(quoteParas.slice(0, 1), 2800, pal.fg, pal.accent, links) +
            parasXml(quoteParas.slice(1), 1600, pal.muted, pal.accent, links),
          'ctr'
        );
      if (slide.subtitle) box(MX + 228_600, 4_114_800, CW - 228_600, 457_200, parasXml(subtitleParas, 1600, pal.muted, pal.accent, links));
      stack(MX, 4_752_480, CW, H - 4_752_480 - BOTTOM);
      break;
    case 'big': {
      if (slide.title) box(MX, 822_960, CW, 685_800, parasXml(titleParas, 2400, pal.fg, pal.accent, links, 'ctr'));
      const bigText = slide.big;
      const bigSize = bigText.length <= 3 ? 7200 : bigText.length <= 6 ? 6000 : bigText.length <= 10 ? 4800 : bigText.length <= 16 ? 4000 : 3200;
      if (bigText)
        box(
          MX,
          1_828_800,
          CW,
          1_828_800,
          `<a:p><a:pPr algn="ctr"/>${runXml({ text: bigText, b: true }, bigSize, pal.accent, pal.accent, links)}<a:endParaRPr lang="en-GB"/></a:p>`,
          'ctr'
        );
      if (slide.subtitle) box(MX, 3_795_240, CW, 548_640, parasXml(subtitleParas, 1800, pal.muted, pal.accent, links, 'ctr'));
      stack(MX, 4_434_840, CW, H - 4_434_840 - BOTTOM);
      break;
    }
    case 'split':
      titleBlock(2800);
      contentBox(MX, contentTop, 4_850_000, restH);
      visualBox(MX + 5_250_000, contentTop, 4_850_000, restH);
      break;
    case 'visual':
      titleBlock(2800);
      stack(MX, contentTop, CW, restH);
      break;
    default: // points
      titleBlock(2800);
      stack(MX, contentTop, CW, restH);
      break;
  }

  box(
    W - MX - 1_371_600,
    H - 457_200,
    1_371_600,
    274_320,
    `<a:p><a:pPr algn="r"/>${runXml({ text: `${n} / ${total}` }, 1000, pal.muted, pal.accent, links)}<a:endParaRPr lang="en-GB"/></a:p>`
  );

  const xml =
    XML_HEAD +
    `<p:sld xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld name="Slide ${n}">` +
    `<p:spTree>${NV_GRP}${ctx.shapes.join('')}</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  const rels: Rel[] = [{ id: 'rId1', type: 'slideLayout', target: '../slideLayouts/slideLayout1.xml' }];
  if (hasNotes) rels.push({ id: 'rId2', type: 'notesSlide', target: `../notesSlides/notesSlide${n}.xml` });
  hrefs.forEach((url, i) => rels.push({ id: `rId${linkBase + i}`, type: 'hyperlink', target: url, external: true }));
  return { xml, rels };
}

function notesParts(slide: Slide, n: number): { xml: string; rels: Rel[] } {
  const paras = parasOf(slide.notes);
  const hrefs: string[] = [];
  for (const p of paras)
    for (const r of p.runs)
      if (r.href && !hrefs.includes(r.href)) hrefs.push(r.href);
  const links = new Map(hrefs.map((url, i) => [url, `rId${3 + i}`]));
  const inner = parasXml(paras, 1400, '262626', '262626', links);
  const xml =
    XML_HEAD +
    `<p:notes xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld name="Notes Slide ${n}"><p:spTree>${NV_GRP}` +
    `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${MX}" y="411480"/><a:ext cx="6858000" cy="5029200"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:lstStyle/>${inner}</p:txBody></p:sp>` +
    `</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
  const rels: Rel[] = [
    { id: 'rId1', type: 'slide', target: `../slides/slide${n}.xml` },
    { id: 'rId2', type: 'notesMaster', target: '../notesMasters/notesMaster1.xml' },
    ...hrefs.map((url, i) => ({ id: `rId${3 + i}`, type: 'hyperlink', target: url, external: true as const }))
  ];
  return { xml, rels };
}

/* ── The fixed parts: theme, masters, layout, properties ────────────── */

const FIXED_DATE = '1980-01-01T00:00:00Z';

function themeXml(name: string, pal: Palette): string {
  const clr = (tag: string, val: string) => `<a:${tag}><a:srgbClr val="${val}"/></a:${tag}>`;
  const scheme =
    clr('dk1', pal.fg) + clr('lt1', pal.bg) + clr('dk2', pal.muted) + clr('lt2', pal.line) +
    clr('accent1', pal.accent) + clr('accent2', pal.accent2) + clr('accent3', pal.muted) +
    clr('accent4', pal.line) + clr('accent5', pal.accent) + clr('accent6', pal.accent2) +
    clr('hlink', pal.accent) + clr('folHlink', pal.muted);
  const fill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const ln = (w: number) =>
    `<a:ln w="${w}"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:prstDash val="solid"/><a:round/></a:ln>`;
  const effect = '<a:effectStyle><a:effectLst/></a:effectStyle>';
  const bgFill = (extra: string) => `<a:solidFill><a:schemeClr val="phClr">${extra}</a:schemeClr></a:solidFill>`;
  return (
    XML_HEAD +
    `<a:theme xmlns:a="${NS_A}" name="${escAttr(name)}"><a:themeElements>` +
    `<a:clrScheme name="${escAttr(name)}">${scheme}</a:clrScheme>` +
    `<a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>` +
    `<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>` +
    `<a:fmtScheme name="Office"><a:fillStyleLst>${fill.repeat(3)}</a:fillStyleLst>` +
    `<a:lnStyleLst>${ln(9525)}${ln(25400)}${ln(38100)}</a:lnStyleLst>` +
    `<a:effectStyleLst>${effect.repeat(3)}</a:effectStyleLst>` +
    `<a:bgFillStyleLst>${bgFill('<a:tint val="50000"/>')}${bgFill('<a:tint val="80000"/>')}${bgFill('<a:shade val="50000"/>')}</a:bgFillStyleLst></a:fmtScheme>` +
    `</a:themeElements></a:theme>`
  );
}

const lvl = (sz: number, color: string, bold = false): string =>
  `<a:defRPr sz="${sz}"${bold ? ' b="1"' : ''}><a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` +
  `<a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:defRPr>`;

const txStyles = (pal: Palette): string => {
  const levels = (size: number, indented: boolean): string =>
    Array.from({ length: 9 }, (_, i) => {
      const n = i + 1;
      const at = n === 1 ? size : n === 2 ? size - 200 : size - 400;
      const mar = indented ? ` marL="${228_600 * n}" indent="-228600"` : '';
      return `<a:lvl${n}pPr${mar}>${lvl(at, pal.fg)}</a:lvl${n}pPr>`;
    }).join('');
  return (
    `<p:txStyles><p:titleStyle><a:lvl1pPr algn="l">${lvl(4400, pal.fg, true)}</a:lvl1pPr></p:titleStyle>` +
    `<p:bodyStyle>${levels(1800, true)}</p:bodyStyle>` +
    `<p:otherStyle><a:defPPr lang="en-US"/>${levels(1800, false)}</p:otherStyle></p:txStyles>`
  );
};

const clrMapOvr = `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>`;

/** Masters carry a clrMap (slides and layouts carry clrMapOvr instead). */
const clrMap =
  `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" ` +
  `accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>`;

function slideMasterXml(pal: Palette): string {
  return (
    XML_HEAD +
    `<p:sldMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${pal.bg}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    `<p:spTree>${NV_GRP}</p:spTree></p:cSld>${clrMap}` +
    `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId2"/></p:sldLayoutIdLst>` +
    txStyles(pal) +
    `</p:sldMaster>`
  );
}

function slideLayoutXml(): string {
  return (
    XML_HEAD +
    `<p:sldLayout xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}" type="blank" preserve="1">` +
    `<p:cSld name="Blank"><p:spTree>${NV_GRP}</p:spTree></p:cSld>${clrMapOvr}</p:sldLayout>`
  );
}

function notesMasterXml(pal: Palette): string {
  return (
    XML_HEAD +
    `<p:notesMaster xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:cSld>` +
    `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>` +
    `<p:spTree>${NV_GRP}</p:spTree></p:cSld>${clrMap}${txStyles(pal)}</p:notesMaster>`
  );
}

const presPropsXml: string =
  XML_HEAD +
  `<p:presentationPr xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"><p:showPr/></p:presentationPr>`;

function corePropsXml(title: string): string {
  return (
    XML_HEAD +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ` +
    `xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ` +
    `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${FIXED_DATE}</dcterms:created><dc:creator>BlankLearn</dc:creator>` +
    `<cp:lastModifiedBy>BlankLearn</cp:lastModifiedBy>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${FIXED_DATE}</dcterms:modified>` +
    `<dc:title>${esc(title)}</dc:title></cp:coreProperties>`
  );
}

function appPropsXml(deck: PptxDeck): string {
  const titles = [deck.title, ...deck.slides.map((s) => s.title || s.big || 'Slide')];
  return (
    XML_HEAD +
    `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ` +
    `xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">` +
    `<Application>BlankLearn</Application>` +
    `<TitlesOfParts><vt:vector size="${titles.length}" baseType="lpstr">${titles.map((t) => `<vt:lpstr>${esc(t)}</vt:lpstr>`).join('')}</vt:vector></TitlesOfParts>` +
    `<PresentationFormat>On-screen Show (16:9)</PresentationFormat><SlideCount>${deck.slides.length}</SlideCount>` +
    `</Properties>`
  );
}

/* ── Assemble the package ───────────────────────────────────────────── */

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const SLIDE_CT = 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml';

function contentTypesXml(overrides: readonly string[]): string {
  const parts = [
    '/ppt/presentation.xml',
    '/ppt/presProps.xml',
    '/ppt/slideMasters/slideMaster1.xml',
    '/ppt/slideLayouts/slideLayout1.xml',
    '/ppt/theme/theme1.xml',
    '/ppt/theme/theme2.xml',
    '/ppt/notesMasters/notesMaster1.xml',
    ...overrides
  ];
  const ct = (part: string) => {
    if (part === '/ppt/presentation.xml')
      return 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml';
    if (part.startsWith('/ppt/slides/')) return SLIDE_CT;
    if (part.startsWith('/ppt/notesSlides/')) return 'application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml';
    if (part.startsWith('/ppt/slideMasters/')) return 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml';
    if (part.startsWith('/ppt/slideLayouts/')) return 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml';
    if (part.startsWith('/ppt/notesMasters/')) return 'application/vnd.openxmlformats-officedocument.presentationml.notesMaster+xml';
    if (part.startsWith('/ppt/theme/')) return 'application/vnd.openxmlformats-officedocument.theme+xml';
    if (part === '/ppt/presProps.xml') return 'application/vnd.openxmlformats-officedocument.presentationml.presProps+xml';
    return PPTX_MIME;
  };
  return (
    XML_HEAD +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    parts.map((p) => `<Override PartName="${escAttr(p)}" ContentType="${ct(p)}"/>`).join('') +
    `</Types>`
  );
}

/**
 * Build the `.pptx` bytes for a deck. `visuals` counts the slides whose
 * chart/diagram/code visual became a labelled text box, so the caller can
 * tell the learner. Deterministic: same deck, same bytes.
 */
export function buildPptx(deck: PptxDeck): PptxResult {
  const pal = THEMES[deck.theme] ?? THEMES.auto;
  const slides = deck.slides.map((s, i) => {
    const hasNotes = !!s.notes?.trim();
    const parts = slideParts(s, i + 1, deck.slides.length, pal, hasNotes);
    return { ...parts, notes: hasNotes ? notesParts(s, i + 1) : null, visual: !!s.visual?.trim() };
  });

  const presRels: Rel[] = [
    { id: 'rId1', type: 'slideMaster', target: 'slideMasters/slideMaster1.xml' },
    { id: 'rId2', type: 'notesMaster', target: 'notesMasters/notesMaster1.xml' },
    { id: 'rId3', type: 'presProps', target: 'presProps.xml' },
    ...slides.map((_, i) => ({ id: `rId${4 + i}`, type: 'slide', target: `slides/slide${i + 1}.xml` }))
  ];
  const presentationXml =
    XML_HEAD +
    `<p:presentation xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}">` +
    `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
    `<p:notesMasterIdLst><p:notesMasterId r:id="rId2"/></p:notesMasterIdLst>` +
    `<p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${4 + i}"/>`).join('')}</p:sldIdLst>` +
    `<p:sldSz cx="${W}" cy="${H}" type="screen16x9"/><p:notesSz cx="6858000" cy="9144000"/>` +
    `<p:defaultTextStyle><a:lvl1pPr algn="l" defTabSz="914400">${lvl(1800, pal.fg)}</a:lvl1pPr></p:defaultTextStyle>` +
    `</p:presentation>`;

  const enc = new TextEncoder();
  const files: Record<string, Uint8Array> = {};
  const put = (path: string, text: string) => {
    files[path] = enc.encode(text);
  };
  const slidePaths = slides.map((_, i) => `/ppt/slides/slide${i + 1}.xml`);
  const notesPaths = slides.flatMap((s, i) => (s.notes ? [`/ppt/notesSlides/notesSlide${i + 1}.xml`] : []));
  put('[Content_Types].xml', contentTypesXml([...slidePaths, ...notesPaths]));
  put(
    '_rels/.rels',
    relXml([
      { id: 'rId1', type: 'officeDocument', target: 'ppt/presentation.xml' },
      { id: 'rId2', type: 'metadata/core-properties', target: 'docProps/core.xml' },
      { id: 'rId3', type: 'extended-properties', target: 'docProps/app.xml' }
    ])
  );
  put('docProps/core.xml', corePropsXml(deck.title));
  put('docProps/app.xml', appPropsXml(deck));
  put('ppt/presentation.xml', presentationXml);
  put('ppt/presProps.xml', presPropsXml);
  put('ppt/_rels/presentation.xml.rels', relXml(presRels));
  put('ppt/slideMasters/slideMaster1.xml', slideMasterXml(pal));
  put(
    'ppt/slideMasters/_rels/slideMaster1.xml.rels',
    relXml([
      { id: 'rId1', type: 'theme', target: '../theme/theme1.xml' },
      { id: 'rId2', type: 'slideLayout', target: '../slideLayouts/slideLayout1.xml' }
    ])
  );
  put('ppt/slideLayouts/slideLayout1.xml', slideLayoutXml());
  put(
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
    relXml([{ id: 'rId1', type: 'slideMaster', target: '../slideMasters/slideMaster1.xml' }])
  );
  put('ppt/theme/theme1.xml', themeXml('BlankLearn', pal));
  put('ppt/theme/theme2.xml', themeXml('BlankLearn Notes', pal));
  put('ppt/notesMasters/notesMaster1.xml', notesMasterXml(pal));
  put(
    'ppt/notesMasters/_rels/notesMaster1.xml.rels',
    relXml([{ id: 'rId1', type: 'theme', target: '../theme/theme2.xml' }])
  );
  slides.forEach((s, i) => {
    put(`ppt/slides/slide${i + 1}.xml`, s.xml);
    put(`ppt/slides/_rels/slide${i + 1}.xml.rels`, relXml(s.rels));
    if (s.notes) {
      put(`ppt/notesSlides/notesSlide${i + 1}.xml`, s.notes.xml);
      put(`ppt/notesSlides/_rels/notesSlide${i + 1}.xml.rels`, relXml(s.notes.rels));
    }
  });

  const bytes = zipSync(files, { level: 6, mtime: new Date(1980, 0, 1, 0, 0, 0) });
  return { bytes, visuals: slides.filter((s) => s.visual).length };
}

/** Build a deck's `.pptx` now and download it. */
export function downloadDeckPptx(deck: PptxDeck): { ok: boolean; visuals: number; fileName: string } {
  const { bytes, visuals } = buildPptx(deck);
  const fileName = `${fileStem(deck.title)}.pptx`;
  return { ok: downloadBytesFile(fileName, bytes, PPTX_MIME), visuals, fileName };
}

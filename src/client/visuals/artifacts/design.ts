/** Design artifacts: slide decks, one-page posters and concept maps. Pure. */

import { bad, block, good, isRaw, list, object, raws, str, strs, type Raw } from './read';
import { blockKind, type Checked } from '../specs';

/** Colour schemes a deck or poster may ask for; "auto" follows the app's light or dark theme. */
export const THEMES = ['auto', 'paper', 'night', 'ocean', 'sunset', 'forest', 'mono'] as const;
export type Theme = (typeof THEMES)[number];

export const themeOf = (v: unknown): Theme => {
  const name = str(v, 20).toLowerCase();
  return (THEMES as readonly string[]).includes(name) ? (name as Theme) : 'auto';
};

/** Design artifacts can't hold each other: a slide with a deck inside it has no way out. */
const NOT_NESTED = new Set(['slides', 'deck', 'presentation', 'poster', 'cheatsheet', 'infographic', 'map', 'conceptmap', 'mindmap']);

/** `body` in a fence its own backticks can't close. */
function fenced(lang: string, body: string): string {
  const marks = '`'.repeat(Math.max(3, ...[...body.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${marks}${lang}\n${body}\n${marks}`;
}

/**
 * A slide's picture as a fence the chat already knows how to draw, or ''.
 * Given as {"kind": "plot", …fields} (mermaid: {"kind": "mermaid", "code": "…"})
 * or as a whole ```fence string.
 */
export function visualFence(v: unknown): string {
  if (typeof v === 'string') {
    const m = /^\s*(`{3,})([\w-]+)[^\n]*\n([\s\S]*?)\n?\1\s*$/.exec(v.slice(0, 6_000));
    if (!m) return '';
    const [, , lang = '', body = ''] = m;
    return !NOT_NESTED.has(lang.toLowerCase()) && blockKind(lang, body) ? fenced(lang, body) : '';
  }
  if (!isRaw(v)) return '';
  const { kind, type, code, source, ...spec } = v;
  const name = str(kind ?? type, 30).toLowerCase();
  if (!name || NOT_NESTED.has(name)) return '';
  const text = typeof code === 'string' ? code : typeof source === 'string' ? source : null;
  const body = name === 'mermaid' ? block(text ?? '', 4_000) : JSON.stringify(text !== null ? { code: text, ...spec } : spec);
  return body && body.length <= 6_000 && blockKind(name, body) ? fenced(name, body) : '';
}

// --- slides ----------------------------------------------------------------------------

export const LAYOUTS = ['title', 'section', 'points', 'split', 'visual', 'quote', 'big'] as const;
export type Layout = (typeof LAYOUTS)[number];

export type Slide = {
  layout: Layout;
  title: string;
  subtitle: string;
  points: string[];
  body: string;
  quote: string;
  by: string;
  big: string;
  visual: string;
  notes: string;
};
export type SlidesSpec = { title: string; theme: Theme; slides: Slide[] };

export const MAX_SLIDES = 30;
const PROSE = 600;

/** The layout a slide's content fits, unless it asked for one its content can fill. */
function layoutFor(s: Omit<Slide, 'layout'>, asked: string, first: boolean): Layout {
  const has: Record<Layout, boolean> = {
    title: Boolean(s.title),
    section: Boolean(s.title),
    points: Boolean(s.points.length || s.body),
    split: Boolean(s.visual && (s.points.length || s.body)),
    visual: Boolean(s.visual),
    quote: Boolean(s.quote),
    big: Boolean(s.big)
  };
  if ((LAYOUTS as readonly string[]).includes(asked) && has[asked as Layout]) return asked as Layout;
  if (s.quote) return 'quote';
  if (s.big) return 'big';
  if (has.split) return 'split';
  if (s.visual) return 'visual';
  if (has.points) return 'points';
  return first ? 'title' : 'section';
}

/** One slide as the reader shows it: caps, the layout its content can fill, and only a visual that can be drawn. */
export function readSlide(v: unknown, first: boolean): Slide | null {
  if (typeof v === 'string') v = { title: v };
  if (!isRaw(v)) return null;
  const s: Raw = v;
  const content = {
    title: str(s.title ?? s.heading ?? s.h, 140),
    subtitle: str(s.subtitle ?? s.sub ?? s.caption ?? s.label, 240),
    points: strs(s.points ?? s.bullets ?? s.items, 8, 240),
    body: block(s.body ?? s.text ?? s.content, PROSE),
    quote: str(s.quote, 400),
    by: str(s.by ?? s.author ?? s.source, 120),
    big: str(s.big ?? s.stat ?? s.number, 24),
    visual: visualFence(s.visual ?? s.chart ?? s.diagram ?? s.figure),
    notes: block(s.notes ?? s.speaker ?? s.say, 1_500)
  };
  const { notes: _notes, ...shown } = content;
  if (!Object.values(shown).some((x) => (Array.isArray(x) ? x.length : x))) return null;
  return { layout: layoutFor(content, str(s.layout ?? s.type, 20).toLowerCase(), first), ...content };
}

export function parseSlides(source: string): Checked<SlidesSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const given = list(raw.value.slides ?? raw.value.pages, MAX_SLIDES);
  const slides = given.map((s, i) => readSlide(s, i === 0)).filter((s): s is Slide => s !== null);
  if (!slides.length) return bad('Give it at least one slide with a title or some points');
  return good({ title: str(raw.value.title, 140) || slides[0]!.title, theme: themeOf(raw.value.theme), slides });
}

/** A deck as plain Markdown: for asking the AI about it and for searching notes. */
export function slideText(s: Slide): string {
  return [s.title && `## ${s.title}`, s.subtitle, s.big, s.quote && `> ${s.quote}${s.by ? ` — ${s.by}` : ''}`, ...s.points.map((p) => `- ${p}`), s.body].filter(Boolean).join('\n');
}

// --- poster ----------------------------------------------------------------------------

export type PosterStat = { value: string; label: string };
export type PosterSection = { heading: string; points: string[]; body: string };
export type PosterSpec = { title: string; subtitle: string; theme: Theme; stats: PosterStat[]; sections: PosterSection[]; callout: string; footer: string };

export function parsePoster(source: string): Checked<PosterSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const r = raw.value;
  const stats = raws(r.stats ?? r.numbers ?? r.facts, 4)
    .map((s) => ({ value: str(s.value ?? s.big ?? s.number, 24), label: str(s.label ?? s.text ?? s.caption, 120) }))
    .filter((s) => s.value && s.label);
  const sections = list(r.sections ?? r.boxes ?? r.parts, 8)
    .map((s): PosterSection | null => {
      if (!isRaw(s)) return null;
      const out = { heading: str(s.heading ?? s.title ?? s.h, 100), points: strs(s.points ?? s.bullets ?? s.items, 8, 240), body: block(s.body ?? s.text, 500) };
      return out.heading && (out.points.length || out.body) ? out : null;
    })
    .filter((s): s is PosterSection => s !== null);
  const title = str(r.title, 140);
  if (!title) return bad('Give the poster a title');
  if (!sections.length) return bad('Give it at least one section with a heading and some points');
  return good({ title, subtitle: str(r.subtitle ?? r.sub, 240), theme: themeOf(r.theme), stats, sections, callout: str(r.callout ?? r.remember ?? r.key, 300), footer: str(r.footer ?? r.source, 200) });
}

// --- concept map -----------------------------------------------------------------------

export type MapNode = { id: number; label: string; parent: number | null; link: string; depth: 0 | 1 | 2; x: number; y: number };
export type MapLink = { from: number; to: number; label: string };
export type MapSpec = { center: string; nodes: MapNode[]; links: MapLink[] };

/** The map's own space; the view scales it to fit. */
export const MAP_W = 1000;
export const MAP_H = 640;
const LABEL = 60;

/** Where a node sits by default: branches on an inner ring, their children fanned out past them. */
function place(nodes: Omit<MapNode, 'x' | 'y'>[]): MapNode[] {
  const cx = MAP_W / 2;
  const cy = MAP_H / 2;
  const branches = nodes.filter((n) => n.depth === 1);
  const angle = new Map<number, number>();
  const at = (a: number, rx: number, ry: number): [number, number] => [
    Math.round(Math.min(MAP_W - 80, Math.max(80, cx + rx * Math.cos(a)))),
    Math.round(Math.min(MAP_H - 36, Math.max(36, cy + ry * Math.sin(a))))
  ];
  const wedge = branches.length ? Math.min((2 * Math.PI) / branches.length, Math.PI / 1.6) * 0.8 : 0;
  branches.forEach((b, i) => angle.set(b.id, -Math.PI / 2 + (2 * Math.PI * i) / branches.length));
  return nodes.map((n) => {
    if (n.depth === 0) return { ...n, x: cx, y: cy };
    if (n.depth === 1) {
      const [x, y] = at(angle.get(n.id) ?? 0, 250, 160);
      return { ...n, x, y };
    }
    const kids = nodes.filter((k) => k.parent === n.parent);
    const k = kids.indexOf(n);
    const base = angle.get(n.parent ?? -1) ?? 0;
    const a = kids.length > 1 ? base - wedge / 2 + (wedge * k) / (kids.length - 1) : base;
    const [x, y] = at(a, 420, 268);
    return { ...n, x, y };
  });
}

export function parseMap(source: string): Checked<MapSpec> {
  const raw = object(source);
  if (!raw.ok) return raw;
  const r = raw.value;
  const center = str(r.center ?? r.topic ?? r.title, LABEL);
  if (!center) return bad('Name the idea in the middle ("center")');
  const nodes: Omit<MapNode, 'x' | 'y'>[] = [{ id: 0, label: center, parent: null, link: '', depth: 0 }];
  for (const b of list(r.branches ?? r.nodes ?? r.children, 8)) {
    const branch = typeof b === 'string' ? { label: b } : isRaw(b) ? b : null;
    const label = branch ? str(branch.label ?? branch.name ?? branch.text, LABEL) : '';
    if (!branch || !label) continue;
    const id = nodes.length;
    nodes.push({ id, label, parent: 0, link: str(branch.link ?? branch.relation ?? branch.via, 40), depth: 1 });
    for (const c of list(branch.children ?? branch.items ?? branch.leaves, 6)) {
      const child = typeof c === 'string' ? { label: c } : isRaw(c) ? c : null;
      const text = child ? str(child.label ?? child.name ?? child.text, LABEL) : '';
      if (child && text) nodes.push({ id: nodes.length, label: text, parent: id, link: str(child.link ?? child.relation, 40), depth: 2 });
    }
  }
  if (nodes.length < 3) return bad('Give it at least two branches');
  const find = (name: unknown): number => {
    const want = str(name, LABEL).toLowerCase();
    return want ? nodes.findIndex((n) => n.label.toLowerCase() === want) : -1;
  };
  const links = raws(r.links ?? r.crosslinks ?? r.connections, 12)
    .map((l) => ({ from: find(l.from), to: find(l.to), label: str(l.label ?? l.link, 40) }))
    .filter((l) => l.from >= 0 && l.to >= 0 && l.from !== l.to);
  return good({ center, nodes: place(nodes), links });
}

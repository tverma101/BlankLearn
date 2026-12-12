/**
 * Visuals in AI replies: which fenced blocks become pictures, and the checks
 * each block passes before anything draws it. Replies are untrusted, so a
 * block that could load a URL, link somewhere or run code is refused here.
 * Pure; no DOM or network.
 */

import { artifactKind, looksLikeArtifact, type ArtifactKind } from './artifacts/registry';
import { numberOf, parseExpression, type Compiled } from './plotExpr';

export const VISUAL_KINDS = ['mermaid', 'vega-lite', 'plot', 'stats'] as const;
export type VisualKind = (typeof VISUAL_KINDS)[number];

/** Fence languages the chat draws, with the spellings models also use. */
const ALIASES: Record<string, VisualKind> = {
  mermaid: 'mermaid',
  'vega-lite': 'vega-lite',
  vegalite: 'vega-lite',
  vl: 'vega-lite',
  plot: 'plot',
  graph: 'plot',
  stats: 'stats',
  progress: 'stats'
};

export function visualKind(lang: string | undefined | null): VisualKind | null {
  const key = lang?.trim().toLowerCase();
  return key && Object.hasOwn(ALIASES, key) ? (ALIASES[key] as VisualKind) : null;
}

/** Anything a fenced block can become: a drawing, or an interactive artifact. */
export type BlockKind = VisualKind | ArtifactKind;

/**
 * What a fenced block draws, or null when it is plain code. An artifact also
 * has to look like one, so a ```steps list in someone's notes stays text;
 * `writing` is a reply still arriving, judged on what's here so far.
 */
export function blockKind(lang: string | undefined | null, source: string, writing = false): BlockKind | null {
  const kind = visualKind(lang);
  if (kind) return kind;
  const artifact = lang ? artifactKind(lang.trim().toLowerCase()) : null;
  return artifact && ((writing && !source.trim()) || looksLikeArtifact(artifact, source)) ? artifact : null;
}

/** What the block is called in the chat: "Diagram", "Chart", "Graph", "Your progress". */
export const KIND_LABEL: Record<VisualKind, string> = {
  mermaid: 'Diagram',
  'vega-lite': 'Chart',
  plot: 'Graph',
  stats: 'Your progress'
};

/** Most source a block may have; larger replies are shown as text. */
export const MAX_SOURCE_CHARS = 60_000;

/**
 * True when a fenced block in Markdown source has its closing fence. While a
 * reply streams, an unclosed block is still being written and is not drawn.
 */
export function fenceClosed(raw: string): boolean {
  const lines = raw.replace(/\s+$/, '').split('\n');
  const open = /^ {0,3}(`{3,}|~{3,})/.exec(lines[0] ?? '');
  if (!open || lines.length < 2) return false;
  const marker = open[1] as string;
  const last = (lines[lines.length - 1] ?? '').trim();
  return last.length >= marker.length && [...last].every((c) => c === marker[0]);
}

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

function parseJson(source: string): Checked<unknown> {
  try {
    return { ok: true, value: JSON.parse(source) };
  } catch {
    return fail('This isn’t valid JSON');
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const cleanTitle = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, 120) : undefined;

// --- plot ----------------------------------------------------------------------------

export type PlotFunction = { label: string; fn: Compiled };
export type PlotPoint = { x: number; y: number; label?: string };
export type PlotSpec = {
  title?: string;
  x: [number, number];
  /** Left out: the graph picks a range that shows the curves. */
  y?: [number, number];
  fns: PlotFunction[];
  points: PlotPoint[];
};

export const MAX_PLOT_FUNCTIONS = 6;
const MAX_PLOT_POINTS = 50;
const MAX_SPAN = 1e6;

function rangeOf(v: unknown, name: string): Checked<[number, number] | undefined> {
  if (v === undefined || v === null) return { ok: true, value: undefined };
  let pair: unknown[] | null = Array.isArray(v) ? v : null;
  if (typeof v === 'string') {
    const m = /^\s*\[?\s*(.+?)\s*(?:\.\.|,|\bto\b)\s*(.+?)\s*\]?\s*$/.exec(v);
    pair = m ? [m[1], m[2]] : null;
  }
  const lo = pair && pair.length === 2 ? numberOf(pair[0]) : null;
  const hi = pair && pair.length === 2 ? numberOf(pair[1]) : null;
  if (lo === null || hi === null) return fail(`The ${name} range should be two numbers, like [-5, 5]`);
  if (!(lo < hi)) return fail(`The ${name} range must go from low to high`);
  if (hi - lo > MAX_SPAN) return fail(`The ${name} range is too wide`);
  return { ok: true, value: [lo, hi] };
}

/** The `y = …` lines form: one function per line, plus optional `title:`, `x:` and `y:` lines. */
function plotFromLines(source: string): Record<string, unknown> {
  const out: Record<string, unknown> = { fns: [] as string[] };
  for (const line of source.split('\n')) {
    const text = line.trim();
    if (!text || text.startsWith('#') || text.startsWith('//')) continue;
    const setting = /^(title|x|y|range)\s*:\s*(.*)$/i.exec(text);
    if (setting) {
      const key = (setting[1] as string).toLowerCase();
      out[key === 'range' ? 'x' : key] = setting[2];
    } else (out.fns as string[]).push(text);
  }
  return out;
}

export function parsePlot(source: string): Checked<PlotSpec> {
  if (source.length > 4_000) return fail('This graph is too long to draw');
  const trimmed = source.trim();
  let raw: unknown;
  if (trimmed.startsWith('{')) {
    const json = parseJson(trimmed);
    if (!json.ok) return json;
    raw = json.value;
  } else raw = plotFromLines(trimmed);
  if (!isRecord(raw)) return fail('Write the graph as a JSON object');

  const x = rangeOf(raw.x ?? raw.domain, 'x');
  if (!x.ok) return x;
  const y = rangeOf(raw.y, 'y');
  if (!y.ok) return y;

  const list = raw.fns ?? raw.functions ?? raw.fn ?? raw.functionsOfX;
  const entries = Array.isArray(list) ? list : list === undefined ? [] : [list];
  if (!entries.length) return fail('Name at least one function, like "sin(x)"');
  if (entries.length > MAX_PLOT_FUNCTIONS) return fail(`Draw at most ${MAX_PLOT_FUNCTIONS} functions in one graph`);
  const fns: PlotFunction[] = [];
  for (const entry of entries) {
    const expr = typeof entry === 'string' ? entry : isRecord(entry) ? entry.fn ?? entry.expr ?? entry.y : undefined;
    if (typeof expr !== 'string') return fail('Each function should be text, like "x^2 - 1"');
    const parsed = parseExpression(expr);
    if (!parsed.ok) return fail(`“${expr.slice(0, 60)}”: ${parsed.error}`);
    const label = (isRecord(entry) ? cleanTitle(entry.label) : undefined) ?? `y = ${parsed.text}`;
    fns.push({ label: label.slice(0, 60), fn: parsed.fn });
  }

  const points: PlotPoint[] = [];
  const rawPoints = Array.isArray(raw.points) ? raw.points.slice(0, MAX_PLOT_POINTS) : [];
  for (const p of rawPoints) {
    const [px, py, label] = Array.isArray(p) ? p : isRecord(p) ? [p.x, p.y, p.label] : [];
    const xv = numberOf(px);
    const yv = numberOf(py);
    if (xv === null || yv === null) continue;
    points.push({ x: xv, y: yv, ...(cleanTitle(label) ? { label: cleanTitle(label) } : {}) });
  }

  const title = cleanTitle(raw.title);
  return { ok: true, value: { ...(title ? { title } : {}), x: x.value ?? [-10, 10], ...(y.value ? { y: y.value } : {}), fns, points } };
}

/**
 * A y range that shows the curves: the middle 90% of sampled values with
 * some room, so one asymptote doesn't flatten everything else.
 */
export function autoYRange(spec: Pick<PlotSpec, 'x' | 'fns' | 'points'>, samples = 400): [number, number] {
  const values: number[] = spec.points.map((p) => p.y);
  const [lo, hi] = spec.x;
  for (const { fn } of spec.fns) {
    for (let i = 0; i <= samples; i += 1) {
      const v = fn(lo + ((hi - lo) * i) / samples);
      if (Number.isFinite(v)) values.push(v);
    }
  }
  if (!values.length) return [-10, 10];
  values.sort((a, b) => a - b);
  const at = (q: number) => values[Math.min(values.length - 1, Math.max(0, Math.round(q * (values.length - 1))))] as number;
  let bottom = at(0.05);
  let top = at(0.95);
  if ((values[0] as number) >= bottom - (top - bottom) * 0.25) bottom = values[0] as number;
  if ((values[values.length - 1] as number) <= top + (top - bottom) * 0.25) top = values[values.length - 1] as number;
  if (top - bottom < 1e-9) {
    bottom -= 1;
    top += 1;
  }
  const pad = (top - bottom) * 0.12;
  return [bottom - pad, top + pad];
}

// --- vega-lite -----------------------------------------------------------------------

export type DataTable = { columns: string[]; rows: string[][]; truncated: boolean };
export type VegaCheck = { spec: Record<string, unknown>; title?: string; table: DataTable | null; single: boolean };

const MAX_VALUES = 5_000;
/** Keys that make Vega fetch, link or show a URL. Charts use inline data only. */
const BLOCKED_KEYS = new Set(['url', 'href', 'loader', 'baseURL']);
/** The app owns how a chart looks and sizes; the reply only says what to plot. */
const OWNED_KEYS = ['$schema', 'config', 'background', 'padding', 'autosize'];
const COMPOSITE = ['facet', 'repeat', 'concat', 'hconcat', 'vconcat', 'layer', 'spec'];

function cellText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(6)));
  if (typeof v === 'string') return v.slice(0, 80);
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  return JSON.stringify(v).slice(0, 80);
}

/** The chart's inline data as a table, for "Show data" and screen readers. */
export function tableOf(values: unknown, maxRows = 200): DataTable | null {
  if (!Array.isArray(values) || !values.length) return null;
  const columns: string[] = [];
  for (const row of values.slice(0, maxRows)) {
    if (isRecord(row)) for (const key of Object.keys(row)) if (!columns.includes(key) && columns.length < 8) columns.push(key);
  }
  const rows = values.slice(0, maxRows).map((row) => (isRecord(row) ? columns.map((c) => cellText(row[c])) : [cellText(row)]));
  return { columns: columns.length ? columns : ['value'], rows, truncated: values.length > maxRows };
}

function scan(node: unknown, depth: number, counts: { values: number }, inValues = false): string | null {
  if (depth > 40) return 'The chart is nested too deeply';
  if (Array.isArray(node)) {
    for (const item of node) {
      const problem = scan(item, depth + 1, counts, inValues);
      if (problem) return problem;
    }
    return null;
  }
  if (!isRecord(node)) return null;
  for (const [key, value] of Object.entries(node)) {
    // A field inside a data row is just a datum, however it is named; only
    // the chart's structure can fetch, link or show an image.
    if (!inValues && BLOCKED_KEYS.has(key)) return key === 'url' ? 'Charts here use data written into the reply, not a URL' : `Charts here can’t use “${key}”`;
    if (!inValues && (key === 'mark' || key === 'type') && (value === 'image' || (isRecord(value) && value.type === 'image'))) return 'Charts here can’t show images';
    const isValues = key === 'values' && Array.isArray(value);
    if (isValues) counts.values += (value as unknown[]).length;
    const problem = scan(value, depth + 1, counts, inValues || isValues);
    if (problem) return problem;
  }
  return null;
}

export function checkVegaLite(source: string): Checked<VegaCheck> {
  if (source.length > MAX_SOURCE_CHARS) return fail('This chart is too large to draw');
  const json = parseJson(source.trim());
  if (!json.ok) return json;
  if (!isRecord(json.value)) return fail('A chart is a JSON object with "data", "mark" and "encoding"');
  const counts = { values: 0 };
  const problem = scan(json.value, 0, counts);
  if (problem) return fail(problem);
  if (counts.values > MAX_VALUES) return fail(`The chart has more than ${MAX_VALUES} data points`);

  const spec: Record<string, unknown> = { ...json.value };
  for (const key of OWNED_KEYS) delete spec[key];
  const titleValue = spec.title;
  const title = cleanTitle(typeof titleValue === 'string' ? titleValue : isRecord(titleValue) ? titleValue.text : undefined);
  // The card's header shows the title; drawing it again inside the chart wastes room.
  delete spec.title;

  const data = isRecord(spec.data) ? spec.data.values : undefined;
  const datasets = isRecord(spec.datasets) ? Object.values(spec.datasets)[0] : undefined;
  const single = !COMPOSITE.some((key) => key in spec) && 'mark' in spec;
  if (!single && !COMPOSITE.some((key) => key in spec)) return fail('The chart needs a "mark", like "bar" or "line"');
  return { ok: true, value: { spec, ...(title ? { title } : {}), table: tableOf(data ?? datasets), single } };
}

// --- stats ---------------------------------------------------------------------------

export type StatsView = 'forecast' | 'mastery' | 'activity';
export type StatsSpec = { view: StatsView; setId: string | null; days: number };

const VIEW_ALIASES: Record<string, StatsView> = {
  forecast: 'forecast',
  due: 'forecast',
  review: 'forecast',
  reviews: 'forecast',
  schedule: 'forecast',
  mastery: 'mastery',
  boxes: 'mastery',
  memory: 'mastery',
  activity: 'activity',
  history: 'activity',
  accuracy: 'activity',
  streak: 'activity'
};

const DAYS: Record<StatsView, [number, number, number]> = {
  // [default, fewest, most]
  forecast: [14, 7, 30],
  mastery: [0, 0, 0],
  activity: [28, 7, 56]
};

export function parseStats(source: string): Checked<StatsSpec> {
  const trimmed = source.trim();
  let raw: Record<string, unknown>;
  if (trimmed.startsWith('{')) {
    const json = parseJson(trimmed);
    if (!json.ok) return json;
    if (!isRecord(json.value)) return fail('Write the view as a JSON object, like {"view":"forecast"}');
    raw = json.value;
  } else raw = { view: trimmed.split(/\s+/)[0] };
  const name = typeof raw.view === 'string' ? raw.view.toLowerCase() : '';
  const view = Object.hasOwn(VIEW_ALIASES, name) ? VIEW_ALIASES[name] : undefined;
  if (!view) return fail('The view should be "forecast", "mastery" or "activity"');
  const set = raw.set ?? raw.setId;
  if (set !== undefined && set !== null && (typeof set !== 'string' || !/^[0-9a-z]{1,40}$/.test(set))) return fail('That isn’t a set id');
  const [fallback, fewest, most] = DAYS[view];
  const asked = typeof raw.days === 'number' && Number.isFinite(raw.days) ? Math.round(raw.days) : fallback;
  return { ok: true, value: { view, setId: typeof set === 'string' ? set : null, days: Math.min(most, Math.max(fewest, asked)) } };
}

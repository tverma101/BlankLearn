/**
 * The simple charts the deck editor can edit as a small table: one label and
 * one number per row, drawn as bars, a line or a pie. Anything else (a chart
 * the AI wrote with its own encoding) reads as null, so the editor shows its
 * code instead and never rewrites it into something simpler. Pure.
 */

export const CHART_TYPES = ['bar', 'line', 'pie'] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export type SimpleChart = { type: ChartType; x: string; y: string; rows: Array<{ label: string; value: string }> };

/** More rows than this and a slide stops being readable (and the visual nears its size cap). */
export const MAX_CHART_ROWS = 20;

const MARK: Record<ChartType, unknown> = { bar: 'bar', line: { type: 'line', point: true }, pie: 'arc' };

export const STARTER_CHART: SimpleChart = {
  type: 'bar',
  x: '',
  y: '',
  rows: [
    { label: 'A', value: '4' },
    { label: 'B', value: '7' },
    { label: 'C', value: '5' }
  ]
};
export const STARTER_DIAGRAM = '```mermaid\nflowchart LR\n  A[First step] --> B[Next step]\n  B --> C[Result]\n```';

/** A typed number, or null (drawn as a gap) while it isn't one yet. */
function numberOf(text: string): number | null {
  const clean = text.replace(/[,\s]/g, '');
  const n = Number(clean);
  return clean && Number.isFinite(n) ? n : null;
}

function specOf(chart: SimpleChart) {
  const label = { field: 'label', type: 'nominal', sort: null, title: chart.x || null };
  const value = { field: 'value', type: 'quantitative', title: chart.y || null };
  return {
    data: { values: chart.rows.map((r) => ({ label: r.label, value: numberOf(r.value) })) },
    mark: MARK[chart.type],
    encoding: chart.type === 'pie' ? { theta: value, color: label } : { x: label, y: value }
  };
}

export const writeChart = (chart: SimpleChart): string => `\`\`\`vega-lite\n${JSON.stringify(specOf(chart))}\n\`\`\``;

type Loose = { data?: { values?: unknown }; mark?: unknown; encoding?: Record<string, { title?: unknown } | undefined> };
const word = (v: unknown) => (typeof v === 'string' ? v : '');

/** The chart in `visual` when this editor could have written it, else null. */
export function readChart(visual: string): SimpleChart | null {
  const body = /^\s*```vega-lite\n([\s\S]*?)\n```\s*$/.exec(visual)?.[1];
  if (!body) return null;
  let spec: Loose;
  try {
    spec = JSON.parse(body) as Loose;
  } catch {
    return null;
  }
  const values = spec?.data?.values;
  const type = CHART_TYPES.find((t) => JSON.stringify(MARK[t]) === JSON.stringify(spec?.mark));
  if (!type || !Array.isArray(values) || values.length > MAX_CHART_ROWS) return null;
  const rows = values.map((v: unknown) => {
    const row = (v ?? {}) as Record<string, unknown>;
    return { label: word(row.label), value: typeof row.value === 'number' ? String(row.value) : '' };
  });
  const axes = type === 'pie' ? ['color', 'theta'] : ['x', 'y'];
  const chart: SimpleChart = { type, x: word(spec.encoding?.[axes[0]!]?.title), y: word(spec.encoding?.[axes[1]!]?.title), rows };
  return JSON.stringify(specOf(chart)) === JSON.stringify(spec) ? chart : null;
}

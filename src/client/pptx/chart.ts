/**
 * Charts as PowerPoint's own charts, with the numbers in an embedded workbook
 * so "Edit Data" works there. Only charts PowerPoint would draw the same way
 * are read: bars, lines, areas, pies and doughnuts over named groups. Anything
 * else (layers, transforms, a number line along the bottom) reads as null and
 * goes in as a picture. Pure.
 */

import { strToU8, zipSync } from 'fflate';
import { checkVegaLite } from '../visuals/specs';
import { contentTypesXml, esc, NS_A, NS_C, NS_R, RELS_TYPE, relsXml, XML_HEAD, ZIP_OPTIONS } from './xml';

export type ChartShape = 'bar' | 'line' | 'area' | 'pie' | 'doughnut';
export type Chart = {
  shape: ChartShape;
  title: string;
  /** Names for the axis of groups and the axis of numbers. */
  groupName: string;
  valueName: string;
  groups: string[];
  series: Array<{ name: string; values: Array<number | null> }>;
  /** Bars lying on their side. */
  sideways: boolean;
  stacked: boolean;
  /** One colour per group instead of one per series. */
  colorful: boolean;
};

const MAX_GROUPS = 40;
const MAX_SERIES = 6;

type Loose = Record<string, unknown>;
const isObject = (v: unknown): v is Loose => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

type Channel = { field: string; type: string; sort: unknown; name: string; raw: Loose };

/** One encoding channel, or null when it does something a plain chart can't (bins, sums, time units). */
function channel(v: unknown): Channel | null {
  if (!isObject(v) || typeof v.field !== 'string') return null;
  if (['bin', 'aggregate', 'timeUnit', 'condition', 'impute'].some((key) => key in v)) return null;
  const axis = isObject(v.axis) ? v.axis : {};
  const title = 'title' in v ? v.title : 'title' in axis ? axis.title : v.field;
  return { field: v.field, type: String(v.type ?? ''), sort: v.sort, name: typeof title === 'string' ? title : '', raw: v };
}

const compare = (a: unknown, b: unknown) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);

/** The groups in the order Vega-Lite draws them: sorted by name unless the chart says otherwise. Null for an order this doesn't know. */
function ordered(values: readonly unknown[], sort: unknown, size: (v: unknown) => number): unknown[] | null {
  const distinct = [...new Set(values)];
  if (sort === null) return distinct;
  if (sort === undefined || sort === 'ascending') return distinct.sort(compare);
  if (sort === 'descending') return distinct.sort((a, b) => compare(b, a));
  if (sort === 'x' || sort === 'y') return distinct.sort((a, b) => size(a) - size(b));
  if (sort === '-x' || sort === '-y') return distinct.sort((a, b) => size(b) - size(a));
  if (Array.isArray(sort)) return [...sort.filter((v) => distinct.includes(v)), ...distinct.filter((v) => !sort.includes(v))];
  return null;
}

/** The chart in a slide's ```vega-lite block, when PowerPoint can draw it. */
export function readNativeChart(visual: string): Chart | null {
  const body = /^\s*(`{3,})(?:vega-lite|vegalite|vl)[^\n]*\n([\s\S]*?)\n?\1\s*$/i.exec(visual)?.[2];
  const checked = body ? checkVegaLite(body) : null;
  if (!checked?.ok || !checked.value.single || 'transform' in checked.value.spec) return null;
  const { spec, title = '' } = checked.value;
  const rows = isObject(spec.data) ? spec.data.values : null;
  const encoding = isObject(spec.encoding) ? spec.encoding : null;
  if (!Array.isArray(rows) || !rows.length || !rows.every(isObject) || !encoding) return null;
  const mark = isObject(spec.mark) ? spec.mark : { type: spec.mark };
  const used = new Set(Object.keys(encoding).filter((key) => key !== 'tooltip'));
  const only = (...keys: string[]) => [...used].every((key) => keys.includes(key));
  const isNumber = (c: Channel) => c.type === 'quantitative';
  const isGroup = (c: Channel) => c.type === 'nominal' || c.type === 'ordinal';
  const numberAt = (row: Loose | undefined, field: string) => (typeof row?.[field] === 'number' && Number.isFinite(row[field]) ? (row[field] as number) : null);
  const name = (v: unknown) => (v === null || v === undefined ? '' : String(v));

  const color = used.has('color') ? channel(encoding.color) : null;
  if (used.has('color') && (!color || !isGroup(color))) return null;

  if (mark.type === 'arc') {
    const theta = channel(encoding.theta);
    if (!theta || !color || !isNumber(theta) || !only('theta', 'color')) return null;
    const groups = ordered(rows.map((r) => r[color.field]), color.sort, (g) => numberAt(rows.find((r) => r[color.field] === g), theta.field) ?? 0);
    if (!groups || groups.length !== rows.length || groups.length > MAX_GROUPS) return null;
    const values = groups.map((g) => numberAt(rows.find((r) => r[color.field] === g), theta.field));
    if (values.some((v) => v !== null && v < 0)) return null;
    return {
      shape: Number(mark.innerRadius) > 0 ? 'doughnut' : 'pie',
      title, groupName: color.name, valueName: theta.name, groups: groups.map(name),
      series: [{ name: theta.name || 'Value', values }], sideways: false, stacked: false, colorful: true
    };
  }

  const shape = mark.type === 'bar' || mark.type === 'line' || mark.type === 'area' ? mark.type : null;
  const x = channel(encoding.x);
  const y = channel(encoding.y);
  if (!shape || !x || !y) return null;
  const sideways = shape === 'bar' && isNumber(x) && isGroup(y);
  const [group, value] = sideways ? [y, x] : [x, y];
  const offset = sideways ? 'yOffset' : 'xOffset';
  if (!isGroup(group) || !isNumber(value) || !only('x', 'y', 'color', offset) || 'stack' in value.raw) return null;
  // A log or cut-down scale would need the axis to match.
  if (isObject(value.raw.scale) && Object.keys(value.raw.scale).some((key) => key !== 'zero' && key !== 'nice')) return null;

  const sizeOf = (g: unknown) => rows.reduce((sum, r) => sum + (r[group.field] === g ? (numberAt(r, value.field) ?? 0) : 0), 0);
  const groups = ordered(rows.map((r) => r[group.field]), group.sort, sizeOf);
  if (!groups || groups.length > MAX_GROUPS) return null;
  const split = color && color.field !== group.field ? color : null;
  if (used.has(offset) && (!split || channel(encoding[offset])?.field !== split.field)) return null;
  const names = split ? ordered(rows.map((r) => r[split.field]), split.sort, () => 0) : [null];
  if (!names || names.length > MAX_SERIES) return null;
  const at = (g: unknown, s: unknown) => rows.filter((r) => r[group.field] === g && (!split || r[split.field] === s));
  // Two rows for one bar would be added up or overlaid, depending on the chart.
  if (groups.some((g) => names.some((s) => at(g, s).length > 1))) return null;
  return {
    shape, title, groupName: group.name, valueName: value.name, groups: groups.map(name),
    series: names.map((s) => ({ name: split ? name(s) : value.name || 'Value', values: groups.map((g) => numberAt(at(g, s)[0], value.field)) })),
    sideways, stacked: Boolean(split) && shape !== 'line' && !used.has(offset), colorful: Boolean(color) && !split
  };
}

/** What the chart shows, in words: PowerPoint's alternative text for it. */
export function chartAlt(chart: Chart): string {
  const kind = { bar: 'Bar chart', line: 'Line chart', area: 'Area chart', pie: 'Pie chart', doughnut: 'Doughnut chart' }[chart.shape];
  const rows = chart.groups.map((g, i) => `${g}: ${chart.series.map((s) => `${chart.series.length > 1 ? `${s.name} ` : ''}${s.values[i] ?? 'no value'}`).join(', ')}`);
  return `${kind}${chart.title ? `, ${chart.title}` : ''}. ${rows.join('; ')}`.slice(0, 1_000);
}

// --- the chart part --------------------------------------------------------------------

const scheme = (name: string) => `<a:solidFill><a:schemeClr val="${name}"/></a:solidFill>`;
/** Series colours in the order they read best: the second accent is often too pale for a big area. */
const ACCENTS = ['accent1', 'accent3', 'accent4', 'accent5', 'accent6', 'accent2'];
const accent = (i: number) => scheme(ACCENTS[i % ACCENTS.length]!);
const NO_LINE = '<a:ln><a:noFill/></a:ln>';
const textStyle = (size: number, color: string, bold = false) => `<a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="${bold ? 1 : 0}">${scheme(color)}</a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p>`;
const titleXml = (text: string, size: number, color: string, bold: boolean, turned = false) =>
  `<c:title><c:tx><c:rich><a:bodyPr${turned ? ' rot="-5400000" vert="horz"' : ''}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}" b="${bold ? 1 : 0}">${scheme(color)}</a:defRPr></a:pPr><a:r><a:rPr lang="en-US" sz="${size}" b="${bold ? 1 : 0}">${scheme(color)}</a:rPr><a:t>${esc(text)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`;

const column = (i: number) => String.fromCharCode(66 + i);

export function chartXml(chart: Chart): string {
  const { groups, series, shape } = chart;
  const round = shape === 'pie' || shape === 'doughnut';
  const count = groups.length;
  // Numbers on the marks while there is room for them; the axis carries them otherwise.
  const labels = !(shape === 'area' || count * series.length > 12);
  const onColor = chart.stacked || shape === 'doughnut';
  const position = shape === 'doughnut' ? '' : `<c:dLblPos val="${shape === 'line' ? 't' : chart.stacked ? 'ctr' : 'outEnd'}"/>`;
  const labelXml = labels
    ? `<c:dLbls><c:spPr><a:noFill/>${NO_LINE}</c:spPr><c:txPr>${textStyle(1400, onColor ? 'bg1' : 'tx1')}</c:txPr>${position}<c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>`
    : '';
  const cat = `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$${count + 1}</c:f><c:strCache><c:ptCount val="${count}"/>${groups.map((g, i) => `<c:pt idx="${i}"><c:v>${esc(g)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:cat>`;
  const ser = series
    .map((s, i) => {
      const look = shape === 'line' ? `<c:spPr><a:ln w="31750" cap="rnd">${accent(i)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="8"/><c:spPr>${accent(i)}${NO_LINE}</c:spPr></c:marker>` : `<c:spPr>${accent(i)}${NO_LINE}</c:spPr>`;
      const points = chart.colorful && shape !== 'line' && shape !== 'area' ? groups.map((_, g) => `<c:dPt><c:idx val="${g}"/>${shape === 'bar' ? '<c:invertIfNegative val="0"/>' : ''}<c:bubble3D val="0"/><c:spPr>${accent(g)}${round ? `<a:ln w="19050">${scheme('bg1')}</a:ln>` : NO_LINE}</c:spPr></c:dPt>`).join('') : '';
      const ref = column(i);
      return (
        `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:strRef><c:f>Sheet1!$${ref}$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${esc(s.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>` +
        `${look}${shape === 'bar' ? '<c:invertIfNegative val="0"/>' : ''}${points}${labelXml}${cat}` +
        `<c:val><c:numRef><c:f>Sheet1!$${ref}$2:$${ref}$${count + 1}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${count}"/>${s.values.map((v, p) => (v === null ? '' : `<c:pt idx="${p}"><c:v>${v}</c:v></c:pt>`)).join('')}</c:numCache></c:numRef></c:val>` +
        `${shape === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`
      );
    })
    .join('');
  const axes = '<c:axId val="111111111"/><c:axId val="222222222"/>';
  const grouping = chart.stacked ? 'stacked' : shape === 'bar' ? 'clustered' : 'standard';
  const plot = {
    bar: `<c:barChart><c:barDir val="${chart.sideways ? 'bar' : 'col'}"/><c:grouping val="${grouping}"/><c:varyColors val="0"/>${ser}<c:gapWidth val="60"/>${chart.stacked ? '<c:overlap val="100"/>' : ''}${axes}</c:barChart>`,
    line: `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${ser}<c:marker val="1"/>${axes}</c:lineChart>`,
    area: `<c:areaChart><c:grouping val="${grouping}"/><c:varyColors val="0"/>${ser}${axes}</c:areaChart>`,
    pie: `<c:pieChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/></c:pieChart>`,
    doughnut: `<c:doughnutChart><c:varyColors val="1"/>${ser}<c:firstSliceAng val="0"/><c:holeSize val="55"/></c:doughnutChart>`
  }[shape];
  const line = `<a:ln w="9525">${scheme('bg2')}</a:ln>`;
  const axisText = `<c:txPr>${textStyle(1400, 'tx2')}</c:txPr>`;
  // Sideways bars read top to bottom, so the groups run backwards and the numbers cross at the far end.
  const axesXml = round
    ? ''
    : `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="${chart.sideways ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${chart.sideways ? 'l' : 'b'}"/>${chart.groupName ? titleXml(chart.groupName, 1400, 'tx2', false, chart.sideways) : ''}<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:spPr>${line}</c:spPr>${axisText}<c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="0"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>` +
      `<c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${chart.sideways ? 'b' : 'l'}"/><c:majorGridlines><c:spPr>${line}</c:spPr></c:majorGridlines>${chart.valueName ? titleXml(chart.valueName, 1400, 'tx2', false, !chart.sideways) : ''}<c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr>${NO_LINE}</c:spPr>${axisText}<c:crossAx val="111111111"/><c:crosses val="${chart.sideways ? 'max' : 'autoZero'}"/><c:crossBetween val="${shape === 'area' ? 'midCat' : 'between'}"/></c:valAx>`;
  const legend = round || series.length > 1 ? `<c:legend><c:legendPos val="${round ? 'r' : 'b'}"/><c:overlay val="0"/><c:txPr>${textStyle(1400, 'tx1')}</c:txPr></c:legend>` : '';
  return (
    `${XML_HEAD}<c:chartSpace xmlns:c="${NS_C}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><c:date1904 val="0"/><c:roundedCorners val="0"/>` +
    `<c:chart>${chart.title ? titleXml(chart.title, 1800, 'tx1', true) : ''}<c:autoTitleDeleted val="${chart.title ? 0 : 1}"/><c:plotArea><c:layout/>${plot}${axesXml}<c:spPr><a:noFill/></c:spPr></c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    `<c:spPr><a:noFill/>${NO_LINE}</c:spPr><c:txPr>${textStyle(1400, 'tx1')}</c:txPr><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`
  );
}

/** The workbook behind a chart: its names down column A, one column of numbers per series. */
export function chartWorkbook(chart: Chart): Uint8Array {
  const word = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${esc(text)}</t></is></c>`;
  const rows = [
    `<row r="1">${word('A1', chart.groupName || ' ')}${chart.series.map((s, i) => word(`${column(i)}1`, s.name)).join('')}</row>`,
    ...chart.groups.map((g, r) => `<row r="${r + 2}">${word(`A${r + 2}`, g)}${chart.series.map((s, i) => (s.values[r] === null ? '' : `<c r="${column(i)}${r + 2}"><v>${s.values[r]}</v></c>`)).join('')}</row>`)
  ];
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const sheet = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  const files: Record<string, string> = {
    '[Content_Types].xml': contentTypesXml({ rels: RELS_TYPE, xml: 'application/xml' }, [
      ['xl/workbook.xml', `${sheet}.sheet.main+xml`],
      ['xl/worksheets/sheet1.xml', `${sheet}.worksheet+xml`]
    ]),
    '_rels/.rels': relsXml([{ id: 'rId1', type: 'officeDocument', target: 'xl/workbook.xml' }]),
    'xl/workbook.xml': `${XML_HEAD}<workbook xmlns="${main}" xmlns:r="${NS_R}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': relsXml([{ id: 'rId1', type: 'worksheet', target: 'worksheets/sheet1.xml' }]),
    'xl/worksheets/sheet1.xml': `${XML_HEAD}<worksheet xmlns="${main}"><sheetData>${rows.join('')}</sheetData></worksheet>`
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])), ZIP_OPTIONS);
}

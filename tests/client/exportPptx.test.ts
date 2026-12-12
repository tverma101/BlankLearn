// @vitest-environment jsdom
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildPptx, picturesNeeded, type PptxDeck } from '../../src/client/exportPptx';
import { writeChart } from '../../src/client/deckChart';
import { readNativeChart } from '../../src/client/pptx/chart';
import { blocksOf, lineRuns, mathRuns } from '../../src/client/pptx/text';
import { LAYOUTS, THEMES, type Slide } from '../../src/client/visuals/artifacts/design';

const slide = (partial: Partial<Slide>): Slide => ({ layout: 'points', title: '', subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '', ...partial });
const BARS = writeChart({ type: 'bar', x: '', y: 'Rate', rows: [{ label: 'Red', value: '92' }, { label: 'Green', value: '' }, { label: 'Blue', value: '88.5' }] });
const DIAGRAM = '```mermaid\ngraph TD\nA[Start] --> B[Grow]\n```';
const chartOf = (spec: object) => readNativeChart(`\`\`\`vega-lite\n${JSON.stringify(spec)}\n\`\`\``);

const deck: PptxDeck = {
  title: 'Cells',
  theme: 'ocean',
  slides: [
    slide({ layout: 'title', title: 'Cells', subtitle: 'The basics' }),
    slide({
      title: 'Parts',
      points: ['**Nucleus** holds DNA', 'See [the diagram](https://example.com/cell?a=1&b=2) and `DNA` in $x^2$ form'],
      body: 'Energy is $\\frac{a}{b}$ here.\n\n| Part | Job |\n|---|---|\n| Wall | Holds **shape** |\n\n```js\nconst a = 1 < 2;\n```',
      notes: 'Point at the diagram first.\n\n1. Then [ask](https://example.com/ask)\n2. Then wait'
    }),
    slide({ layout: 'section', title: 'Inside' }),
    slide({ layout: 'quote', title: 'Words', quote: 'The cell is the basic unit of life.', by: 'A textbook', points: ['Still true'] }),
    slide({ layout: 'big', title: 'Scale', big: '37T', subtitle: 'cells in a body' }),
    slide({ layout: 'split', title: 'Growth', subtitle: 'By colour', points: ['Gets bigger'], visual: BARS }),
    slide({ layout: 'visual', title: 'Path', visual: DIAGRAM })
  ]
};
const PICTURE = { png: new Uint8Array([137, 80, 78, 71]), width: 400, height: 100 };

const open = (bytes: Uint8Array) => new Map(Object.entries(unzipSync(bytes)));
const textIn = (parts: Map<string, Uint8Array>, path: string) => strFromU8(parts.get(path) ?? new Uint8Array());
const xmlIn = (parts: Map<string, Uint8Array>, path: string) => new DOMParser().parseFromString(textIn(parts, path), 'application/xml');
const words = (doc: Document) => [...doc.getElementsByTagName('a:p')].map((p) => [...p.getElementsByTagName('a:t')].map((t) => t.textContent).join('')).filter(Boolean);

/** Every part must be well-formed, described, and reachable: PowerPoint offers to "repair" a file that breaks any of these. */
function checkPackage(bytes: Uint8Array) {
  const parts = open(bytes);
  const types = xmlIn(parts, '[Content_Types].xml');
  const described = new Set([...types.getElementsByTagName('Override')].map((o) => o.getAttribute('PartName')!.slice(1)));
  const extensions = new Set([...types.getElementsByTagName('Default')].map((o) => o.getAttribute('Extension')));
  for (const path of described) expect(parts.has(path), `${path} is described but missing`).toBe(true);
  for (const path of parts.keys()) {
    const ext = path.split('.').pop()!;
    if (path !== '[Content_Types].xml') expect(described.has(path) || (ext !== 'xml' && extensions.has(ext)), `${path} has no type`).toBe(true);
    if (ext !== 'xml' && ext !== 'rels') continue;
    const doc = xmlIn(parts, path);
    expect(doc.getElementsByTagName('parsererror').length, `${path} is not well-formed`).toBe(0);
    if (ext === 'rels') {
      const folder = path.replace(/_rels\/[^/]*$/, '');
      const rels = [...doc.getElementsByTagName('Relationship')];
      expect(new Set(rels.map((r) => r.getAttribute('Id'))).size, `${path} repeats an id`).toBe(rels.length);
      for (const r of rels) if (r.getAttribute('TargetMode') !== 'External') expect(parts.has(new URL(r.getAttribute('Target')!, `http://x/${folder}`).pathname.slice(1)), `${path} → ${r.getAttribute('Target')}`).toBe(true);
    } else if (path.startsWith('ppt/')) {
      // Each r:id used has a relationship behind it, and shapes have ids of their own.
      const rels = parts.has(path.replace(/([^/]+)$/, '_rels/$1.rels')) ? textIn(parts, path.replace(/([^/]+)$/, '_rels/$1.rels')) : '';
      for (const [, id] of textIn(parts, path).matchAll(/r:(?:id|embed)="([^"]+)"/g)) expect(rels, `${path} uses ${id}`).toContain(`Id="${id}"`);
      const ids = [...doc.getElementsByTagName('p:cNvPr')].map((el) => el.getAttribute('id'));
      expect(new Set(ids).size, `${path} repeats a shape id`).toBe(ids.length);
    }
  }
  return parts;
}

describe('buildPptx', () => {
  it('writes a complete file for every layout, theme and kind of content', () => {
    for (const theme of THEMES) checkPackage(buildPptx({ ...deck, theme }, new Map([[6, PICTURE]])).bytes);
    for (const layout of LAYOUTS) checkPackage(buildPptx({ ...deck, slides: [slide({ layout, title: 'T', subtitle: 'S', points: ['P'], body: 'B', quote: 'Q', by: 'Y', big: '9', visual: BARS, notes: 'N' })] }).bytes);
    const { undrawn } = buildPptx(deck, new Map([[6, PICTURE]]));
    expect(undrawn).toBe(0);
  });

  it('puts text in the layout’s placeholders, so PowerPoint’s outline and themes work', () => {
    const parts = open(buildPptx(deck).bytes);
    const parted = (n: number) => [...xmlIn(parts, `ppt/slides/slide${n}.xml`).getElementsByTagName('p:ph')].map((ph) => ph.getAttribute('type') ?? 'content');
    expect(parted(1)).toEqual(['ctrTitle', 'subTitle', 'sldNum']);
    expect(parted(2)).toEqual(['title', 'content', 'sldNum']);
    expect(textIn(parts, 'ppt/slides/_rels/slide3.xml.rels')).toContain('slideLayout3.xml');
    expect(textIn(parts, 'ppt/slideLayouts/slideLayout3.xml')).toContain('name="Section Header"');
    // Colours come from the theme, never fixed on a slide.
    for (const path of parts.keys()) if (path.startsWith('ppt/slides/slide')) expect(textIn(parts, path)).not.toContain('srgbClr');
    expect(textIn(parts, 'ppt/theme/theme1.xml')).toContain('062A3A');
  });

  it('keeps formatting, links, tables, code and notes', () => {
    const parts = open(buildPptx(deck).bytes);
    const doc = xmlIn(parts, 'ppt/slides/slide2.xml');
    expect(words(doc)).toEqual(['Parts', 'Nucleus holds DNA', 'See the diagram and DNA in x2 form', 'Energy is a/b here.', 'Part', 'Job', 'Wall', 'Holds shape', 'const a = 1 < 2;', '2']);
    const runs = [...doc.getElementsByTagName('a:r')];
    const run = (text: string) => runs.find((r) => r.textContent === text)!.getElementsByTagName('a:rPr')[0]!;
    expect(run('Nucleus').getAttribute('b')).toBe('1');
    expect(run('2').getAttribute('baseline')).toBe('30000');
    expect(run('the diagram').getElementsByTagName('a:hlinkClick')).toHaveLength(1);
    expect(textIn(parts, 'ppt/slides/_rels/slide2.xml.rels')).toContain('https://example.com/cell?a=1&amp;b=2');
    expect(doc.getElementsByTagName('a:tr')).toHaveLength(2);
    expect(words(xmlIn(parts, 'ppt/notesSlides/notesSlide2.xml'))).toEqual(['Point at the diagram first.', '1. Then ask', '2. Then wait']);
    expect(parts.has('ppt/notesSlides/notesSlide1.xml')).toBe(false);
  });

  it('makes a simple chart a PowerPoint chart with its numbers in a workbook', () => {
    const parts = open(buildPptx(deck).bytes);
    const chart = xmlIn(parts, 'ppt/charts/chart6.xml');
    expect(chart.getElementsByTagName('c:barChart')).toHaveLength(1);
    expect([...chart.getElementsByTagName('c:v')].map((v) => v.textContent)).toEqual(['Rate', 'Red', 'Green', 'Blue', '92', '88.5']);
    const book = open(parts.get('ppt/embeddings/Microsoft_Excel_Sheet6.xlsx')!);
    expect(textIn(book, 'xl/worksheets/sheet1.xml')).toContain('<c r="B4"><v>88.5</v></c>');
    expect(textIn(parts, 'ppt/slides/slide6.xml')).toContain('Red: 92; Green: no value; Blue: 88.5');
  });

  it('asks for a picture of any other drawing, and names one it wasn’t given', () => {
    expect(picturesNeeded(deck)).toEqual([{ index: 6, visual: DIAGRAM }]);
    const drawn = open(buildPptx(deck, new Map([[6, PICTURE]])).bytes);
    expect([...drawn.get('ppt/media/image7.png')!]).toEqual([...PICTURE.png]);
    const { bytes, undrawn } = buildPptx(deck);
    expect(undrawn).toBe(1);
    const parts = open(bytes);
    expect(words(xmlIn(parts, 'ppt/slides/slide7.xml'))).toEqual(['Path', 'Diagram', '7']);
    expect(words(xmlIn(parts, 'ppt/notesSlides/notesSlide7.xml')).join('\n')).toContain('A[Start] --> B[Grow]');
  });

  it('shows what the slide shows: text its layout hides stays out', () => {
    const { bytes } = buildPptx({ ...deck, slides: [slide({ layout: 'title', title: 'Only this', points: ['Hidden point'], visual: DIAGRAM })] });
    expect(words(xmlIn(open(bytes), 'ppt/slides/slide1.xml'))).toEqual(['Only this', '1']);
  });

  it('sets a full slide smaller so it fits, and a sparse one at the layout’s size', () => {
    const size = (points: string[]) => [...xmlIn(open(buildPptx({ ...deck, slides: [slide({ title: 'T', points })] }).bytes), 'ppt/slides/slide1.xml').getElementsByTagName('a:r')].find((r) => r.textContent?.startsWith('Point'))!.getElementsByTagName('a:rPr')[0]!.getAttribute('sz');
    expect(size(['Point one'])).toBeNull();
    const full = Number(size(Array.from({ length: 8 }, () => `Point ${'and more words '.repeat(12)}`)));
    expect(full).toBeGreaterThanOrEqual(1000);
    expect(full).toBeLessThan(2000);
  });

  it('gives the same bytes for the same deck', () => {
    expect(Buffer.from(buildPptx(deck).bytes).equals(Buffer.from(buildPptx(deck).bytes))).toBe(true);
  });

  it('survives text XML cannot hold', () => {
    const nasty = 'A < B & "C" \u0001\u000b\uFFFE \uD800 end';
    const visual = `\`\`\`vega-lite\n${JSON.stringify({ title: nasty, data: { values: [{ label: nasty, value: 1 }] }, mark: 'bar', encoding: { x: { field: 'label', type: 'nominal' }, y: { field: 'value', type: 'quantitative' } } })}\n\`\`\``;
    const parts = checkPackage(buildPptx({ title: nasty, theme: 'auto', slides: [slide({ layout: 'split', title: nasty, points: [nasty], visual, notes: nasty })] }).bytes);
    expect(words(xmlIn(parts, 'ppt/slides/slide1.xml'))[0]).toMatch(/^A < B & "C"/);
  });
});

describe('readNativeChart', () => {
  const values = [{ d: 'b', k: 'x', n: 1 }, { d: 'a', k: 'x', n: 5 }, { d: 'a', k: 'y', n: 3 }];
  const x = { field: 'd', type: 'nominal' };
  const y = { field: 'n', type: 'quantitative' };

  it('reads groups in the order the slide draws them, and one series per colour', () => {
    expect(chartOf({ data: { values }, mark: 'bar', encoding: { x, y, color: { field: 'k', type: 'nominal' } } })).toMatchObject({ shape: 'bar', groups: ['a', 'b'], stacked: true, series: [{ name: 'x', values: [5, 1] }, { name: 'y', values: [3, null] }] });
    const two = values.slice(0, 2);
    const groups = (sort: unknown) => chartOf({ data: { values: two }, mark: 'line', encoding: { x: { ...x, sort }, y } })?.groups;
    expect(groups(null)).toEqual(['b', 'a']);
    expect(groups('-y')).toEqual(['a', 'b']);
    expect(groups(['b', 'a'])).toEqual(['b', 'a']);
    expect(chartOf({ data: { values: two }, mark: 'bar', encoding: { x: y, y: x } })).toMatchObject({ sideways: true, groupName: 'd', valueName: 'n' });
    expect(chartOf({ data: { values: two }, mark: { type: 'arc', innerRadius: 40 }, encoding: { theta: y, color: x } })).toMatchObject({ shape: 'doughnut', groups: ['a', 'b'] });
  });

  it('leaves a chart PowerPoint would draw differently to a picture', () => {
    const rows = { data: { values: values.slice(0, 2) } };
    for (const spec of [
      { data: { values }, mark: 'bar', encoding: { x, y } }, // two rows for one bar
      { ...rows, mark: 'point', encoding: { x, y } },
      { ...rows, mark: 'line', encoding: { x: { field: 'n', type: 'quantitative' }, y } },
      { ...rows, mark: 'bar', encoding: { x, y: { ...y, aggregate: 'sum' } } },
      { ...rows, mark: 'bar', encoding: { x, y: { ...y, scale: { type: 'log' } } } },
      { ...rows, mark: 'bar', transform: [{ filter: 'datum.n > 2' }], encoding: { x, y } },
      { ...rows, layer: [{ mark: 'bar' }, { mark: 'rule' }], encoding: { x, y } }
    ])
      expect(chartOf(spec), JSON.stringify(spec)).toBeNull();
  });
});

describe('slide text', () => {
  const said = (tex: string) => mathRuns(tex).map((r) => (r.shift ? `${r.shift === 'sup' ? '^' : '_'}[${r.text}]` : r.text)).join('');

  it('writes maths with symbols, fractions and raised and lowered parts', () => {
    expect(said('\\frac{a+b}{2}')).toBe('(a+b)/2');
    expect(said('x^{2} + \\alpha \\leq \\pi')).toBe('x^[2] + α ≤ π');
    expect(said('6CO_2 \\rightarrow C_6H_{12}O_6')).toBe('6CO_[2] → C_[6]H_[12]O_[6]');
    expect(said('\\sqrt{\\frac{1}{2}} \\left( \\int_0^1 x \\, dx \\right)')).toBe('√(1/2) ( ∫_[0]^[1] x dx )');
    expect(said('90^\\circ \\text{ in } \\mathbb{R}')).toBe('90° in R');
    // Never hangs or throws on a formula still being typed.
    for (const odd of ['\\frac{1', '^', '\\', '{{{', '}}}', '\\sqrt', 'a_']) expect(() => mathRuns(odd)).not.toThrow();
  });

  it('reads a point as one line, whatever it starts with', () => {
    expect(lineRuns('1. First **step**')).toEqual([{ text: '1. First ' }, { text: 'step', b: true }]);
    expect(lineRuns('# not a heading').map((r) => r.text).join('')).toBe('# not a heading');
  });

  it('keeps list numbers and nesting in body text', () => {
    expect(blocksOf('3. Three\n   - inner\n4. Four')).toEqual([
      { kind: 'text', paras: [{ runs: [{ text: 'Three' }], level: 0, list: { start: 3 } }, { runs: [{ text: 'inner' }], level: 1, list: 'bullet' }, { runs: [{ text: 'Four' }], level: 0, list: { start: 3 } }] }
    ]);
  });
});

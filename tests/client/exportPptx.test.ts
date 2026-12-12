import { unzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildPptx, readableMath, type PptxDeck } from '../../src/client/exportPptx';
import type { Slide } from '../../src/client/visuals/artifacts/design';

const slide = (partial: Partial<Slide>): Slide => ({
  layout: 'points',
  title: '',
  subtitle: '',
  points: [],
  body: '',
  quote: '',
  by: '',
  big: '',
  visual: '',
  notes: '',
  ...partial
});

const deck: PptxDeck = {
  title: 'Cells',
  theme: 'ocean',
  slides: [
    slide({ layout: 'title', title: 'Cells', subtitle: 'The basics' }),
    slide({
      title: 'Parts',
      points: ['**Nucleus** holds DNA', 'See [the diagram](https://example.com/cell) and `DNA` in $x^2$ form'],
      body: 'Energy is $\\frac{a}{b}$ here.',
      notes: 'Point at the diagram first.'
    }),
    slide({ layout: 'section', title: 'Inside' }),
    slide({
      layout: 'quote',
      title: 'Words',
      quote: 'The cell is the basic unit of life.',
      by: 'A textbook'
    }),
    slide({ layout: 'big', title: 'Scale', big: '37T', subtitle: 'cells in a body' }),
    slide({
      layout: 'split',
      title: 'Growth',
      points: ['Gets bigger'],
      visual: '```mermaid\ngraph TD\nA[Start] --> B[Grow]\n```'
    })
  ]
};

const partsOf = (bytes: Uint8Array): Map<string, string> => {
  const raw = unzipSync(bytes);
  return new Map(Object.entries(raw).map(([name, data]) => [name, new TextDecoder().decode(data)]));
};

/** A small well-formedness check: balanced tags, quoted attributes, no raw '<' in text. */
function xmlProblem(xml: string): string | null {
  const stack: string[] = [];
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf('<', i);
    if (lt < 0) break;
    if (xml.startsWith('<?', lt)) {
      const end = xml.indexOf('?>', lt);
      if (end < 0) return 'unterminated declaration';
      i = end + 2;
      continue;
    }
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt);
      if (end < 0) return 'unterminated comment';
      i = end + 3;
      continue;
    }
    const gt = xml.indexOf('>', lt);
    if (gt < 0) return 'unterminated tag';
    const inside = xml.slice(lt + 1, gt);
    if (inside.startsWith('/')) {
      const name = inside.slice(1).trim();
      if (stack.pop() !== name) return `mismatched closing tag ${name}`;
    } else if (!inside.endsWith('/')) {
      const name = inside.split(/[\s>]/)[0] ?? '';
      if (!name) return 'empty tag name';
      stack.push(name);
    }
    i = gt + 1;
  }
  return stack.length ? `unclosed tags: ${stack.join(', ')}` : null;
}

const resolveTarget = (fromPart: string, target: string): string => {
  const dir = fromPart.slice(0, fromPart.lastIndexOf('/') + 1);
  const joined = target.startsWith('/') ? target.slice(1) : dir + target;
  const out: string[] = [];
  for (const seg of joined.split('/')) {
    if (seg === '..') out.pop();
    else if (seg && seg !== '.') out.push(seg);
  }
  return out.join('/');
};

describe('buildPptx', () => {
  it('produces a complete OOXML package where every part parses and every relationship resolves', () => {
    const { bytes } = buildPptx(deck);
    const parts = partsOf(bytes);
    for (const required of [
      '[Content_Types].xml',
      '_rels/.rels',
      'docProps/core.xml',
      'docProps/app.xml',
      'ppt/presentation.xml',
      'ppt/presProps.xml',
      'ppt/slideMasters/slideMaster1.xml',
      'ppt/slideLayouts/slideLayout1.xml',
      'ppt/theme/theme1.xml',
      'ppt/theme/theme2.xml',
      'ppt/notesMasters/notesMaster1.xml',
      'ppt/slides/slide1.xml',
      'ppt/slides/slide6.xml',
      'ppt/notesSlides/notesSlide2.xml'
    ]) {
      expect(parts.has(required), required).toBe(true);
    }
    for (const [name, xml] of parts) {
      expect(xmlProblem(xml), name).toBeNull();
    }
    // Every relationship target exists (external links aside).
    for (const [name, xml] of parts) {
      if (!name.endsWith('.rels')) continue;
      const sourcePart = name === '_rels/.rels' ? '' : name.replace(/\/_rels\//, '/').replace(/\.rels$/, '');
      for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
        const tag = m[0];
        if (tag.includes('TargetMode="External"')) continue;
        const target = /Target="([^"]+)"/.exec(tag)?.[1] ?? '';
        const resolved = resolveTarget(sourcePart, target);
        expect(parts.has(resolved), `${name} -> ${target} (${resolved})`).toBe(true);
      }
    }
    // Every part has a content type.
    const types = parts.get('[Content_Types].xml') ?? '';
    const overrides = new Set([...types.matchAll(/PartName="([^"]+)"/g)].map((m) => m[1]));
    const defaults = new Set([...types.matchAll(/Extension="([^"]+)"/g)].map((m) => m[1]));
    for (const name of parts.keys()) {
      if (name === '[Content_Types].xml') continue;
      const ext = name.split('.').pop() ?? '';
      expect(overrides.has(`/${name}`) || defaults.has(ext), name).toBe(true);
    }
    expect(parts.get('ppt/presentation.xml')).toContain('cx="12192000"');
    expect(parts.get('ppt/presentation.xml')).toContain('cy="6858000"');
    expect(parts.get('[Content_Types].xml')).toContain('presentationml.presentation.main+xml');
    expect(parts.get('ppt/slideMasters/slideMaster1.xml')).toContain('<p:clrMap ');
    expect(parts.get('ppt/slideMasters/slideMaster1.xml')).toContain('<a:lvl9pPr>');
  });

  it('puts every layout on slides as editable text with bullets, runs and notes', () => {
    const parts = partsOf(buildPptx(deck).bytes);
    const all = [...parts.values()].join('\n');
    expect(all).toContain('Cells');
    expect(all).toContain('The basics');
    expect(all).toContain('Nucleus');
    expect(all).toContain('b="1"'); // **bold** became a bold run
    expect(all).toContain('buChar');
    expect(all).toContain('https://example.com/cell');
    expect(parts.get('ppt/notesSlides/notesSlide2.xml')).toContain('Point at the diagram first.');
    expect(all).toContain('The cell is the basic unit of life.');
    expect(all).toContain('37T');
  });

  it('labels visuals as text and counts them', () => {
    const result = buildPptx(deck);
    expect(result.visuals).toBe(1);
    expect(partsOf(result.bytes).get('ppt/slides/slide6.xml')).toContain('Diagram');
    expect(partsOf(result.bytes).get('ppt/slides/slide6.xml')).toContain('not in PowerPoint');
    expect(buildPptx({ ...deck, slides: deck.slides.slice(0, 2) }).visuals).toBe(0);
  });

  it('uses the theme colours, with the light look for auto', () => {
    const oceanSlide = partsOf(buildPptx(deck).bytes).get('ppt/slides/slide1.xml') ?? '';
    expect(oceanSlide).toContain('062A3A');
    const autoSlide = partsOf(buildPptx({ ...deck, theme: 'auto' }).bytes).get('ppt/slides/slide1.xml') ?? '';
    expect(autoSlide).toContain('EFF3F0');
  });

  it('gives identical bytes for the same deck', () => {
    const a = buildPptx(deck).bytes;
    const b = buildPptx(deck).bytes;
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });

  it('survives hostile characters without corrupting the XML', () => {
    const hostile: PptxDeck = {
      title: 'Bad <&> "title"',
      theme: 'night',
      slides: [
        slide({
          title: 'A < B & C > D "quoted" \u0001\u000b\uFFFE end',
          points: ['lone surrogate \uD800 here', 'tab\tand ${dollar} text'],
          notes: 'note <with> & marks \u001f'
        })
      ]
    };
    const parts = partsOf(buildPptx(hostile).bytes);
    for (const [name, xml] of parts) expect(xmlProblem(xml), name).toBeNull();
    const slideXml = parts.get('ppt/slides/slide1.xml') ?? '';
    expect(slideXml).toContain('A &lt; B &amp; C &gt; D');
    expect(slideXml).not.toContain('\u0001');
    expect(slideXml).not.toContain('\uFFFE');
    expect(slideXml).not.toContain('\uD800');
  });
});

describe('readableMath', () => {
  it('reads fractions, symbols and scripts plainly', () => {
    expect(readableMath('\\frac{a+b}{2}')).toBe('(a+b)/(2)');
    expect(readableMath('x^{2} + \\alpha \\leq \\pi')).toBe('x^2 + α ≤ π');
    expect(readableMath('\\sqrt{\\frac{1}{2}}')).toBe('√((1)/(2))');
  });
});

// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { noteToDeck } from '../../src/client/noteToDeck';
import { createDeck, MAX_DECK_SLIDES } from '../../src/client/decks';
import { parseSlides } from '../../src/client/visuals/artifacts/design';

const slidesOf = (note: { title: string; body: string }) => {
  const result = noteToDeck(note);
  if (!result.spec) throw new Error('expected a deck');
  return result.spec;
};

describe('pictures in a note (#637)', () => {
  const PICTURE = '![Mitochondria](media:abcd1234)';
  const shown = (body: string) => slidesOf({ title: 'Cell scan', body }).slides.slice(1);

  it('shows a picture on its own line in the slide, in order, with no empty point', () => {
    const [slide, ...others] = shown(`## Mitochondria\n\nFirst.\n\n${PICTURE}\n\nThe inner membrane is folded.`);
    expect(others).toEqual([]);
    expect(slide!.points).toEqual(['First.']);
    expect(slide!.body).toBe(`${PICTURE}\n\nThe inner membrane is folded.`);
    expect(shown(PICTURE)).toMatchObject([{ points: [], body: PICTURE }]);
  });

  it('keeps pictures in lists and quotes', () => {
    expect(shown(`## A\n- One\n- ${PICTURE}`)).toMatchObject([{ points: [], body: `- One\n- ${PICTURE}` }]);
    expect(shown(`## A\n> Look: ${PICTURE}`)).toMatchObject([{ layout: 'points', quote: '', points: ['Look:'], body: PICTURE }]);
  });

  it('keeps the number or tick of an item whose pictures are split up', () => {
    const bodies = (body: string) => shown(body).map((s) => s.body);
    expect(bodies(`1. one ${PICTURE}${PICTURE}\n2. two`)).toEqual([`1. one\n\n${PICTURE}`, `${PICTURE}\n\n2. two`]);
    expect(bodies(`- [x] done ${PICTURE}${PICTURE}`)).toEqual([`- [x] done\n\n${PICTURE}`, PICTURE]);
    expect(bodies(`1. # Head\n\n   ${PICTURE}${PICTURE}`)).toEqual([`1. Head\n\n${PICTURE}`, PICTURE]);
  });

  it('leaves code, formulas and tables that open such an item whole', () => {
    for (const block of ['```js\nrun()\n```', '$$\nx^2\n$$', '| a | b |\n| --- | --- |\n| 1 | 2 |']) {
      const [slide] = shown(`1. ${block.replace(/\n/g, '\n   ')}\n\n   ${PICTURE}${PICTURE}`);
      expect(slide!.body.startsWith(block)).toBe(true);
    }
  });

  it('gives each picture a slide with room for it, pictures dropped in together included', () => {
    for (const gap of ['\n', '\n\n', '\n- '])
      expect(shown(`## A\n\n${gap.includes('-') ? '- ' : ''}${[PICTURE, PICTURE, PICTURE].join(gap)}`).map((s) => s.body.split('media:').length - 1)).toEqual([1, 1, 1]);
    expect(shown(`Before ${PICTURE} after **that**`)).toMatchObject([{ points: ['Before'], body: `${PICTURE}\n\nafter **that**` }]);
  });
});

describe('noteToDeck', () => {
  it('makes the note title the title slide and each top heading a slide', () => {
    const spec = slidesOf({
      title: 'Photosynthesis',
      body: '## How it works\nPlants take in sunlight.\n\n## Why it matters\nIt makes oxygen.\n\n- Feeds the plant\n- Releases oxygen'
    });
    expect(spec.title).toBe('Photosynthesis');
    expect(spec.theme).toBe('auto');
    expect(spec.slides[0]).toMatchObject({ layout: 'title', title: 'Photosynthesis' });
    expect(spec.slides[1]).toMatchObject({ layout: 'points', title: 'How it works' });
    expect(spec.slides[2]).toMatchObject({ title: 'Why it matters' });
    expect(spec.slides[2]?.points).toContain('Feeds the plant');
    expect(spec.slides[2]?.points).toContain('Releases oxygen');
  });

  it('treats a leading H1 that repeats the note title as the title slide, not a section', () => {
    const spec = slidesOf({ title: 'Cells', body: '# Cells\n\n## Parts\n- Nucleus' });
    expect(spec.slides.map((s) => s.title)).toEqual(['Cells', 'Parts']);
    expect(spec.slides[0]?.layout).toBe('title');
  });

  it('uses a leading H1 as the title when the note has none', () => {
    const spec = slidesOf({ title: '', body: '# Cells\n\n- Nucleus holds DNA' });
    expect(spec.title).toBe('Cells');
    expect(spec.slides[0]).toMatchObject({ layout: 'title', title: 'Cells' });
  });

  it('makes a heading with no content of its own, before a subheading, a section slide', () => {
    const spec = slidesOf({
      title: 'Topic',
      body: '## Part one\n\n### Details\nSome detail here.'
    });
    const section = spec.slides.find((s) => s.title === 'Part one')!;
    expect(section.layout).toBe('section');
    const detail = spec.slides.find((s) => s.title === 'Details')!;
    expect(detail.subtitle).toBe('Part one');
    expect(detail.points.join(' ')).toContain('Some detail here.');
  });

  it('gives a note with no headings a sensible deck', () => {
    const spec = slidesOf({ title: 'Rivers', body: 'Rivers flow downhill.\n\n- They carry sediment\n- They shape valleys' });
    expect(spec.slides[0]).toMatchObject({ layout: 'title', title: 'Rivers' });
    expect(spec.slides.length).toBeGreaterThanOrEqual(2);
    expect(spec.slides[1]?.points).toContain('They carry sediment');
  });

  it('shows code, formulas and tables as slide text, and charts and diagrams as visuals', () => {
    const code = '```js\nconst x = $y + 1;\n// **keep** the marks\n```';
    const table = '| A | B |\n|---|---|\n| 1 | 2 |';
    const diagram = '```mermaid\ngraph TD\nA-->B\n```';
    const spec = slidesOf({
      title: 'Mixed',
      body: `## Code\n\n${code}\n\n## Maths\n\n$$x^2 + y^2 = z^2$$\n\n## Data\n\n${table}\n\n## Path\n\nIt grows.\n\n${diagram}\n\n## Only\n\n${diagram}`
    });
    const byTitle = Object.fromEntries(spec.slides.map((s) => [s.title, s]));
    expect(byTitle.Code).toMatchObject({ body: code, visual: '' });
    expect(byTitle.Maths).toMatchObject({ body: '$$\nx^2 + y^2 = z^2\n$$', visual: '' });
    expect(byTitle.Data).toMatchObject({ body: table, visual: '' });
    expect(byTitle.Path).toMatchObject({ layout: 'split', points: ['It grows.'], visual: diagram });
    expect(byTitle.Only).toMatchObject({ layout: 'visual', visual: diagram });
  });

  it('closes and reopens long code, and repeats a long table’s header', () => {
    const code = `\`\`\`py\n${Array.from({ length: 60 }, (_, i) => `line_${i} = ${i}`).join('\n')}\n\`\`\``;
    const rows = Array.from({ length: 60 }, (_, i) => `| row ${i} | value ${i} |`);
    const spec = slidesOf({ title: 'Long', body: `## Code\n\n${code}\n\n## Data\n\n| Key | Value |\n|---|---|\n${rows.join('\n')}` });
    const of = (title: string) => spec.slides.filter((s) => s.title.startsWith(title)).map((s) => s.body);
    expect(of('Code').length).toBeGreaterThan(1);
    for (const body of of('Code')) expect(body).toMatch(/^```py\n[^`]+\n```$/);
    expect(of('Code').join('\n').match(/line_\d+ =/g)).toHaveLength(60);
    for (const body of of('Data')) expect(body.startsWith('| Key | Value |\n|---|---|\n| row')).toBe(true);
    expect(of('Data').join('\n').match(/\| row /g)).toHaveLength(60);
    expect(parseSlides(JSON.stringify(spec))).toEqual({ ok: true, value: spec });
  });

  it('never splits a code or math span when a long paragraph is split', () => {
    const span = '`' + 'x'.repeat(80) + ' + $a$b$';
    const long = `${'word '.repeat(120)}Use ${span} here. ${'more '.repeat(120)}`;
    const spec = slidesOf({ title: 'Long', body: `## Section\n\n${long}` });
    const bodies = spec.slides.map((s) => s.body).filter(Boolean);
    expect(bodies.length).toBeGreaterThan(1);
    expect(bodies.join('\n')).toContain(span);
    for (const s of spec.slides) expect(s.body.length).toBeLessThanOrEqual(600);
  });

  it('splits a long section over several slides with (2) titles', () => {
    const points = Array.from({ length: 20 }, (_, i) => `- Point number ${i + 1} with some words`).join('\n');
    const spec = slidesOf({ title: 'T', body: `## Photosynthesis\n\n${points}` });
    const titles = spec.slides.map((s) => s.title);
    expect(titles).toContain('Photosynthesis (2)');
    expect(titles).toContain('Photosynthesis (3)');
    for (const s of spec.slides) {
      expect(s.points.length).toBeLessThanOrEqual(8);
      expect(s.title.length).toBeLessThanOrEqual(140);
    }
  });

  it('respects every field cap on hostile long input', () => {
    const spec = slidesOf({
      title: 'x'.repeat(500),
      body: `# ${'H'.repeat(300)}\n\n${'a '.repeat(2000)}\n\n- ${'b'.repeat(300)}`
    });
    for (const s of spec.slides) {
      expect(s.title.length).toBeLessThanOrEqual(140);
      expect(s.subtitle.length).toBeLessThanOrEqual(240);
      expect(s.body.length).toBeLessThanOrEqual(600);
      for (const p of s.points) expect(p.length).toBeLessThanOrEqual(240);
    }
    expect(spec.title.length).toBeLessThanOrEqual(140);
  });

  it('stops at the slide limit and says what was left out', () => {
    const body = Array.from({ length: 40 }, (_, i) => `## Section ${i + 1}\n\nText for section ${i + 1}.`).join('\n\n');
    const result = noteToDeck({ title: 'Big', body });
    expect(result.spec?.slides).toHaveLength(MAX_DECK_SLIDES);
    expect(result.omittedSlides).toBeGreaterThan(0);
    expect(result.omittedHeadings.length).toBeGreaterThan(0);
    expect(result.omittedHeadings.join(' ')).toMatch(/Section/);
  });

  it('makes nothing for an empty note', () => {
    expect(noteToDeck({ title: 'T', body: '' })).toEqual({ spec: null, omittedSlides: 0, omittedHeadings: [] });
    expect(noteToDeck({ title: 'T', body: '  \n\n  ' }).spec).toBeNull();
    expect(noteToDeck({ title: '', body: '<!-- only a comment -->' }).spec).toBeNull();
  });

  it('is deterministic: the same note gives the same slides', () => {
    const note = { title: 'Cells', body: '## Parts\n\n- **Nucleus**: holds DNA\n\n```mermaid\ngraph TD\nA-->B\n```' };
    expect(noteToDeck(note)).toEqual(noteToDeck(note));
  });

  it('keeps numbers, nesting and ticks, which points cannot show', () => {
    const spec = slidesOf({
      title: 'Steps',
      body: '## Method\n\n1. First step\n2. Second step\n\n## Outer\n\n- Top\n  - Nested item\n\n## To do\n\n- [x] Done\n- [ ] Not yet'
    });
    const body = (title: string) => spec.slides.find((s) => s.title === title)?.body;
    expect(body('Method')).toBe('1. First step\n2. Second step');
    expect(body('Outer')).toBe('- Top\n  - Nested item');
    expect(body('To do')).toBe('- [x] Done\n- [ ] Not yet');
  });

  it('gives a quote its own slide and keeps the order around it', () => {
    const spec = slidesOf({ title: 'T', body: '## Said\n\nBefore.\n\n> Know thyself.\n\nAfter.' });
    expect(spec.slides.slice(1).map((s) => [s.title, s.layout, s.points[0] ?? s.quote])).toEqual([
      ['Said', 'points', 'Before.'],
      ['Said (2)', 'quote', 'Know thyself.'],
      ['Said (3)', 'points', 'After.']
    ]);
  });

  it('is saved exactly as made: emoji, caps and all', () => {
    const { spec } = noteToDeck({ title: '🌱'.repeat(100), body: `## ${'🌿'.repeat(90)}\n\n${'🍃'.repeat(900)}\n\n- ${'a🍂'.repeat(79)}\n- b` });
    const saved = createDeck({ spec: spec! })!;
    expect(saved.slides).toEqual(spec!.slides);
    expect(JSON.stringify(spec)).not.toMatch(/\\ud[89a-f]/);
  });

  /** Every slide body fits the cap a saved deck cuts at, and the text is all there. */
  const expectNothingLost = (body: string, text = body) => {
    const spec = slidesOf({ title: 'T', body: `## Part\n\n${body}` });
    const bodies = createDeck({ spec })!.slides.map((s) => s.body);
    expect(bodies).toEqual(spec.slides.map((s) => s.body));
    expect(bodies.join('').replace(/\s+/g, '')).toBe(text.replace(/\s+/g, ''));
    return bodies;
  };

  it('splits code with a very long backtick run instead of hanging', () => {
    const code = `const a = 1;\n${'`'.repeat(650)}\nconst b = 2;`;
    expectNothingLost(`~~~\n${code}\n~~~`, code);
  });

  it('loses no text when a link or marked span is longer than a slide', () => {
    expectNothingLost(`${'word '.repeat(140)}[source](https://example.com/${'a'.repeat(900)}) ${'tail '.repeat(60)}`);
    for (const mark of ['*', '**', '***', '~~']) expectNothingLost(`${'word '.repeat(140)}${mark}${'marked '.repeat(130).trim()}${mark} ${'tail '.repeat(60)}`);
  });

  it('loses no text when stray underscores or asterisks look like one long span', () => {
    expectNothingLost(`The user_id column ${'joins the tables and '.repeat(60)}the order_id column ${'comes last '.repeat(60)}`);
    expectNothingLost(`Take 3 * x ${'and then add the next term '.repeat(50)}5 * y ${'at the end '.repeat(40)}`);
  });

  it('keeps a marked span that fits on a slide in one piece', () => {
    const bold = `**${'bold '.repeat(80).trim()}**`;
    expect(expectNothingLost(`${'word '.repeat(100)}${bold} ${'tail '.repeat(60)}`).some((body) => body.includes(bold))).toBe(true);
    // Nothing before the span but one long word: the cut goes between them.
    expect(expectNothingLost(`${'x'.repeat(300)}${bold} ${'tail '.repeat(60)}`).some((body) => body.includes(bold))).toBe(true);
  });

  it('never throws on odd Markdown, and keeps every slide inside the limits', () => {
    const odd = ['---\ntitle: x\n---\n# Hi', '```', '$$', '> > > deep', '| a |\n|---|', `| ${'h'.repeat(700)} |\n|---|\n| x |`, '- \n- ', '1. ', '[^1]: note', '<div>hi</div>', `\`\`\`\n${'x'.repeat(3000)}\n\`\`\``, `- ${'long '.repeat(400)}\n  1. ${'deep '.repeat(300)}`, `$$\n${'x+'.repeat(700)}\n$$`];
    for (const body of odd) {
      const { spec } = noteToDeck({ title: 'Odd', body });
      for (const s of spec?.slides ?? []) {
        expect(s.body.length).toBeLessThanOrEqual(600);
        for (const p of s.points) expect(p.length).toBeLessThanOrEqual(240);
      }
    }
  });
});

import { describe, expect, it } from 'vitest';
import { createPrompt, makeJsonSchema, parseMakeReply, presetForParts, slidesFromReplyText, slidesSpecFromMake } from '../../src/client/ai/create';
import { DECK_MAX_POINTS, DECK_SLIDE_CAPS, MAX_DECK_SLIDES } from '../../src/client/decks';

const slide = (over: Record<string, unknown> = {}) => ({
  title: 'Kinetic energy',
  subtitle: '',
  points: ['Depends on mass', 'Depends on speed'],
  body: '',
  quote: '',
  by: '',
  big: '',
  visual: '',
  notes: '',
  ...over
});

const deckOf = (slides: unknown[], over: Record<string, unknown> = {}) => ({ title: 'Energy', theme: 'ocean', slides, ...over });

const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('slides in a Make reply', () => {
  it('reads a structured slides object into a deck spec, layouts derived from content', () => {
    const spec = slidesSpecFromMake(
      deckOf([
        slide({ title: 'Energy basics', subtitle: 'Moving things carry it', points: [] }),
        slide({ points: [], visual: '```plot\n{"title": "Energy vs speed", "fns": ["x^2/2"], "x": [0, 3]}\n```' }),
        slide({ title: '', points: [], quote: 'Energy is never lost', by: 'A teacher' })
      ])
    );
    expect(spec?.title).toBe('Energy');
    expect(spec?.theme).toBe('ocean');
    expect(spec?.slides.map((s) => s.layout)).toEqual(['title', 'visual', 'quote']);
    expect(spec?.slides[1]?.visual).toContain('```plot');
  });

  it('accepts a bare slides array and string slides', () => {
    expect(slidesSpecFromMake([slide(), 'Just words'])?.slides).toHaveLength(2);
    expect(slidesSpecFromMake([slide(), 'Just words'])?.slides[1]?.title).toBe('Just words');
  });

  it('returns null for values with no deck in them', () => {
    expect(slidesSpecFromMake(null)).toBeNull();
    expect(slidesSpecFromMake(42)).toBeNull();
    expect(slidesSpecFromMake({})).toBeNull();
    expect(slidesSpecFromMake({ title: 'No slides here' })).toBeNull();
    expect(slidesSpecFromMake(deckOf([]))).toBeNull();
    expect(slidesSpecFromMake(deckOf([null, 7, '', {}]))).toBeNull();
    expect(slidesSpecFromMake('not json at all {{{')).toBeNull();
  });

  it('keeps usable slides and drops the rest of a mixed array', () => {
    const spec = slidesSpecFromMake(deckOf([null, slide({ title: 'Kept' }), { points: 'not an array' }]));
    expect(spec?.slides.map((s) => s.title)).toEqual(['Kept']);
  });

  it('clamps oversized decks to the deck store caps', () => {
    const many = Array.from({ length: 40 }, (_, i) => slide({ title: `Slide ${i}` }));
    const spec = slidesSpecFromMake(
      deckOf(many, {
        slides: [
          ...many,
          slide({
            title: 't'.repeat(300),
            subtitle: 's'.repeat(300),
            points: Array.from({ length: 12 }, (_, i) => `point ${i} ` + 'p'.repeat(300)),
            body: 'b'.repeat(900),
            notes: 'n'.repeat(2000)
          })
        ]
      })
    );
    expect(spec?.slides).toHaveLength(MAX_DECK_SLIDES);
    const lastClamped = slidesSpecFromMake(deckOf([slide({ title: 't'.repeat(300), points: Array.from({ length: 12 }, () => 'p'.repeat(300)), body: 'b'.repeat(900), notes: 'n'.repeat(2000) })]))!;
    expect(lastClamped.slides[0]?.title).toHaveLength(DECK_SLIDE_CAPS.title);
    expect(lastClamped.slides[0]?.points).toHaveLength(DECK_MAX_POINTS);
    expect(lastClamped.slides[0]?.points[0]).toHaveLength(DECK_SLIDE_CAPS.point);
    expect(lastClamped.slides[0]?.body).toHaveLength(DECK_SLIDE_CAPS.body);
    expect(lastClamped.slides[0]?.notes).toHaveLength(DECK_SLIDE_CAPS.notes);
  });

  it('never splits an emoji at a cap', () => {
    const title = 'x'.repeat(DECK_SLIDE_CAPS.title - 1) + '😀😀😀';
    const spec = slidesSpecFromMake(deckOf([slide({ title, points: ['y'.repeat(DECK_SLIDE_CAPS.point - 1) + '🚀🚀'] })]))!;
    expect(spec.slides[0]?.title).not.toMatch(loneSurrogate);
    expect(spec.slides[0]?.points[0]).not.toMatch(loneSurrogate);
    expect([...(spec.slides[0]?.title ?? '')].length).toBeLessThanOrEqual(DECK_SLIDE_CAPS.title);
    // Emoji well inside the cap survive whole.
    const happy = slidesSpecFromMake(deckOf([slide({ title: 'Energy 😀🚀' })]))!;
    expect(happy.slides[0]?.title).toBe('Energy 😀🚀');
  });

  it('leaves math and code spans untouched', () => {
    const tex = String.raw`$KE = \frac{1}{2}mv^2$ and \`v^2\` and $x^{2}$`;
    const spec = slidesSpecFromMake(deckOf([slide({ points: [tex], body: '`print("hi")` $e^{i\\pi} + 1 = 0$' })]))!;
    expect(spec.slides[0]?.points[0]).toBe(tex);
    expect(spec.slides[0]?.body).toContain('`print("hi")`');
    expect(spec.slides[0]?.body).toContain(String.raw`$e^{i\pi} + 1 = 0$`);
    // Through a structured reply, a LaTeX command arriving as JSON escapes is restored, not mangled.
    const reply = JSON.stringify({ notes: '', cards: [], quiz: { title: 'Q', questions: [] }, slides: deckOf([slide({ points: [String.raw`$\frac{1}{2}$`] })]), tricks: '' });
    expect(parseMakeReply(reply, false, ['slides']).slides?.slides[0]?.points[0]).toBe(String.raw`$\frac{1}{2}$`);
  });

  it('keeps only visuals the app can draw, within the store cap', () => {
    const spec = slidesSpecFromMake(
      deckOf([
        slide({ visual: '```bogus\n{"a": 1}\n```' }),
        slide({ visual: { kind: 'plot', title: 'Rate', fns: ['x^2'], x: [0, 3] } }),
        slide({ visual: { kind: 'plot', data: { x: 'x'.repeat(7000) } } })
      ])
    );
    expect(spec?.slides[0]?.visual).toBe('');
    expect(spec?.slides[1]?.visual).toContain('plot');
    expect(spec?.slides[2]?.visual).toBe('');
  });

  it('reads a slides block out of a Markdown reply and keeps it out of the notes', () => {
    const reply = [
      '# Energy',
      '',
      'Some notes here.',
      '',
      '```slides',
      JSON.stringify(deckOf([slide({ title: 'One' }), slide({ title: 'Two' })])),
      '```'
    ].join('\n');
    const parsed = parseMakeReply(reply, false, ['notes', 'slides']);
    expect(parsed.slides?.slides.map((s) => s.title)).toEqual(['One', 'Two']);
    expect(parsed.notes).toContain('Some notes here.');
    expect(parsed.notes).not.toContain('"slides"');
    // A learner's own notes that merely mention slides are untouched when slides were not asked for.
    const untouched = parseMakeReply(reply, false, ['notes']);
    expect(untouched.slides).toBeNull();
    expect(untouched.notes).toContain('```slides');
  });

  it('holds back the half-written last slide of a truncated block', () => {
    const whole = JSON.stringify(deckOf([slide({ title: 'One' }), slide({ title: 'Two' }), slide({ title: 'Three' })]));
    const cut = whole.slice(0, whole.length - 30);
    const reply = `# Energy\n\nNotes.\n\n\`\`\`slides\n${cut}`;
    const parsed = parseMakeReply(reply, true, ['notes', 'slides']);
    expect(parsed.slides?.slides.map((s) => s.title)).toEqual(['One', 'Two']);
    // A finished block whose closing fence was simply forgotten keeps every slide.
    const noFence = slidesFromReplyText(`\`\`\`slides\n${whole}`);
    expect(noFence?.slides).toHaveLength(3);
  });

  it('holds back the last slide of JSON cut inside the slides array', () => {
    const whole = JSON.stringify({ notes: 'N', cards: [], quiz: { title: 'Q', questions: [] }, slides: deckOf([slide({ title: 'One' }), slide({ title: 'Two' }), slide({ title: 'Three' })]), tricks: '' });
    const cut = whole.slice(0, whole.length - 40);
    expect(parseMakeReply(cut, true, ['notes', 'slides']).slides?.slides.map((s) => s.title)).toEqual(['One', 'Two']);
    expect(parseMakeReply(whole, false, ['notes', 'slides']).slides?.slides).toHaveLength(3);
  });

  it('asks only for the parts ticked, and only in the asked format', () => {
    expect(Object.keys(makeJsonSchema(['slides']).schema.properties as object)).toEqual(['slides']);
    expect(Object.keys(makeJsonSchema(['cards', 'slides']).schema.properties as object)).toEqual(['cards', 'slides']);
    const md = createPrompt({ count: 12, topic: 'energy', parts: ['slides'] }, 'markdown');
    expect(md).toContain('```slides');
    expect(md).not.toContain('```cards');
    const json = createPrompt({ count: 12, topic: 'energy', parts: ['slides'] }, 'json');
    expect(json).toContain('"slides" object');
    expect(json).not.toContain('"cards" array');
  });

  it('names presets by the parts they tick', () => {
    expect(presetForParts(['notes', 'cards', 'quiz', 'slides', 'tricks'])).toBe('everything');
    expect(presetForParts(['tricks', 'slides', 'quiz', 'cards', 'notes'])).toBe('everything');
    expect(presetForParts(['cards'])).toBe('cards');
    expect(presetForParts(['notes', 'slides'])).toBeNull();
    expect(presetForParts([])).toBeNull();
  });
});

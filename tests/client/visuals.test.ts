import { describe, expect, it } from 'vitest';
import { systemPrompt, VISUALS_PROMPT } from '../../src/client/ai/chat';
import type { SetProgress } from '../../src/client/studyStore';
import { parseExpression } from '../../src/client/visuals/plotExpr';
import { autoYRange, checkVegaLite, fenceClosed, parsePlot, parseStats, tableOf, visualKind } from '../../src/client/visuals/specs';
import { activity, forecast, mastery } from '../../src/client/visuals/stats';

const evalAt = (expr: string, x: number) => {
  const parsed = parseExpression(expr);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.fn(x);
};

describe('plot expressions', () => {
  it('reads what people write on paper', () => {
    expect(evalAt('2x + 1', 3)).toBe(7);
    expect(evalAt('x^2', -3)).toBe(9);
    expect(evalAt('-x^2', 3)).toBe(-9);
    expect(evalAt('2^3^2', 0)).toBe(512);
    expect(evalAt('x(x+1)', 2)).toBe(6);
    expect(evalAt('3 sin(x)', Math.PI / 2)).toBeCloseTo(3);
    expect(evalAt('sinx', Math.PI / 2)).toBeCloseTo(1);
    expect(evalAt('2pix', 1)).toBeCloseTo(2 * Math.PI);
    expect(evalAt('|x - 4|', 1)).toBe(3);
    expect(evalAt('y = x² − 1', 2)).toBe(3);
    expect(evalAt('f(x) = √x', 9)).toBe(3);
    expect(evalAt('ln(e)', 0)).toBeCloseTo(1);
    expect(evalAt('log(100)', 0)).toBeCloseTo(2);
    expect(evalAt('max(x, 2, -1)', 1)).toBe(2);
    expect(evalAt('1/x', 0)).toBe(Infinity);
  });

  it('refuses anything that is not arithmetic on x', () => {
    for (const bad of ['alert(1)', 'constructor', 'x;1', 'y + 1', 'sin(', 'pow(2)', '__proto__', 'x.constructor', '`x`']) {
      expect(parseExpression(bad).ok, bad).toBe(false);
    }
    expect(parseExpression('x+'.repeat(150)).ok).toBe(false);
  });
});

describe('plot blocks', () => {
  it('takes JSON with constant ranges and labelled functions', () => {
    const spec = parsePlot('{"title":"Waves","x":["-2pi","2pi"],"fns":["sin(x)",{"fn":"cos(x)","label":"slope"}],"points":[[0,0,"origin"]]}');
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    expect(spec.value.title).toBe('Waves');
    expect(spec.value.x[1]).toBeCloseTo(2 * Math.PI);
    expect(spec.value.fns.map((f) => f.label)).toEqual(['y = sin(x)', 'slope']);
    expect(spec.value.points).toEqual([{ x: 0, y: 0, label: 'origin' }]);
  });

  it('takes one function per line', () => {
    const spec = parsePlot('title: Parabola\nx: -3..3\ny = x^2');
    expect(spec.ok && spec.value.x).toEqual([-3, 3]);
    expect(spec.ok && spec.value.fns).toHaveLength(1);
  });

  it('explains what is wrong', () => {
    expect(parsePlot('{"fns":[]}')).toEqual({ ok: false, error: 'Name at least one function, like "sin(x)"' });
    expect(parsePlot('{"x":[5,1],"fns":["x"]}')).toEqual({ ok: false, error: 'The x range must go from low to high' });
    const bad = parsePlot('{"fns":["fetch(x)"]}');
    expect(bad.ok).toBe(false);
  });

  it('picks a y range that ignores an asymptote', () => {
    const spec = parsePlot('{"x":[-3,3],"fns":["tan(x)"]}');
    if (!spec.ok) throw new Error(spec.error);
    const [lo, hi] = autoYRange(spec.value);
    expect(hi - lo).toBeLessThan(100);
  });
});

describe('vega-lite blocks', () => {
  const bar = { title: 'Alkanes', data: { values: [{ a: 'x', b: 1 }] }, mark: 'bar', encoding: { x: { field: 'a' } } };

  it('accepts inline data, keeps the title for the header and owns the look', () => {
    const checked = checkVegaLite(JSON.stringify({ ...bar, config: { background: 'red' }, $schema: 'x' }));
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.value.title).toBe('Alkanes');
    expect(checked.value.spec).not.toHaveProperty('config');
    expect(checked.value.spec).not.toHaveProperty('title');
    expect(checked.value.single).toBe(true);
    expect(checked.value.table).toEqual({ columns: ['a', 'b'], rows: [['x', '1']], truncated: false });
  });

  it('refuses anything that loads or links', () => {
    expect(checkVegaLite(JSON.stringify({ data: { url: 'https://example.com/x.csv' }, mark: 'bar' }))).toMatchObject({ ok: false });
    expect(checkVegaLite(JSON.stringify({ ...bar, encoding: { href: { field: 'a' } } }))).toMatchObject({ ok: false });
    expect(checkVegaLite(JSON.stringify({ ...bar, mark: 'image' }))).toMatchObject({ ok: false });
    expect(checkVegaLite(JSON.stringify({ layer: [{ data: { url: 'x' }, mark: 'line' }] }))).toMatchObject({ ok: false });
    expect(checkVegaLite(JSON.stringify({ data: { values: new Array(6000).fill({ a: 1 }) }, mark: 'bar' }))).toMatchObject({ ok: false });
    expect(checkVegaLite('{"mark":')).toMatchObject({ ok: false, error: 'This isn’t valid JSON' });
  });

  it('allows data rows whose fields are named url or type', () => {
    const byUrl = JSON.stringify({
      data: { values: [{ url: 'https://a.example', visits: 5 }, { url: 'https://b.example', visits: 3 }] },
      mark: 'bar',
      encoding: { x: { field: 'url', type: 'nominal' }, y: { field: 'visits', type: 'quantitative' } }
    });
    expect(checkVegaLite(byUrl).ok).toBe(true);
    const byType = JSON.stringify({
      data: { values: [{ type: 'image', count: 2 }] },
      mark: 'bar',
      encoding: { x: { field: 'type', type: 'nominal' }, y: { field: 'count', type: 'quantitative' } }
    });
    expect(checkVegaLite(byType).ok).toBe(true);
  });

  it('turns data into a bounded table', () => {
    expect(tableOf([1, 2])).toEqual({ columns: ['value'], rows: [['1'], ['2']], truncated: false });
    expect(tableOf(new Array(300).fill({ a: 1 }))?.truncated).toBe(true);
    expect(tableOf([])).toBeNull();
  });
});

describe('stats blocks', () => {
  it('reads a view, a set and a bounded span', () => {
    expect(parseStats('{"view":"due","set":"abc123","days":99}')).toEqual({ ok: true, value: { view: 'forecast', setId: 'abc123', days: 30 } });
    expect(parseStats('mastery')).toEqual({ ok: true, value: { view: 'mastery', setId: null, days: 0 } });
    expect(parseStats('{"view":"weather"}').ok).toBe(false);
    expect(parseStats('{"view":"forecast","set":"../x"}').ok).toBe(false);
  });

  const progress = (over: Partial<SetProgress>): SetProgress => ({
    starred: [],
    known: [],
    learning: [],
    mastery: {},
    testBest: null,
    matchBest: null,
    cardCount: null,
    edits: {},
    review: {},
    attempts: [],
    ...over
  });

  it('counts due cards per day, overdue ones today, and skips deleted cards', () => {
    const p = progress({
      review: {
        card_a: { box: 1, due: 98, seen: 1, misses: 1 },
        card_b: { box: 2, due: 100, seen: 1, misses: 0 },
        card_c: { box: 3, due: 103, seen: 1, misses: 0 },
        card_d: { box: 3, due: 103, seen: 1, misses: 0 },
        card_e: { box: 5, due: 200, seen: 1, misses: 0 },
        card_f: { box: 1, due: 100, seen: 1, misses: 0 }
      },
      edits: { deleted: ['card_f'] }
    });
    const f = forecast([{ id: 's', title: 'S', progress: p }], 100, 7);
    expect(f.days.map((d) => d.count)).toEqual([2, 0, 0, 2, 0, 0, 0]);
    expect(f).toMatchObject({ overdue: 1, dueNow: 2, total: 4, busiest: { day: 100, count: 2 } });
  });

  it('sorts cards into boxes and counts unseen cards', () => {
    const p = progress({ cardCount: 5, review: { card_a: { box: 1, due: 1, seen: 1, misses: 0 }, card_b: { box: 5, due: 1, seen: 1, misses: 0 } } });
    const m = mastery([{ id: 's', title: 'S', progress: p }]);
    expect(m).toMatchObject({ unseen: 3, memorized: 1, total: 5 });
    expect(m.boxes.map((b) => b.count)).toEqual([1, 0, 0, 0, 1]);
  });

  it('sums graded answers across sets', () => {
    const at = (day: number) => day * 86_400_000 + new Date(day * 86_400_000).getTimezoneOffset() * 60_000 + 3_600_000;
    const a = progress({ attempts: [{ at: at(100), mode: 'test', correct: 8, total: 10, missed: [] }] });
    const b = progress({ attempts: [{ at: at(99), mode: 'learn', correct: 2, total: 10, missed: [] }] });
    const result = activity(
      [
        { id: 'a', title: 'A', progress: a },
        { id: 'b', title: 'B', progress: b }
      ],
      100,
      7
    );
    expect(result).toMatchObject({ answers: 20, accuracy: 50, activeDays: 2, streak: 2 });
  });
});

describe('fences and the prompt', () => {
  it('knows which fences draw', () => {
    expect(visualKind('Mermaid')).toBe('mermaid');
    expect(visualKind('vegalite')).toBe('vega-lite');
    expect(visualKind('js')).toBeNull();
    expect(visualKind('constructor')).toBeNull();
    expect(parseStats('constructor').ok).toBe(false);
  });

  it('tells a finished fence from one still streaming', () => {
    expect(fenceClosed('```mermaid\nflowchart TD\n  A --> B\n```')).toBe(true);
    expect(fenceClosed('````plot\nx\n````\n')).toBe(true);
    expect(fenceClosed('```mermaid\nflowchart TD\n  A --> B')).toBe(false);
    expect(fenceClosed('```mermaid')).toBe(false);
  });

  it('describes visuals only where replies can draw', () => {
    expect(systemPrompt(null, [], false, true)).toContain(VISUALS_PROMPT);
    expect(systemPrompt(null)).not.toContain('```stats');
    expect(VISUALS_PROMPT).toContain('Never use "url"');
  });
});

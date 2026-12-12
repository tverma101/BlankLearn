import { describe, expect, it } from 'vitest';
import { CHART_TYPES, readChart, STARTER_CHART, STARTER_DIAGRAM, writeChart } from '../../src/client/deckChart';
import { checkVegaLite } from '../../src/client/visuals/specs';
import { visualFence } from '../../src/client/visuals/artifacts/design';

const bodyOf = (fence: string) => fence.replace(/^```\S+\n|\n```$/g, '');

describe('deck charts', () => {
  it('reads back every chart it writes, and the slide can draw it', () => {
    for (const type of CHART_TYPES) {
      const chart = { ...STARTER_CHART, type, x: 'Month', y: 'Rain (mm)' };
      const fence = writeChart(chart);
      expect(readChart(fence)).toEqual(chart);
      expect(visualFence(fence)).not.toBe('');
      expect(checkVegaLite(bodyOf(fence)).ok).toBe(true);
    }
    expect(visualFence(STARTER_DIAGRAM)).not.toBe('');
  });

  it('reads typed numbers, and leaves a gap for what is not one', () => {
    const fence = writeChart({ ...STARTER_CHART, rows: [{ label: 'a', value: '1,200' }, { label: 'b', value: 'lots' }, { label: 'c', value: '' }] });
    expect(readChart(fence)?.rows).toEqual([
      { label: 'a', value: '1200' },
      { label: 'b', value: '' },
      { label: 'c', value: '' }
    ]);
  });

  it('leaves a chart it could not have written to the code editor', () => {
    const spec = JSON.parse(bodyOf(writeChart(STARTER_CHART)));
    const fenced = (value: unknown) => `\`\`\`vega-lite\n${JSON.stringify(value)}\n\`\`\``;
    expect(readChart(fenced(spec))).not.toBeNull();
    expect(readChart(fenced({ ...spec, transform: [{ filter: 'datum.value > 4' }] }))).toBeNull();
    expect(readChart(fenced({ ...spec, data: { values: [{ label: 'a', value: 1, group: 'x' }] } }))).toBeNull();
    expect(readChart(fenced(null))).toBeNull();
    expect(readChart('```vega-lite\n{oops\n```')).toBeNull();
    expect(readChart(STARTER_DIAGRAM)).toBeNull();
  });
});

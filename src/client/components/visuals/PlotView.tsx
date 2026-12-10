import { useEffect, useRef, useState } from 'react';
import * as functionPlotModule from 'function-plot';
import type { FunctionPlotDatum, FunctionPlotOptions } from 'function-plot';
import { autoYRange, type PlotSpec } from '../../visuals/specs';
import { seriesColors, themeVar, useThemeKey, useWidth } from './context';

/**
 * function-plot ships CommonJS with `exports.default`; depending on the
 * bundler's interop the function sits one or two `default`s deep.
 */
type Plotter = (options: FunctionPlotOptions) => unknown;
const plotter = (() => {
  let candidate: unknown = functionPlotModule;
  for (let i = 0; i < 3 && typeof candidate !== 'function' && candidate && typeof candidate === 'object'; i += 1) {
    candidate = (candidate as { default?: unknown }).default;
  }
  return candidate as Plotter;
})();

const round = (v: number) => (Math.abs(v) >= 1000 || (Math.abs(v) < 0.01 && v !== 0) ? v.toExponential(2) : String(Number(v.toFixed(3))));

/**
 * A graph of the functions in a ```plot block. The functions are closures
 * from our own parser, so nothing in the reply is evaluated as code. Inline
 * graphs stay still so the chat scrolls normally; the expanded view pans and
 * zooms.
 */
export default function PlotView({ spec, expanded, onError, label }: { spec: PlotSpec; expanded: boolean; onError: (message: string) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const theme = useThemeKey();
  const [resets, setResets] = useState(0);
  const colors = seriesColors();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const palette = seriesColors();
    const height = expanded ? Math.max(300, Math.min(600, Math.round(width * 0.6))) : Math.max(190, Math.min(260, Math.round(width * 0.62)));
    const data: FunctionPlotDatum[] = spec.fns.map(({ fn }, i) => ({
      fn: (scope: { [key: string]: unknown }) => fn(Number(scope.x)),
      graphType: 'polyline',
      sampler: 'builtIn',
      nSamples: Math.max(400, width * 2),
      color: palette[i % palette.length]
    }));
    if (spec.points.length) {
      data.push({ fnType: 'points', graphType: 'scatter', points: spec.points.map((p) => [p.x, p.y]), color: themeVar('--fg', '#eff3f0') } as FunctionPlotDatum);
      for (const p of spec.points) {
        if (p.label) data.push({ graphType: 'text', location: [p.x, p.y], text: ` ${p.label}`, color: themeVar('--fg-2', '#9aa89f') } as FunctionPlotDatum);
      }
    }
    try {
      el.replaceChildren();
      plotter({
        target: el,
        width: Math.max(220, width),
        height,
        grid: true,
        disableZoom: !expanded,
        xAxis: { domain: spec.x },
        yAxis: { domain: spec.y ?? autoYRange(spec) },
        tip: {
          xLine: true,
          yLine: true,
          renderer: (x: number, y: number) => `(${round(x)}, ${round(y)})`
        },
        data
      });
      const svg = el.querySelector('svg');
      svg?.setAttribute('role', 'img');
      svg?.setAttribute('aria-label', label);
    } catch (err) {
      onError(err instanceof Error ? err.message.slice(0, 200) : 'The graph could not be drawn');
    }
    return () => el.replaceChildren();
    // Redraw when the graph, its room, the theme or a reset changes.
  }, [spec, width, expanded, theme, label, resets]);

  return (
    <div className="vis-plot-wrap">
      <div ref={ref} className="vis-plot" />
      <div className="vis-legend">
        {spec.fns.map((f, i) => (
          <span key={i} className="vis-key">
            <i style={{ background: colors[i % colors.length] }} aria-hidden="true" />
            {f.label}
          </span>
        ))}
        {expanded && (
          <button type="button" className="btn btn-link vis-reset" onClick={() => setResets((n) => n + 1)}>
            Reset view
          </button>
        )}
      </div>
      {expanded && <p className="meta vis-hint">Drag to pan, scroll or pinch to zoom.</p>}
    </div>
  );
}

import { useEffect, useRef } from 'react';
import { loader as vegaLoader, parse, View } from 'vega';
import { expressionInterpreter } from 'vega-interpreter';
import { compile } from 'vega-lite';
import { seriesColors, themeVar, useThemeKey, useWidth } from './context';

/** A loader that refuses every request: charts in replies draw inline data only. */
function offlineLoader() {
  const base = vegaLoader();
  const refuse = () => Promise.reject(new Error('Charts here can’t load anything from the web'));
  return Object.assign(base, { load: refuse, sanitize: refuse, http: refuse, file: refuse });
}

function chartConfig(width: number) {
  const fg = themeVar('--fg', '#eff3f0');
  const muted = themeVar('--fg-2', '#9aa89f');
  const line = themeVar('--line', '#222b25');
  const font = themeVar('--font-sans', 'sans-serif');
  const colors = seriesColors();
  return {
    background: 'transparent',
    font,
    padding: 4,
    view: { stroke: null },
    range: { category: colors, ordinal: { scheme: 'blues' }, ramp: { scheme: 'blues' } },
    mark: { color: colors[0] },
    bar: { color: colors[0], cornerRadiusEnd: 0 },
    line: { color: colors[0], strokeWidth: 2 },
    point: { color: colors[0], filled: true, size: 50 },
    area: { color: colors[0], opacity: 0.75 },
    arc: { stroke: themeVar('--stage', '#0a0e0c') },
    axis: {
      labelColor: muted,
      titleColor: muted,
      gridColor: line,
      domainColor: line,
      tickColor: line,
      labelFont: font,
      titleFont: font,
      labelFontSize: width < 380 ? 10 : 11,
      titleFontSize: 11,
      titleFontWeight: 500,
      labelLimit: 120
    },
    axisX: { labelAngle: width < 380 ? -40 : 0 },
    legend: { labelColor: muted, titleColor: muted, labelFont: font, titleFont: font, orient: width < 420 ? 'bottom' : 'right', symbolType: 'square' },
    title: { color: fg, font, fontWeight: 600 },
    header: { labelColor: muted, titleColor: muted },
    text: { color: fg }
  };
}

/**
 * A Vega-Lite chart. Expressions run through Vega's interpreter instead of
 * generated code, and the loader refuses every request, so a chart can only
 * show the data written into the reply.
 */
export default function VegaView({ spec, single, expanded, onError, label }: { spec: Record<string, unknown>; single: boolean; expanded: boolean; onError: (message: string) => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const theme = useThemeKey();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let view: View | null = null;
    let cancelled = false;
    const height = expanded ? Math.max(260, Math.min(560, Math.round(width * 0.55))) : Math.max(170, Math.min(240, Math.round(width * 0.6)));
    const sized = single
      ? { ...spec, width: Math.max(160, width - 12), height: typeof spec.height === 'number' ? Math.min(spec.height, height) : height, autosize: { type: 'fit', contains: 'padding' } }
      : spec;
    try {
      const { spec: vg } = compile({ ...sized, config: chartConfig(width) } as never);
      view = new View(parse(vg, undefined, { ast: true }), {
        renderer: 'svg',
        container: el,
        hover: true,
        loader: offlineLoader() as never,
        expr: expressionInterpreter,
        logLevel: 0
      });
      view.runAsync().then(
        () => {
          if (cancelled) return;
          const svg = el.querySelector('svg');
          svg?.setAttribute('role', 'img');
          svg?.setAttribute('aria-label', label);
        },
        (err: unknown) => {
          if (!cancelled) onError(err instanceof Error ? err.message.slice(0, 200) : 'The chart could not be drawn');
        }
      );
    } catch (err) {
      onError(err instanceof Error ? err.message.slice(0, 200) : 'The chart could not be drawn');
    }
    return () => {
      cancelled = true;
      view?.finalize();
      el.replaceChildren();
    };
    // Redraw when the chart, its room or the theme changes.
  }, [spec, single, width, expanded, theme, label]);

  return <div ref={ref} className="vis-vega" />;
}

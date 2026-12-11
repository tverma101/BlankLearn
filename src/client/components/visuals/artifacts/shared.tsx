import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import katex from 'katex';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import type { ArtifactKind } from '../../../visuals/artifacts/registry';
import { fmt } from '../../../visuals/artifacts/read';
import { niceStep, type Param } from '../../../visuals/artifacts/math';
import type { Checked } from '../../../visuals/specs';
import '../../../styles/artifacts.css';
import { useVisualHost, useWidth } from '../context';
import { useKept } from './kept';

/** What VisualBlock gives each artifact. */
export type ArtifactProps = { kind: ArtifactKind; source: string; expanded: boolean; onError: (message: string) => void; label: string };
/** What each artifact's own view is given. */
export type ViewProps = { source: string; expanded: boolean; onError: (message: string) => void; label: string };

export { useKept };

/** The block's data, or null once its problem has been passed on. */
export function useParsed<T>(parse: (source: string) => Checked<T>, { source, onError }: ViewProps): T | null {
  const result = useMemo(() => parse(source), [parse, source]);
  useEffect(() => {
    if (!result.ok) onError(result.error);
  }, [result, onError]);
  return result.ok ? result.value : null;
}

// --- text -----------------------------------------------------------------------------------

const inline = {
  p: ({ children }: { children?: ReactNode }) => <>{children}</>,
  a: ({ children }: { children?: ReactNode }) => <>{children}</>
};

/** A line of the AI's text: emphasis, code and math, but no pictures or links. */
export function Rich({ children }: { children: string }) {
  if (!/[*_`$\\~[<&]/.test(children)) return <>{children}</>;
  return (
    <ReactMarkdown remarkPlugins={[remarkMath]} rehypePlugins={[[rehypeKatex, { throwOnError: false }]]} components={inline} disallowedElements={['img', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'hr', 'pre']} unwrapDisallowed>
      {children}
    </ReactMarkdown>
  );
}

/** LaTeX on its own line. `terms` lets our own colour classes through, and nothing else. */
export function Tex({ tex, terms = false }: { tex: string; terms?: boolean }) {
  const html = useMemo(
    () => katex.renderToString(tex, { displayMode: true, throwOnError: false, strict: 'ignore', trust: terms ? (ctx) => ctx.command === '\\htmlClass' : false }),
    [tex, terms]
  );
  // KaTeX's own output: it escapes the text it is given.
  return <div className="art-tex" dangerouslySetInnerHTML={{ __html: html }} />;
}

// --- controls ------------------------------------------------------------------------------

export function Slider({ label, value, min, max, step, unit = '', show, onChange }: { label: string; value: number; min: number; max: number; step: number; unit?: string; show?: string; onChange: (v: number) => void }) {
  const id = useId();
  const text = show ?? `${fmt(value)}${unit ? (unit === '°' || unit === '%' ? unit : ` ${unit}`) : ''}`;
  return (
    <div className="art-slider">
      <label htmlFor={id}>
        <Rich>{label}</Rich>
      </label>
      <output htmlFor={id}>{text}</output>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={text}
        style={{ ['--fill' as string]: `${max > min ? ((value - min) / (max - min)) * 100 : 0}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

export type Values = Record<string, number>;

/** A column of sliders, one per parameter. */
export function Sliders({ params, values, onChange }: { params: readonly Param[]; values: Values; onChange: (name: string, v: number) => void }) {
  return (
    <div className="art-sliders">
      {params.map((p) => (
        <Slider key={p.name} label={p.label} min={p.min} max={p.max} step={p.step} unit={p.unit} value={values[p.name] ?? p.value} onChange={(v) => onChange(p.name, v)} />
      ))}
    </div>
  );
}

/** Slider values, kept, with whether they differ from where they started. */
export function useValues(params: readonly Param[], name = 'values') {
  const start = useMemo(() => Object.fromEntries(params.map((p) => [p.name, p.value])) as Values, [params]);
  const [changed, setChanged] = useKept<Values>(name, {});
  const values = useMemo(() => ({ ...start, ...changed }), [start, changed]);
  const moved = params.some((p) => values[p.name] !== p.value);
  return { start, values, moved, set: useCallback((key: string, v: number) => setChanged((c) => ({ ...c, [key]: v })), [setChanged]), reset: useCallback(() => setChanged({}), [setChanged]) };
}

export function Readouts({ items }: { items: ReadonlyArray<{ label: string; value: ReactNode; tone?: 'ok' | 'bad' }> }) {
  if (!items.length) return null;
  return (
    <dl className="art-readouts">
      {items.map((r, i) => (
        <div key={i} className={r.tone ? `is-${r.tone}` : undefined}>
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Seg<T extends string>({ label, options, value, onChange }: { label: string; options: ReadonlyArray<readonly [T, string]>; value: T; onChange: (v: T) => void }) {
  return (
    <div className="art-seg" role="group" aria-label={label}>
      {options.map(([key, text]) => (
        <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Btn({ children, onClick, primary = false, disabled = false, ...rest }: { children: ReactNode; onClick: () => void; primary?: boolean; disabled?: boolean; 'aria-label'?: string; 'aria-expanded'?: boolean }) {
  return (
    <button type="button" className={`btn btn-sm ${primary ? 'btn-primary' : 'btn-outline'}`} disabled={disabled} onClick={onClick} {...rest}>
      {children}
    </button>
  );
}

/** The row under an artifact: its own buttons, and a question to the AI about where things stand. */
export function Actions({ children, ask }: { children?: ReactNode; ask?: string }) {
  const { onAsk } = useVisualHost();
  if (!children && !(ask && onAsk)) return null;
  return (
    <div className="art-actions">
      {children}
      {ask && onAsk && (
        <button type="button" className="btn btn-link art-ask" onClick={() => onAsk(ask)}>
          Ask about this
        </button>
      )}
    </div>
  );
}

/** A prompt to think about, above or below a model. */
export function Think({ children }: { children: string }) {
  return children ? (
    <p className="art-think">
      <Rich>{children}</Rich>
    </p>
  ) : null;
}

// --- time ----------------------------------------------------------------------------------

const still = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A clock for things that move: starts stopped, and stops at the end. */
export function useClock(duration: number, rate = 1) {
  const [t, setT] = useKept('time', 0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      // A tab left in the background picks up where it stopped.
      const passed = Math.min(0.1, (now - last) / 1000) * rate;
      last = now;
      let over = false;
      setT((prev) => {
        const next = Math.min(duration, prev + passed);
        over = next >= duration;
        return next;
      });
      if (over) setPlaying(false);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, duration, rate, setT]);
  return {
    t: Math.min(t, duration),
    playing,
    calm: still(),
    toggle: () => {
      if (!playing && t >= duration) setT(0);
      setPlaying((p) => !p);
    },
    reset: useCallback(() => {
      setPlaying(false);
      setT(0);
    }, [setT]),
    seek: (v: number) => {
      setPlaying(false);
      setT(v);
    }
  };
}

// --- drawing -------------------------------------------------------------------------------

/** An SVG as wide as the space there is, so its text stays the same size on a phone. */
export function Stage({ height, label, expanded = false, className = '', children }: { height: number | ((w: number) => number); label: string; expanded?: boolean; className?: string; children: (w: number, h: number) => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const w = useWidth(ref);
  const base = typeof height === 'function' ? height(w) : height;
  const h = Math.round(expanded ? Math.min(base * 1.6, 520) : base);
  return (
    <div ref={ref} className={`art-stage ${className}`}>
      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label}>
        {children(w, h)}
      </svg>
    </div>
  );
}

/** Round numbers across a range, about `count` of them. */
export function ticks([lo, hi]: readonly [number, number], count = 5): number[] {
  if (!(hi > lo)) return [lo];
  const step = niceStep(hi - lo, count);
  const out: number[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9 && out.length < 40; k += 1) out.push(Number((k * step).toPrecision(12)));
  return out;
}

export type Line = { label: string; tone: number; at: (x: number) => number; dashed?: boolean };
export type Scales = { x: (v: number) => number; y: (v: number) => number; w: number; h: number; left: number; right: number; top: number; bottom: number };

export const tone = (i: number) => `var(--art-${i % 6})`;

/** A range that holds every finite value of some lines, with a little air. */
export function rangeOf(lines: readonly Pick<Line, 'at'>[], [lo, hi]: readonly [number, number], extra: readonly number[] = []): [number, number] {
  const ys = [...extra.filter(Number.isFinite)];
  for (const l of lines) for (let i = 0; i <= 160; i += 1) ys.push(l.at(lo + ((hi - lo) * i) / 160));
  const fine = ys.filter(Number.isFinite).sort((a, b) => a - b);
  if (!fine.length) return [0, 1];
  // A curve that shoots off to infinity shouldn't flatten everything else.
  const q = (p: number) => fine[Math.round(p * (fine.length - 1))] as number;
  let [bottom, top] = [fine[0] as number, fine[fine.length - 1] as number];
  const body = q(0.95) - q(0.05);
  if (body > 0 && top - q(0.95) > body * 8) top = q(0.95) + body;
  if (body > 0 && q(0.05) - bottom > body * 8) bottom = q(0.05) - body;
  if (top === bottom) [bottom, top] = [bottom - 1, top + 1];
  // Starting at zero reads best when the numbers are near it.
  if (bottom > 0 && bottom < top * 0.4) bottom = 0;
  const pad = (top - bottom) * 0.06;
  return [bottom === 0 ? 0 : bottom - pad, top + pad];
}

function pathOf(line: Line, [lo, hi]: readonly [number, number], s: Scales): string {
  const steps = Math.max(120, Math.round(s.w));
  let d = '';
  let pen = false;
  let last = 0;
  for (let i = 0; i <= steps; i += 1) {
    const x = lo + ((hi - lo) * i) / steps;
    const v = line.at(x);
    const y = s.y(v);
    // Break the line where it jumps (an asymptote) or has no value.
    if (!Number.isFinite(y) || (pen && Math.abs(y - last) > s.h * 2.5)) {
      pen = false;
      if (!Number.isFinite(y)) continue;
    }
    const cy = Math.max(-2000, Math.min(4000, y));
    d += `${pen ? 'L' : 'M'}${s.x(x).toFixed(1)} ${cy.toFixed(1)}`;
    pen = true;
    last = y;
  }
  return d;
}

/** A line chart with axes; pointing at it reads the values off. */
export function Chart({ lines, x, y, xLabel = '', yLabel = '', label, height = 220, expanded = false, noX = false, under, over }: { lines: readonly Line[]; x: readonly [number, number]; y: readonly [number, number]; xLabel?: string; yLabel?: string; label: string; height?: number; expanded?: boolean; noX?: boolean; under?: (s: Scales) => ReactNode; over?: (s: Scales) => ReactNode }) {
  const [at, setAt] = useState<number | null>(null);
  const clip = useId();
  return (
    <Stage height={height} expanded={expanded} label={label} className="is-chart">
      {(w, h) => {
        const left = 44;
        const s: Scales = {
          w, h, left, right: w - 10, top: yLabel ? 20 : 10, bottom: h - (xLabel ? 36 : 22),
          x: (v) => left + ((v - x[0]) / (x[1] - x[0])) * (w - 10 - left),
          y: (v) => h - (xLabel ? 36 : 22) - ((v - y[0]) / (y[1] - y[0])) * (h - (xLabel ? 36 : 22) - (yLabel ? 20 : 10))
        };
        const point = (e: PointerEvent<SVGRectElement>) => {
          const box = e.currentTarget.getBoundingClientRect();
          if (box.width) setAt(x[0] + ((e.clientX - box.left) / box.width) * (x[1] - x[0]));
        };
        const shown = at === null ? [] : lines.map((l) => ({ ...l, v: l.at(at) })).filter((l) => Number.isFinite(l.v));
        return (
          <>
            <clipPath id={clip}>
              <rect x={left} y={s.top} width={Math.max(0, s.right - left)} height={Math.max(0, s.bottom - s.top)} />
            </clipPath>
            {/* Marks drawn on top may overhang the axes a little. */}
            <clipPath id={`${clip}-over`}>
              <rect x={left - 8} y={s.top - 8} width={Math.max(0, w - left + 8)} height={Math.max(0, s.bottom - s.top + 16)} />
            </clipPath>
            <g className="art-axis">
              {ticks(y, Math.max(3, Math.round(h / 50))).map((v) => (
                <g key={v}>
                  <line x1={left} x2={s.right} y1={s.y(v)} y2={s.y(v)} className={Math.abs(v) < 1e-12 ? 'is-zero' : undefined} />
                  <text x={left - 6} y={s.y(v) + 3.5} textAnchor="end">
                    {fmt(v, 3)}
                  </text>
                </g>
              ))}
              {!noX && ticks(x, Math.max(3, Math.round(w / 90))).map((v) => (
                <g key={v}>
                  <line x1={s.x(v)} x2={s.x(v)} y1={s.top} y2={s.bottom} className={Math.abs(v) < 1e-12 ? 'is-zero' : undefined} />
                  <text x={s.x(v)} y={s.bottom + 14} textAnchor="middle">
                    {fmt(v, 3)}
                  </text>
                </g>
              ))}
              {xLabel && (
                <text className="is-name" x={(left + s.right) / 2} y={h - 4} textAnchor="middle">
                  {xLabel}
                </text>
              )}
              {yLabel && (
                <text className="is-name" x={4} y={11}>
                  {yLabel}
                </text>
              )}
            </g>
            <g clipPath={`url(#${clip})`}>
              {under?.(s)}
              {lines.map((l, i) => (
                <path key={i} d={pathOf(l, x, s)} fill="none" stroke={tone(l.tone)} strokeWidth={l.dashed ? 1.5 : 2.25} strokeDasharray={l.dashed ? '4 4' : undefined} opacity={l.dashed ? 0.55 : 1} />
              ))}
            </g>
            <g clipPath={`url(#${clip}-over)`}>{over?.(s)}</g>
            {at !== null && shown.length > 0 && (
              <g className="art-cross" pointerEvents="none">
                <line x1={s.x(at)} x2={s.x(at)} y1={s.top} y2={s.bottom} />
                {shown.map((l, i) => (
                  <g key={i}>
                    {s.y(l.v) >= s.top && s.y(l.v) <= s.bottom && <circle cx={s.x(at)} cy={s.y(l.v)} r={3.5} fill={tone(l.tone)} />}
                    {!l.dashed && (
                      <text x={s.x(at) + (s.x(at) > w - 110 ? -7 : 7)} y={s.top + 12 + i * 14} textAnchor={s.x(at) > w - 110 ? 'end' : 'start'}>
                        {`(${fmt(at, 3)}, ${fmt(l.v, 3)})`}
                      </text>
                    )}
                  </g>
                ))}
              </g>
            )}
            <rect x={left} y={s.top} width={Math.max(0, s.right - left)} height={Math.max(0, s.bottom - s.top)} fill="transparent" onPointerMove={point} onPointerLeave={() => setAt(null)} />
          </>
        );
      }}
    </Stage>
  );
}

export function Legend({ items }: { items: ReadonlyArray<{ label: string; tone: number; dashed?: boolean }> }) {
  return (
    <div className="vis-legend">
      {items.map((k, i) => (
        <span key={i} className="vis-key">
          <i className={k.dashed ? 'is-dashed' : undefined} style={{ background: k.dashed ? undefined : tone(k.tone), borderColor: tone(k.tone) }} aria-hidden="true" />
          {k.label}
        </span>
      ))}
    </div>
  );
}

/** An arrow from one point to another, its head drawn to scale. */
export function Arrow({ x1, y1, x2, y2, color, width = 2.5, dashed = false }: { x1: number; y1: number; x2: number; y2: number; color: string; width?: number; dashed?: boolean }) {
  const size = Math.hypot(x2 - x1, y2 - y1);
  if (size < 1) return null;
  const [ux, uy] = [(x2 - x1) / size, (y2 - y1) / size];
  const head = Math.min(10, size * 0.6);
  const [bx, by] = [x2 - ux * head, y2 - uy * head];
  return (
    <g>
      <line x1={x1} y1={y1} x2={bx} y2={by} stroke={color} strokeWidth={width} strokeDasharray={dashed ? '4 4' : undefined} />
      <path d={`M${x2} ${y2}L${bx - uy * head * 0.5} ${by + ux * head * 0.5}L${bx + uy * head * 0.5} ${by - ux * head * 0.5}Z`} fill={color} />
    </g>
  );
}

/** Where a pointer is inside an SVG drawn at its natural size. */
export function svgPoint(e: { clientX: number; clientY: number }, svg: SVGSVGElement): [number, number] {
  const box = svg.getBoundingClientRect();
  const view = svg.viewBox?.baseVal;
  const scale = box.width && view?.width ? view.width / box.width : 1;
  return [(e.clientX - box.left) * scale, (e.clientY - box.top) * scale];
}

import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { apply, density, distance, eigen, exploreEnv, isDiscrete, markTerms, matrixWords, measureValue, moments, niceStep, parseDistribution, parseExplore, parseFormulaBlock, parseGeometry, parseMatrix, probability, support, type DistSpec, type ExploreSpec, type Mat, type Measure, type Pt, type Shape } from '../../../visuals/artifacts/math';
import { fmt } from '../../../visuals/artifacts/read';
import { Actions, Arrow, Btn, Chart, Legend, Readouts, Rich, Slider, Sliders, Stage, Tex, Think, rangeOf, svgPoint, tone, useClock, useKept, useParsed, useValues, type ArtifactProps, type Line, type ViewProps } from './shared';

// --- explore: a formula with sliders --------------------------------------------------------

function Explore(props: ViewProps) {
  const spec = useParsed(parseExplore, props);
  return spec ? <Model spec={spec} {...props} /> : null;
}

function Model({ spec, expanded, label }: ViewProps & { spec: ExploreSpec }) {
  const { start, values, moved, set, reset } = useValues(spec.params);
  const env = exploreEnv(spec, values);
  const first = exploreEnv(spec, start);
  const x: [number, number] | null = spec.x ? [spec.x.min(env), spec.x.max(env)] : null;
  const name = spec.x?.name ?? 'x';
  const line = (i: number, bag: Record<string, number>, dashed = false): Line => ({ label: spec.curves[i]!.label, tone: i, dashed, at: (v) => spec.curves[i]!.fn({ ...bag, [name]: v }) });
  const lines = spec.curves.map((_, i) => line(i, env));
  // Where the curves began, to compare with.
  const ghosts = moved ? spec.curves.map((_, i) => line(i, first, true)).filter((g, i) => x && [0.1, 0.35, 0.6, 0.9].some((k) => Math.abs(g.at(x[0] + (x[1] - x[0]) * k) - lines[i]!.at(x[0] + (x[1] - x[0]) * k)) > 1e-9)) : [];
  const points = spec.points.map((p) => ({ label: p.label, x: p.x(env), y: p.y(env) })).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const usable = x && x[1] > x[0] && Number.isFinite(x[0] + x[1]);
  const goal = spec.goal ? { now: spec.goal.fn(env), ...spec.goal } : null;
  const hit = goal !== null && Math.abs(goal.now - goal.target) <= goal.tolerance;
  const given = spec.params.map((p) => `${p.label} = ${fmt(values[p.name]!)}${p.unit ? ` ${p.unit}` : ''}`).join(', ');
  return (
    <div className="art-model">
      {goal && (
        <p className={`art-goal${hit ? ' is-done' : ''}`} role="status">
          <strong>{hit ? '✓ Done' : 'Goal'}</strong> <Rich>{goal.ask || `Reach ${fmt(goal.target)}`}</Rich>
          {!hit && <span className="art-count"> Now {fmt(goal.now, 3)}</span>}
        </p>
      )}
      {usable && (
        <>
          <Chart label={label} expanded={expanded} lines={[...ghosts, ...lines]} x={x} y={spec.y.range ?? rangeOf([...ghosts, ...lines], x, points.map((p) => p.y))} xLabel={spec.x?.label ?? ''} yLabel={spec.y.label}
            over={(s) => points.map((p, i) => (
              <g key={i} className="art-point">
                <circle cx={s.x(p.x)} cy={s.y(p.y)} r={4.5} />
                <text x={s.x(p.x) + (s.x(p.x) > s.w * 0.7 ? -8 : 8)} y={s.y(p.y) - 7} textAnchor={s.x(p.x) > s.w * 0.7 ? 'end' : 'start'}>{p.label}</text>
              </g>
            ))}
          />
          {(lines.length > 1 || ghosts.length > 0) && <Legend items={[...lines.map((l) => ({ label: l.label, tone: l.tone })), ...(ghosts.length ? [{ label: 'where it started', tone: ghosts[0]!.tone, dashed: true }] : [])]} />}
        </>
      )}
      <Readouts items={spec.derived.filter((d) => !d.hidden).map((d) => ({ label: d.label, value: <>{fmt(env[d.name]!)}{d.unit && ` ${d.unit}`}{moved && Number.isFinite(first[d.name]!) && Math.abs(first[d.name]! - env[d.name]!) > 1e-9 ? <s>{fmt(first[d.name]!)}</s> : null}</> }))} />
      <Sliders params={spec.params} values={values} onChange={set} />
      <Think>{spec.ask}</Think>
      <Actions ask={`In the model “${label}”, I set ${given}. ${spec.derived.length ? `It gives ${spec.derived.filter((d) => !d.hidden).map((d) => `${d.label} = ${fmt(env[d.name]!)}`).join(', ')}. ` : ''}What should I notice?`}>
        {moved && <Btn onClick={reset}>Reset</Btn>}
      </Actions>
    </div>
  );
}
// --- formula --------------------------------------------------------------------------------

function FormulaView(props: ViewProps) {
  const spec = useParsed(parseFormulaBlock, props);
  const [on, setOn] = useKept<number | null>('on', null);
  const [hover, setHover] = useState<number | null>(null);
  const [hidden, setHidden] = useKept('hidden', false);
  if (!spec) return null;
  const lit = hover ?? on;
  return (
    <div className={`art-formula${lit === null ? '' : ` has-focus is-term-${lit}`}`}>
      <Tex terms tex={markTerms(spec.tex, spec.terms.map((t) => t.tex))} />
      {spec.says && !hidden && <p className="art-says"><Rich>{spec.says}</Rich></p>}
      <ul className="art-terms" onPointerLeave={() => setHover(null)}>
        {spec.terms.map((t, i) => (
          <li key={i}>
            <button type="button" aria-pressed={on === i} style={{ ['--t' as string]: tone(i) }} onPointerEnter={() => setHover(i)} onClick={() => setOn(on === i ? null : i)}>
              <span className="art-sym"><Rich>{`$${t.tex}$`}</Rich></span>
              {hidden && on !== i ? <span className="art-hidden">What is it?</span> : (
                <span>
                  <Rich>{t.name}</Rich>
                  {t.unit && <em> {t.unit}</em>}
                  {on === i && t.note && <span className="art-why"><Rich>{t.note}</Rich></span>}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      <Actions ask={on === null ? `Give me a worked example using $${spec.tex}$.` : `In $${spec.tex}$, what happens if $${spec.terms[on]!.tex}$ (${spec.terms[on]!.name}) changes, and why?`}>
        <Btn onClick={() => { setHidden(!hidden); setOn(null); }}>{hidden ? 'Show the meanings' : 'Hide the meanings and test me'}</Btn>
      </Actions>
    </div>
  );
}

// --- geometry ---------------------------------------------------------------------------------

const MEASURE_WORD: Record<Measure['kind'], string> = { length: '', angle: '∠', area: 'Area ', perimeter: 'Perimeter ', radius: 'Radius ' };

function Geometry(props: ViewProps) {
  const spec = useParsed(parseGeometry, props);
  const [moved, setMoved] = useKept<Readonly<Record<string, Pt>>>('points', {});
  const drag = useRef<string | null>(null);
  if (!spec) return null;
  const at: Record<string, Pt> = { ...spec.points, ...moved };
  const every = [...Object.values(spec.points)];
  for (const s of spec.shapes) if (s.kind === 'circle') {
    const c = spec.points[s.points[0]!]!;
    const r = s.r ?? distance(c, spec.points[s.points[1]!]!);
    every.push([c[0] - r, c[1] - r], [c[0] + r, c[1] + r]);
  }
  const xs = every.map((p) => p[0]);
  const ys = every.map((p) => p[1]);
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1e-6);
  const pad = size * 0.22;
  const [x0, x1, y0, y1] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
  const step = niceStep(size, 12);
  const clean = (v: number) => Number((Math.round(v / (step / 10)) * (step / 10)).toPrecision(10));
  const move = (name: string, x: number, y: number) => setMoved((m) => ({ ...m, [name]: [Math.min(x1, Math.max(x0, x)), Math.min(y1, Math.max(y0, y))] as Pt }));
  const show = (m: Measure) => {
    const v = measureValue(m, at);
    return m.kind === 'angle' ? `${Number(v.toFixed(1))}°` : fmt(v, 3);
  };
  return (
    <div>
      <Stage label={props.label} expanded={props.expanded} height={(w) => Math.min(340, Math.max(220, w * 0.62))} className="is-dots">
        {(w, h) => {
          const k = Math.min(w / (x1 - x0), h / (y1 - y0));
          const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
          const X = (v: number) => w / 2 + (v - cx) * k;
          const Y = (v: number) => h / 2 - (v - cy) * k;
          const P = (n: string): Pt => [X(at[n]![0]), Y(at[n]![1])];
          const mid: Pt = [spec.order.reduce((s, n) => s + P(n)[0], 0) / spec.order.length, spec.order.reduce((s, n) => s + P(n)[1], 0) / spec.order.length];
          const draw = (s: Shape, i: number): ReactNode => {
            const pts = s.points.map(P);
            const color = tone(i);
            const [a, b, c] = pts;
            switch (s.kind) {
              case 'polygon':
                return <polygon key={i} points={pts.map((p) => p.join()).join(' ')} fill={color} fillOpacity={0.14} stroke={color} strokeWidth={2} strokeLinejoin="round" />;
              case 'circle': {
                const r = (s.r ?? distance(at[s.points[0]!]!, at[s.points[1]!]!)) * k;
                return <circle key={i} cx={a![0]} cy={a![1]} r={r} fill={color} fillOpacity={0.1} stroke={color} strokeWidth={2} />;
              }
              case 'vector':
                return <Arrow key={i} x1={a![0]} y1={a![1]} x2={b![0]} y2={b![1]} color={color} />;
              case 'line': {
                const [ux, uy] = [b![0] - a![0], b![1] - a![1]];
                const n = 2000 / (Math.hypot(ux, uy) || 1);
                return <line key={i} x1={a![0] - ux * n} y1={a![1] - uy * n} x2={a![0] + ux * n} y2={a![1] + uy * n} stroke={color} strokeWidth={2} />;
              }
              case 'segment':
                return <line key={i} x1={a![0]} y1={a![1]} x2={b![0]} y2={b![1]} stroke={color} strokeWidth={2} />;
              case 'angle': {
                const t1 = Math.atan2(a![1] - b![1], a![0] - b![0]);
                const t2 = Math.atan2(c![1] - b![1], c![0] - b![0]);
                let turn = t2 - t1;
                while (turn > Math.PI) turn -= 2 * Math.PI;
                while (turn < -Math.PI) turn += 2 * Math.PI;
                const right = Math.abs(Math.abs(turn) - Math.PI / 2) < 0.009;
                const r = right ? 13 : 22;
                const e = (t: number, d = r): Pt => [b![0] + d * Math.cos(t), b![1] + d * Math.sin(t)];
                const label = e(t1 + turn / 2, 38);
                return (
                  <g key={i}>
                    <path d={right ? `M${e(t1)}L${[e(t1)[0] + e(t2)[0] - b![0], e(t1)[1] + e(t2)[1] - b![1]]}L${e(t2)}` : `M${b}L${e(t1)}A${r} ${r} 0 0 ${turn > 0 ? 1 : 0} ${e(t2)}Z`} fill={color} fillOpacity={right ? 0 : 0.25} stroke={color} strokeWidth={1.5} />
                    <text className="art-label" x={label[0]} y={label[1] + 4} textAnchor="middle">{show({ kind: 'angle', points: s.points })}</text>
                  </g>
                );
              }
            }
          };
          const grab = (name: string) => ({
            onPointerDown: (e: PointerEvent<SVGGElement>) => {
              e.preventDefault();
              e.currentTarget.setPointerCapture?.(e.pointerId);
              e.currentTarget.focus();
              drag.current = name;
            },
            onPointerMove: (e: PointerEvent<SVGGElement>) => {
              const svg = e.currentTarget.ownerSVGElement;
              if (drag.current !== name || !svg) return;
              const [px, py] = svgPoint(e, svg);
              move(name, clean(cx + (px - w / 2) / k), clean(cy - (py - h / 2) / k));
            },
            onPointerUp: () => (drag.current = null),
            onPointerCancel: () => (drag.current = null),
            onKeyDown: (e: KeyboardEvent) => {
              const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
              if (!by) return;
              e.preventDefault();
              e.stopPropagation();
              const d = step * (e.shiftKey ? 1 : 0.1);
              move(name, clean(at[name]![0] + by[0]! * d), clean(at[name]![1] + by[1]! * d));
            }
          });
          return (
            <>
              {spec.shapes.map(draw)}
              {spec.order.map((n) => {
                const [px, py] = P(n);
                const d = Math.hypot(px - mid[0], py - mid[1]) || 1;
                const free = !spec.fixed.includes(n);
                return (
                  <g key={n} className={`art-handle${free ? '' : ' is-fixed'}`} {...(free ? { tabIndex: 0, role: 'button', 'aria-label': `Point ${n}, at ${fmt(at[n]![0], 3)}, ${fmt(at[n]![1], 3)}. Arrow keys move it.`, ...grab(n) } : {})}>
                    {free && <circle cx={px} cy={py} r={16} fill="transparent" />}
                    <circle cx={px} cy={py} r={free ? 5.5 : 3.5} className="is-dot" />
                    <text x={px + ((px - mid[0]) / d) * 17} y={py + ((py - mid[1]) / d) * 17 + 4} textAnchor="middle">{n}</text>
                  </g>
                );
              })}
            </>
          );
        }}
      </Stage>
      <Readouts items={spec.measures.map((m) => ({ label: `${MEASURE_WORD[m.kind]}${m.points.join('')}`, value: show(m) }))} />
      <Actions ask={`In this figure I moved the points to ${spec.order.map((n) => `${n}(${fmt(at[n]![0], 3)}, ${fmt(at[n]![1], 3)})`).join(', ')}. What stays the same however I move them?`}>
        {Object.keys(moved).length > 0 && <Btn onClick={() => setMoved({})}>Reset</Btn>}
        <span className="art-count">Drag the points</span>
      </Actions>
    </div>
  );
}

// --- what a matrix does -----------------------------------------------------------------------

function Matrix(props: ViewProps) {
  const spec = useParsed(parseMatrix, props);
  const [m, setM] = useKept<Mat | null>('m', null);
  const [vector, setVector] = useKept<Pt | null>('v', null);
  const [showEigen, setShowEigen] = useKept('eigen', false);
  const clock = useClock(1, 0.7);
  if (!spec) return null;
  const now = m ?? spec.m;
  const v = vector ?? spec.vector;
  const t = clock.t;
  const part: Mat = [1 + (now[0] - 1) * t, now[1] * t, now[2] * t, 1 + (now[3] - 1) * t];
  const det = now[0] * now[3] - now[1] * now[2];
  const e = eigen(now);
  const set = (i: number, text: string) => {
    const n = Number(text);
    if (Number.isFinite(n) && Math.abs(n) <= 20) setM(now.map((x, k) => (k === i ? n : x)) as Mat);
  };
  const reach = Math.max(3, Math.abs(v?.[0] ?? 0) + 1, Math.abs(v?.[1] ?? 0) + 1);
  return (
    <div>
      <Stage label={props.label} expanded={props.expanded} height={(w) => Math.min(340, Math.max(240, w * 0.66))}>
        {(w, h) => {
          const k = h / (reach * 2 + 1);
          const at = (p: Pt): Pt => [w / 2 + p[0] * k, h / 2 - p[1] * k];
          const to = (p: Pt) => at(apply(part, p));
          const grid = (f: (p: Pt) => Pt, cls: string) => Array.from({ length: 21 }, (_, i) => i - 10).flatMap((n) => [[[n, -10], [n, 10]], [[-10, n], [10, n]]] as Pt[][]).map(([a, b], i) => {
            const [p, q] = [f(a!), f(b!)];
            return <line key={i} className={cls} x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} />;
          });
          const square = ([[0, 0], [1, 0], [1, 1], [0, 1]] as Pt[]).map((p) => to(p).join()).join(' ');
          const o = at([0, 0]);
          const arrow = (p: Pt, color: string, name: string) => {
            const q = to(p);
            return <g key={name}><Arrow x1={o[0]} y1={o[1]} x2={q[0]} y2={q[1]} color={color} width={3} /><text className="art-label" x={q[0] + 8} y={q[1] - 6}>{name}</text></g>;
          };
          return (
            <>
              <g>{grid(at, 'art-grid-back')}</g>
              <g>{grid(to, 'art-grid')}</g>
              <polygon points={square} fill={tone(4)} fillOpacity={0.3} stroke={tone(4)} />
              {showEigen && e.vectors.map((p, i) => {
                const [a, b] = [at([p[0] * -20, p[1] * -20]), at([p[0] * 20, p[1] * 20])];
                return <line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={tone(3)} strokeWidth={2} strokeDasharray="6 4" />;
              })}
              {arrow([1, 0], tone(0), 'î')}
              {arrow([0, 1], tone(1), 'ĵ')}
              {v && arrow(v, tone(2), 'v')}
            </>
          );
        }}
      </Stage>
      <div className="art-row">
        <div className="art-matrix" role="group" aria-label="Matrix">
          {now.map((x, i) => (
            <input key={i} type="number" step="0.5" min={-20} max={20} value={Number(x.toFixed(3))} aria-label={`Row ${i < 2 ? 1 : 2}, column ${(i % 2) + 1}`} style={{ ['--t' as string]: tone(i % 2) }} onChange={(ev) => set(i, ev.target.value)} />
          ))}
        </div>
        <div className="art-grow">
          <Slider label="Apply it" min={0} max={1} step={0.01} value={t} show={`${Math.round(t * 100)}%`} onChange={clock.seek} />
          <p className="art-says">{matrixWords(now)}</p>
        </div>
      </div>
      <Readouts items={[
        { label: 'Determinant', value: fmt(det, 3) },
        { label: 'Eigenvalues', value: e.complex ? 'none (it turns everything)' : e.every ? `${fmt(e.values[0]!, 3)} in every direction` : e.values.map((x) => fmt(x, 3)).join(', ') },
        ...(v ? [{ label: `v (${v.map((x) => fmt(x, 3)).join(', ')}) goes to`, value: `(${apply(now, v).map((x) => fmt(x, 3)).join(', ')})` }] : [])
      ]} />
      <Actions ask={`The matrix [[${now[0]}, ${now[1]}], [${now[2]}, ${now[3]}]] has determinant ${fmt(det, 3)}. What does it do to the plane, and how could I tell from its numbers?`}>
        <Btn primary onClick={clock.toggle}>{clock.playing ? 'Pause' : t >= 1 ? 'Play again' : 'Play'}</Btn>
        {e.vectors.length > 0 && <Btn onClick={() => setShowEigen(!showEigen)}>{showEigen ? 'Hide eigenvectors' : 'Show eigenvectors'}</Btn>}
        {!v && <Btn onClick={() => setVector([1, 1])}>Add a vector</Btn>}
        {m && <Btn onClick={() => { setM(null); clock.reset(); }}>Reset</Btn>}
      </Actions>
    </div>
  );
}

// --- distributions --------------------------------------------------------------------------

function Distribution(props: ViewProps) {
  const spec = useParsed(parseDistribution, props);
  return spec ? <Dist spec={spec} {...props} /> : null;
}

function Dist({ spec, expanded, label }: ViewProps & { spec: DistSpec }) {
  const { values: p, moved, set, reset } = useValues(spec.params);
  const bars = isDiscrete(spec.kind);
  const x = support(spec.kind, p);
  const [edges, setEdges] = useKept<{ from: number | null; to: number | null } | null>('edges', null);
  const { mean, sd } = moments(spec.kind, p);
  const middle: [number, number] = bars ? [Math.ceil(mean - sd), Math.floor(mean + sd)] : [mean - (Number.isFinite(sd) ? sd : 1), mean + (Number.isFinite(sd) ? sd : 1)];
  const given = spec.from === null && spec.to === null ? { from: middle[0], to: middle[1] } : { from: spec.from, to: spec.to };
  const { from, to } = edges ?? given;
  const step = bars ? 1 : niceStep(x[1] - x[0], 200);
  const prob = probability(spec.kind, p, from, to);
  const f = (v: number) => density(spec.kind, p, v);
  const ks = bars ? Array.from({ length: Math.min(260, Math.floor(x[1]) + 1) }, (_, k) => k) : [];
  const top = bars ? Math.max(...ks.map(f)) : Math.max(...Array.from({ length: 200 }, (_, i) => f(x[0] + ((x[1] - x[0]) * i) / 199)));
  const span: [number, number] = bars ? [-0.6, x[1] + 0.6] : x;
  const inside = (v: number) => (from === null || v >= from - 1e-9) && (to === null || v <= to + 1e-9);
  const name = spec.label || 'X';
  const says = from === null && to === null ? 'all of it' : from === null ? `${name} ≤ ${fmt(to!)}` : to === null ? `${name} ≥ ${fmt(from)}` : `${fmt(from)} ≤ ${name} ≤ ${fmt(to)}`;
  const edge = (which: 'from' | 'to', v: number | null) => setEdges({ from, to, [which]: v });
  return (
    <div>
      <Chart label={`${label}. Probability of ${says}: ${fmt(prob * 100, 3)}%`} expanded={expanded} height={200} x={span} y={[0, (top || 1) * 1.08]} xLabel={spec.label} lines={bars ? [] : [{ label, tone: 0, at: f }]}
        under={(s) => bars ? ks.map((k) => (
          <rect key={k} x={s.x(k - 0.4)} width={Math.max(1, s.x(k + 0.4) - s.x(k - 0.4))} y={s.y(f(k))} height={Math.max(0, s.bottom - s.y(f(k)))} fill={inside(k) ? tone(0) : 'var(--line-strong)'}><title>{`P(${k}) = ${fmt(f(k), 3)}`}</title></rect>
        )) : (() => {
          const [a, b] = [Math.max(x[0], from ?? x[0]), Math.min(x[1], to ?? x[1])];
          if (!(b > a)) return null;
          const pts = Array.from({ length: 121 }, (_, i) => a + ((b - a) * i) / 120).map((v) => `${s.x(v).toFixed(1)} ${s.y(f(v)).toFixed(1)}`);
          return <path d={`M${s.x(a)} ${s.bottom}L${pts.join('L')}L${s.x(b)} ${s.bottom}Z`} fill={tone(0)} opacity={0.3} />;
        })()}
      />
      <Readouts items={[{ label: `P(${says})`, value: `${fmt(prob * 100, 4)}%` }, { label: 'Mean', value: fmt(mean) }, { label: 'Standard deviation', value: Number.isFinite(sd) ? fmt(sd) : 'undefined' }]} />
      <Sliders params={spec.params} values={p} onChange={(n, v) => { if (spec.kind === 'uniform' && (n === 'a' ? v >= p.b! : v <= p.a!)) return; set(n, v); }} />
      <div className="art-sliders">
        {from !== null && <Slider label="Shade from" min={Math.min(x[0], from)} max={Math.max(x[1], from)} step={step} value={from} onChange={(v) => edge('from', to === null ? v : Math.min(v, to))} />}
        {to !== null && <Slider label="Shade to" min={Math.min(x[0], to)} max={Math.max(x[1], to)} step={step} value={to} onChange={(v) => edge('to', from === null ? v : Math.max(v, from))} />}
      </div>
      <Actions ask={`For this ${spec.kind} distribution (${spec.params.map((q) => `${q.label} ${fmt(p[q.name]!)}`).join(', ')}), P(${says}) is ${fmt(prob * 100, 4)}%. How would I work that out by hand?`}>
        <Btn onClick={() => edge('from', from === null ? middle[0] : null)}>{from === null ? 'Set a lower edge' : 'No lower edge'}</Btn>
        <Btn onClick={() => edge('to', to === null ? middle[1] : null)}>{to === null ? 'Set an upper edge' : 'No upper edge'}</Btn>
        {(moved || edges) && <Btn onClick={() => { reset(); setEdges(null); }}>Reset</Btn>}
      </Actions>
    </div>
  );
}

const VIEWS: Partial<Record<ArtifactProps['kind'], (p: ViewProps) => ReactNode>> = { explore: Explore, formula: FormulaView, geometry: Geometry, matrix: Matrix, distribution: Distribution };

export default function MathArtifact({ kind, ...props }: ArtifactProps) {
  const View = VIEWS[kind];
  return View ? <View {...props} /> : null;
}

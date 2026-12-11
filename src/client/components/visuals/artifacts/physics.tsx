import { type ReactNode } from 'react';
import { fmt } from '../../../visuals/artifacts/read';
import { niceStep } from '../../../visuals/artifacts/math';
import { ACID_ML, DECAY_NUCLEI, collide, epidemic, equivalence, gasParticles, lensImage, netForce, orbitAt, parseCircuit, parseForces, parseSim, pendulumAngle, predatorPrey, projectile, simDef, solveCircuit, springAt, titrationPh, undecayed, waveAt, type CircuitNode, type SimSpec } from '../../../visuals/artifacts/physics';
import { Actions, Arrow, Btn, Chart, Legend, Readouts, Slider, Sliders, Stage, Think, tone, useClock, useKept, useParsed, useValues, type ArtifactProps, type ViewProps, type Values } from './shared';

// --- simulations ------------------------------------------------------------------------------

function Sim(props: ViewProps) {
  const spec = useParsed(parseSim, props);
  return spec ? <Scene spec={spec} {...props} /> : null;
}

/** Simulations whose sliders change the run, so moving one starts it again. */
const RESTARTS = new Set(['projectile', 'pendulum', 'spring', 'collision', 'decay', 'orbit']);

function Scene({ spec, expanded, label }: ViewProps & { spec: SimSpec }) {
  const def = simDef(spec.name);
  const { values, moved, set, reset } = useValues(spec.params);
  const clock = useClock(def.duration(values), def.rate?.(values) ?? 1);
  const onChange = (name: string, v: number) => {
    set(name, spec.name === 'lens' && name === 'focal' && v === 0 ? 1 : v);
    if (RESTARTS.has(spec.name)) clock.reset();
  };
  const moving = def.duration(values) > 0;
  const { t } = clock;
  return (
    <div className="art-sim">
      <Picture name={spec.name} p={values} t={t} label={label} expanded={expanded} />
      {moving && (
        <div className="art-play">
          <Btn primary onClick={clock.toggle}>{clock.playing ? 'Pause' : t >= def.duration(values) ? 'Play again' : t > 0 ? 'Carry on' : 'Play'}</Btn>
          {t > 0 && <Btn onClick={clock.reset}>Back to the start</Btn>}
        </div>
      )}
      <Readouts items={def.readouts(values, t)} />
      <Sliders params={spec.params.filter((x) => x.name !== 'standing')} values={values} onChange={onChange} />
      {spec.params.some((x) => x.name === 'standing') && (
        <label className="art-tick"><input type="checkbox" checked={values.standing === 1} onChange={(e) => set('standing', e.target.checked ? 1 : 0)} /> Send wave 2 back the other way</label>
      )}
      <Think>{spec.ask}</Think>
      <Actions ask={`In the ${def.label.toLowerCase()} simulation I set ${spec.params.map((x) => `${x.label.toLowerCase()} ${fmt(values[x.name]!)}${x.unit ? ` ${x.unit}` : ''}`).join(', ')}, and got ${def.readouts(values, t).map((r) => `${r.label.toLowerCase()} ${r.value}`).join(', ')}. Why?`}>
        {moved && <Btn onClick={() => { reset(); clock.reset(); }}>Reset</Btn>}
      </Actions>
    </div>
  );
}

/** Part way between two counted values. */
const between = (at: (i: number) => number, x: number) => {
  const i = Math.max(0, Math.floor(x));
  return at(i) + (at(i + 1) - at(i)) * (x - i);
};

function Picture({ name, p, t, label, expanded }: { name: SimSpec['name']; p: Values; t: number; label: string; expanded: boolean }) {
  const stage = (height: number | ((w: number) => number), children: (w: number, h: number) => ReactNode, cls = '') => <Stage height={height} label={label} expanded={expanded} className={cls}>{children}</Stage>;
  const v = (k: string) => p[k] ?? 0;
  switch (name) {
    case 'projectile': {
      const now = projectile(p, t);
      const width = Math.max(now.range, 4) * 1.08;
      const tall = Math.max(now.top, 2) * 1.15;
      return (
        <Chart label={label} expanded={expanded} height={240} x={[0, width]} y={[0, Math.max(tall, width * 0.28)]} xLabel="Distance (m)" yLabel="Height (m)" lines={[]}
          over={(s) => {
            const at = (time: number) => projectile(p, time);
            const path = (end: number) => Array.from({ length: 61 }, (_, i) => at((end * i) / 60)).map((q) => `${s.x(q.x).toFixed(1)} ${s.y(q.y).toFixed(1)}`).join('L');
            return (
              <>
                <path d={`M${path(now.end)}`} fill="none" stroke="var(--fg-3)" strokeDasharray="3 5" strokeWidth={1.5} />
                <path d={`M${path(Math.min(t, now.end))}`} fill="none" stroke={tone(0)} strokeWidth={2.5} />
                {t === 0 && <Arrow x1={s.x(0)} y1={s.y(v('height'))} x2={s.x(0) + 52 * Math.cos((v('angle') * Math.PI) / 180)} y2={s.y(v('height')) - 52 * Math.sin((v('angle') * Math.PI) / 180)} color={tone(1)} />}
                <circle cx={s.x(now.x)} cy={s.y(now.y)} r={6} fill={tone(1)} />
              </>
            );
          }}
        />
      );
    }
    case 'pendulum':
      return stage(260, (w, h) => {
        const a = pendulumAngle(p, t);
        const wide = v('angle') > 90;
        const top: [number, number] = [w / 2, wide ? h / 2 : 24];
        const L = (wide ? h / 2 - 30 : h - 70) * (0.35 + 0.65 * Math.sqrt(v('length') / 5));
        const at = (x: number): [number, number] => [top[0] + L * Math.sin(x), top[1] + L * Math.cos(x)];
        const bob = at(a);
        const start = (v('angle') * Math.PI) / 180;
        return (
          <>
            <line x1={top[0] - 40} x2={top[0] + 40} y1={top[1]} y2={top[1]} stroke="var(--line-strong)" strokeWidth={4} />
            <path d={`M${at(-start)}A${L} ${L} 0 ${start > Math.PI / 2 ? 1 : 0} 0 ${at(start)}`} fill="none" stroke="var(--fg-3)" strokeDasharray="3 5" />
            <line x1={top[0]} y1={top[1]} x2={bob[0]} y2={bob[1]} stroke="var(--fg-2)" strokeWidth={2} />
            <circle cx={bob[0]} cy={bob[1]} r={14} fill={tone(0)} />
          </>
        );
      });
    case 'spring':
      return (
        <>
          {stage(110, (w, h) => {
            const x = springAt(p, t);
            const rest = w * 0.5;
            const at = rest + x * w * 0.32;
            const coils = 14;
            const pts = Array.from({ length: coils * 2 + 1 }, (_, i) => `${20 + ((at - 44) * i) / (coils * 2)} ${h / 2 + (i === 0 || i === coils * 2 ? 0 : i % 2 ? -12 : 12)}`);
            const r = 16 + 5 * Math.sqrt(v('mass'));
            return (
              <>
                <rect x={8} y={h / 2 - 34} width={12} height={68} fill="var(--line-strong)" />
                <line x1={rest} x2={rest} y1={10} y2={h - 10} stroke="var(--fg-3)" strokeDasharray="3 5" />
                <polyline points={pts.join(' ')} fill="none" stroke="var(--fg-2)" strokeWidth={2} />
                <rect x={at - 24} y={h / 2 - r} width={r * 2} height={r * 2} fill={tone(0)} />
              </>
            );
          })}
          <Chart label="Position over time" height={140} x={[0, Math.max(5, Math.min(30, Math.ceil(t / 5) * 5))]} y={[-v('amplitude') * 1.1, v('amplitude') * 1.1]} xLabel="Time (s)" lines={[{ label: 'position', tone: 0, at: (x) => springAt(p, x) }]} over={(s) => <circle cx={s.x(t)} cy={s.y(springAt(p, t))} r={5} fill={tone(1)} />} />
        </>
      );
    case 'waves': {
      const reach = Math.max(0.5, v('amp1') + v('amp2')) * 1.1;
      return (
        <>
          <Chart label={label} expanded={expanded} height={230} x={[0, 4]} y={[-reach, reach]} lines={[{ label: 'wave 1', tone: 0, dashed: true, at: (x) => waveAt(p, x, t)[0] }, { label: 'wave 2', tone: 1, dashed: true, at: (x) => waveAt(p, x, t)[1] }, { label: 'together', tone: 2, at: (x) => waveAt(p, x, t)[2] }]} />
          <Legend items={[{ label: 'wave 1', tone: 0, dashed: true }, { label: 'wave 2', tone: 1, dashed: true }, { label: 'added together', tone: 2 }]} />
        </>
      );
    }
    case 'orbit':
      return stage((w) => Math.min(300, w * 0.75), (w, h) => {
        const a = v('distance');
        const e = v('eccentricity');
        const b = a * Math.sqrt(1 - e * e);
        const k = Math.min((w - 50) / (2 * a), (h - 40) / (2 * b));
        const cx = w / 2;
        const X = (x: number) => cx + (x + a * e) * k;
        const Y = (y: number) => h / 2 - y * k;
        const now = orbitAt(p, t);
        const slices = 8;
        return (
          <>
            {Array.from({ length: slices }, (_, n) => {
              const pts = Array.from({ length: 13 }, (_, i) => orbitAt(p, (now.period * (n + i / 12)) / slices));
              return <path key={n} d={`M${X(0)} ${Y(0)}L${pts.map((q) => `${X(q.x)} ${Y(q.y)}`).join('L')}Z`} fill={tone(0)} opacity={n % 2 ? 0.07 : 0.2} />;
            })}
            <ellipse cx={cx} cy={h / 2} rx={a * k} ry={b * k} fill="none" stroke="var(--fg-3)" />
            <circle cx={X(0)} cy={Y(0)} r={10} fill={tone(4)} />
            <circle cx={X(now.x)} cy={Y(now.y)} r={6} fill={tone(0)} />
          </>
        );
      });
    case 'gas':
      return stage(230, (w, h) => {
        const side = Math.sqrt(v('volume')) / 7;
        const [bw, bh] = [(w - 20) * side, (h - 20) * side];
        const [bx, by] = [(w - bw) / 2, h - 10 - bh];
        const hot = (v('temperature') - 50) / 850;
        return (
          <>
            <rect x={bx - 4} y={by - 4} width={bw + 8} height={bh + 8} fill="none" stroke="var(--fg-2)" strokeWidth={3} />
            {gasParticles(p, t).map(([x, y], i) => <circle key={i} cx={bx + 4 + x * (bw - 8)} cy={by + 4 + y * (bh - 8)} r={3} fill={`color-mix(in srgb, ${tone(1)} ${Math.round(hot * 100)}%, ${tone(0)})`} />)}
          </>
        );
      });
    case 'lens':
      return stage(250, (w, h) => {
        const f = v('focal') || 1;
        const d = v('distance');
        const tall = v('height');
        const img = lensImage({ ...p, focal: f });
        const far = img.none ? 0 : Math.abs(img.di);
        const k = Math.min((w / 2 - 14) / Math.max(d, Math.min(far, 60), Math.abs(f) * 1.2), (h / 2 - 16) / Math.max(tall, Math.min(Math.abs(img.m) * tall, 14)));
        const [ox, oy] = [w / 2, h / 2];
        const X = (x: number) => ox + x * k;
        const Y = (y: number) => oy - y * k;
        const tip: [number, number] = [X(-d), Y(tall)];
        const image: [number, number] | null = img.none ? null : [X(img.di), Y(img.m * tall)];
        const ray = (i: number, hy: number, slope: number) => {
          // From the object's tip to the lens, then on; virtual images are traced back, dashed.
          const end: [number, number] = [w, oy - hy + slope * (w - ox)];
          return (
            <g key={i} fill="none" stroke={tone(i)} strokeWidth={1.5}>
              <path d={`M${tip}L${ox} ${oy - hy}L${end}`} />
              {image && !img.real && <path d={`M${ox} ${oy - hy}L${image}`} strokeDasharray="3 4" opacity={0.7} />}
            </g>
          );
        };
        const through = (hy: number) => (image ? (oy - hy - image[1]) / (ox - image[0]) : (oy - 0 - tip[1]) / (ox - tip[0]));
        return (
          <>
            <line x1={0} x2={w} y1={oy} y2={oy} stroke="var(--line-strong)" />
            <ellipse cx={ox} cy={oy} rx={f > 0 ? 8 : 4} ry={h / 2 - 12} fill={tone(0)} opacity={0.25} stroke={tone(0)} />
            {[-1, 1].map((s) => <g key={s}><circle cx={X(s * f)} cy={oy} r={3} fill="var(--fg-2)" /><text className="art-label" x={X(s * f)} y={oy + 16} textAnchor="middle">F</text></g>)}
            {ray(1, tall * k, through(tall * k))}
            {ray(2, 0, through(0))}
            <Arrow x1={X(-d)} y1={oy} x2={tip[0]} y2={tip[1]} color="var(--fg)" width={3} />
            {image && <Arrow x1={image[0]} y1={oy} x2={image[0]} y2={image[1]} color={tone(3)} width={3} dashed={!img.real} />}
            <text className="art-label" x={Math.max(30, X(-d))} y={tip[1] - 8} textAnchor="middle">object</text>
            {image && image[0] > 0 && image[0] < w && <text className="art-label" x={Math.min(w - 30, Math.max(30, image[0]))} y={img.m > 0 ? Math.max(14, image[1] - 8) : Math.min(h - 6, image[1] + 18)} textAnchor="middle">image</text>}
          </>
        );
      });
    case 'collision':
      return stage(130, (w, h) => {
        const c = collide(p);
        const [r1, r2] = [14 + 4 * Math.sqrt(v('m1')), 14 + 4 * Math.sqrt(v('m2'))];
        const meet = 2;
        const hits = v('v1') > v('v2');
        const s = (w * 0.5) / 12;
        const k = hits ? t - meet : t;
        const [u1, u2] = k > 0 && hits ? [c.u1, c.u2] : [v('v1'), v('v2')];
        const spread = hits ? 0 : 60;
        const x1 = w / 2 - r1 - spread + u1 * k * s;
        const x2 = w / 2 + r2 + spread + u2 * k * s;
        const y = h - 24;
        return (
          <>
            <line x1={0} x2={w} y1={y} y2={y} stroke="var(--line-strong)" strokeWidth={2} />
            {([[x1, r1, 0, u1], [x2, r2, 1, u2]] as const).map(([x, r, i, u]) => (
              <g key={i}>
                <circle cx={x} cy={y - r} r={r} fill={tone(i)} />
                <text className="art-ball" x={x} y={y - r + 4} textAnchor="middle">{i + 1}</text>
                {Math.abs(u) > 0.01 && <Arrow x1={x} y1={y - r * 2 - 10} x2={x + u * 12} y2={y - r * 2 - 10} color="var(--fg-2)" width={2} />}
              </g>
            ))}
          </>
        );
      });
    case 'decay': {
      const there = undecayed(p, t);
      const end = 5 * v('halfLife');
      return (
        <>
          {stage(190, (w, h) => {
            const cols = Math.ceil(Math.sqrt((DECAY_NUCLEI * w) / h));
            const g = Math.min(w / cols, h / Math.ceil(DECAY_NUCLEI / cols));
            const left = (w - cols * g) / 2;
            return there.map((on, i) => <circle key={i} cx={left + ((i % cols) + 0.5) * g} cy={(Math.floor(i / cols) + 0.5) * g} r={g * 0.32} fill={on ? tone(0) : 'var(--line-strong)'} />);
          })}
          <Chart label="Nuclei left over time" height={140} x={[0, end]} y={[0, DECAY_NUCLEI]} xLabel="Time (s)" yLabel="Nuclei left" lines={[{ label: 'predicted', tone: 0, dashed: true, at: (x) => DECAY_NUCLEI * 2 ** (-x / v('halfLife')) }, { label: 'counted', tone: 1, at: (x) => (x <= t ? undecayed(p, x).filter(Boolean).length : Number.NaN) }]} />
        </>
      );
    }
    case 'epidemic': {
      const e = epidemic(p);
      const at = (xs: number[]) => (x: number) => between((i) => xs[Math.min(xs.length - 1, i)] ?? 0, x) * 100;
      return (
        <>
          <Chart label={label} expanded={expanded} height={230} x={[0, 180]} y={[0, 100]} xLabel="Days" yLabel="% of everyone" lines={[{ label: 'Could catch it', tone: 0, at: at(e.s) }, { label: 'Ill', tone: 1, at: at(e.i) }, { label: 'Over it', tone: 2, at: at(e.r) }]} />
          <Legend items={[{ label: 'Could catch it', tone: 0 }, { label: 'Ill', tone: 1 }, { label: 'Over it', tone: 2 }]} />
        </>
      );
    }
    case 'predator': {
      const pts = predatorPrey(p);
      const top = Math.max(...pts.flat()) * 1.08;
      const at = (k: 0 | 1) => (x: number) => between((i) => pts[Math.min(pts.length - 1, i)]![k], x * 10);
      return (
        <>
          <Chart label={label} expanded={expanded} height={230} x={[0, 50]} y={[0, top]} xLabel="Time" yLabel="How many" lines={[{ label: 'Prey', tone: 2, at: at(0) }, { label: 'Predators', tone: 1, at: at(1) }]} />
          <Legend items={[{ label: 'Prey', tone: 2 }, { label: 'Predators', tone: 1 }]} />
        </>
      );
    }
    case 'titration': {
      const eq = equivalence(p);
      const ml = v('ml');
      const ph = titrationPh(p, ml);
      return (
        <>
          <Chart label={label} expanded={expanded} height={240} x={[0, 60]} y={[0, 14]} xLabel={`Base added to ${ACID_ML} mL of acid (mL)`} yLabel="pH" lines={[{ label: 'pH', tone: 0, at: (x) => titrationPh(p, x) }]}
            over={(s) => (
              <>
                {eq <= 60 && <line x1={s.x(eq)} x2={s.x(eq)} y1={s.top} y2={s.bottom} stroke="var(--fg-3)" strokeDasharray="3 5" />}
                <circle cx={s.x(ml)} cy={s.y(ph)} r={6} fill={tone(1)} />
              </>
            )}
          />
          <div className="art-flask" style={{ background: `color-mix(in srgb, #ff4fa3 ${Math.round(Math.min(1, Math.max(0, (ph - 8) / 2)) * 80)}%, var(--card-strong))` }}>{ph >= 8.2 ? 'Phenolphthalein turns pink' : 'Phenolphthalein stays clear'}</div>
        </>
      );
    }
  }
}

// --- forces --------------------------------------------------------------------------------

function Forces(props: ViewProps) {
  const spec = useParsed(parseForces, props);
  const [changed, setChanged] = useKept<Readonly<Record<string, number>>>('forces', {});
  const [chain, setChain] = useKept('chain', false);
  if (!spec) return null;
  const now = spec.forces.map((f, i) => ({ ...f, size: changed[`s${i}`] ?? f.size, angle: changed[`a${i}`] ?? f.angle }));
  const net = netForce(now);
  const biggest = Math.max(...now.map((f) => f.size), net.size, 1e-9);
  const balanced = net.size < biggest * 0.01;
  const reach = chain ? Math.max(biggest, ...now.map((_, i) => netForce(now.slice(0, i + 1)).size)) : biggest;
  const vec = (f: { size: number; angle: number }) => [f.size * Math.cos((f.angle * Math.PI) / 180), f.size * Math.sin((f.angle * Math.PI) / 180)] as const;
  return (
    <div>
      <Stage label={props.label} expanded={props.expanded} height={(w) => Math.min(320, Math.max(230, w * 0.6))} className="is-dots">
        {(w, h) => {
          const k = (Math.min(w, h * 1.25) / 2 - 46) / reach;
          const [cx, cy] = [w / 2, h / 2];
          let [x, y] = [cx, cy];
          return (
            <>
              {!chain && <rect x={cx - 17} y={cy - 17} width={34} height={34} fill="var(--card-strong)" stroke="var(--fg-2)" />}
              {now.map((f, i) => {
                const [fx, fy] = vec(f);
                const [x1, y1] = chain ? [x, y] : [cx, cy];
                const [x2, y2] = [x1 + fx * k, y1 - fy * k];
                [x, y] = [x2, y2];
                const d = Math.hypot(fx, fy) || 1;
                const tx = Math.max(24, Math.min(w - 24, x2 + (fx / d) * 18));
                return (
                  <g key={i}>
                    <Arrow x1={x1} y1={y1} x2={x2} y2={y2} color={tone(i)} width={3} />
                    {f.size > 0 && <text className="art-label" x={tx} y={Math.max(12, Math.min(h - 4, y2 - (fy / d) * 14 + 4))} textAnchor={tx > w - 60 ? 'end' : tx < 60 ? 'start' : 'middle'}>{f.label}</text>}
                  </g>
                );
              })}
              {!balanced && <Arrow x1={cx} y1={cy} x2={cx + net.x * k} y2={cy - net.y * k} color="var(--fg)" width={3.5} dashed />}
              {spec.object && !chain && <text className="art-label" x={cx} y={cy + 32} textAnchor="middle">{spec.object}</text>}
            </>
          );
        }}
      </Stage>
      <Readouts items={[
        { label: 'Net', value: balanced ? `0 ${spec.unit} (balanced)` : `${fmt(net.size, 3)} ${spec.unit} at ${fmt(Math.round(net.angle), 3)}°`, tone: balanced ? 'ok' : undefined },
        ...(spec.mass ? [{ label: 'Acceleration', value: balanced ? '0 m/s²' : `${fmt(net.size / spec.mass, 3)} m/s²` }] : [])
      ]} />
      <div className="art-sliders">
        {now.map((f, i) => (
          <div key={i} className="art-pair" style={{ ['--t' as string]: tone(i) }}>
            <Slider label={f.label} min={0} max={spec.forces[i]!.max} step={niceStep(spec.forces[i]!.max)} value={f.size} unit={spec.unit} onChange={(v) => setChanged((c) => ({ ...c, [`s${i}`]: v }))} />
            <Slider label="direction" min={0} max={360} step={5} value={f.angle} unit="°" onChange={(v) => setChanged((c) => ({ ...c, [`a${i}`]: v }))} />
          </div>
        ))}
      </div>
      <Actions ask={`These act on ${spec.object ? `a ${spec.object}` : 'an object'}: ${now.map((f) => `${f.label} ${fmt(f.size)} ${spec.unit} at ${fmt(f.angle)}°`).join(', ')}. The net is ${fmt(net.size, 3)} ${spec.unit}. Show me how to find that with components.`}>
        <Btn onClick={() => setChain(!chain)}>{chain ? 'From the middle' : 'Tip to tail'}</Btn>
        {Object.keys(changed).length > 0 && <Btn onClick={() => setChanged({})}>Reset</Btn>}
      </Actions>
    </div>
  );
}

// --- circuits ----------------------------------------------------------------------------------

type Box = { w: number; h: number };
const PART_W = 92;
const PART_H = 88;
function sizeOf(n: CircuitNode): Box {
  if (n.kind === 'part') return { w: PART_W, h: PART_H };
  const of = n.of.map(sizeOf);
  const sum = (k: 'w' | 'h') => of.reduce((s, b) => s + b[k], 0);
  const most = (k: 'w' | 'h') => Math.max(...of.map((b) => b[k]));
  return n.kind === 'series' ? { w: sum('w'), h: most('h') } : { w: most('w') + 28, h: sum('h') };
}

function Circuit(props: ViewProps) {
  const spec = useParsed(parseCircuit, props);
  const [volts, setVolts] = useKept<number | null>('volts', null);
  const [ohms, setOhms] = useKept<Readonly<Record<number, number>>>('ohms', {});
  const [broken, setBroken] = useKept<readonly number[]>('broken', []);
  const [pick, setPick] = useKept<number | null>('pick', null);
  if (!spec) return null;
  const V = volts ?? spec.volts;
  const of = (id: number, base: number) => ohms[id] ?? base;
  const s = solveCircuit(spec.root, V, (p) => of(p.id, p.ohms), new Set(broken));
  const size = sizeOf(spec.root);
  const brightest = Math.max(1e-9, ...[...s.parts.values()].map((x) => x.watts));
  const W = Math.max(size.w + 60, 240);
  const H = size.h + 92;
  const part = pick === null ? null : spec.parts.find((x) => x.id === pick);
  const state = part && s.parts.get(part.id);
  const num = (x: number, unit: string) => (x !== 0 && Math.abs(x) < 0.1 && unit !== 'Ω' ? `${fmt(x * 1000, 3)} m${unit}` : `${fmt(x, 3)} ${unit}`);
  const draw = (n: CircuitNode, x: number, y: number, w: number): ReactNode => {
    // Centred in the width it's given, wires run out to both sides.
    const b = sizeOf(n);
    const left = x + (w - b.w) / 2;
    const lead = <><line x1={x} x2={left} y1={y} y2={y} className="art-wire" /><line x1={left + b.w} x2={x + w} y1={y} y2={y} className="art-wire" /></>;
    if (n.kind === 'part') {
      const st = s.parts.get(n.id)!;
      const gone = broken.includes(n.id);
      const toggle = () => setPick(pick === n.id ? null : n.id);
      const cx = left + PART_W / 2;
      return (
        <g key={n.id}>
          {lead}
          <line x1={left} x2={cx - 22} y1={y} y2={y} className="art-wire" />
          <line x1={cx + 22} x2={left + PART_W} y1={y} y2={y} className="art-wire" />
          <g className={`art-part${pick === n.id ? ' is-on' : ''}`} role="button" tabIndex={0} aria-pressed={pick === n.id} aria-label={`${n.label}: ${num(of(n.id, n.ohms), 'Ω')}, ${num(st.volts, 'V')}, ${num(st.amps, 'A')}${gone ? ', removed' : ''}`} onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>
            <rect x={cx - 30} y={y - 30} width={60} height={60} fill="transparent" />
            {gone ? <g className="art-wire"><line x1={cx - 22} y1={y} x2={cx - 8} y2={y - 12} /><circle cx={cx + 22} cy={y} r={2.5} /></g> : spec.lamps ? (
              <>
                <circle cx={cx} cy={y} r={26} fill={tone(4)} opacity={(st.watts / brightest) * 0.55} />
                <circle cx={cx} cy={y} r={15} fill={`color-mix(in srgb, ${tone(4)} ${Math.round((st.watts / brightest) * 100)}%, var(--stage))`} stroke="var(--fg)" strokeWidth={1.5} />
                <path d={`M${cx - 10.5} ${y - 10.5}L${cx + 10.5} ${y + 10.5}M${cx + 10.5} ${y - 10.5}L${cx - 10.5} ${y + 10.5}`} stroke="var(--fg)" strokeWidth={1.5} />
                <path d={`M${cx - 22} ${y}H${cx - 15}M${cx + 15} ${y}H${cx + 22}`} className="art-wire" />
              </>
            ) : <path d={`M${cx - 22} ${y}l4 -9 7 18 7 -18 7 18 7 -18 7 18 5 -9`} fill="none" stroke="var(--fg)" strokeWidth={2} />}
            <text className="art-label" x={cx} y={y - (spec.lamps ? 32 : 18)} textAnchor="middle">{n.label}</text>
            <text className="art-label is-sub" x={cx} y={y + (spec.lamps ? 40 : 26)} textAnchor="middle">{num(st.amps, 'A')}</text>
          </g>
        </g>
      );
    }
    if (n.kind === 'series') {
      let at = left;
      return <g key={`s${x},${y}`}>{lead}{n.of.map((c) => { const cw = sizeOf(c).w; const g = draw(c, at, y, cw); at += cw; return g; })}</g>;
    }
    let top = y - b.h / 2;
    const ys = n.of.map((c) => { const ch = sizeOf(c).h; const mid = top + ch / 2; top += ch; return mid; });
    return (
      <g key={`p${x},${y}`}>
        {lead}
        <line x1={left} x2={left} y1={ys[0]} y2={ys[ys.length - 1]} className="art-wire" />
        <line x1={left + b.w} x2={left + b.w} y1={ys[0]} y2={ys[ys.length - 1]} className="art-wire" />
        <circle cx={left} cy={y} r={3} fill="var(--fg)" /><circle cx={left + b.w} cy={y} r={3} fill="var(--fg)" />
        {n.of.map((c, i) => draw(c, left, ys[i]!, b.w))}
      </g>
    );
  };
  const mid = 24 + size.h / 2;
  const by = H - 30;
  return (
    <div>
      <div className="art-stage is-scroll">
        <svg className="art-circuit" viewBox={`0 0 ${W} ${H}`} style={{ maxWidth: W * (props.expanded ? 1.6 : 1.15), minWidth: Math.min(W, 460) }} role="group" aria-label={props.label}>
          <path d={`M14 ${mid}V${by}H${W / 2 - 9}M${W / 2 + 9} ${by}H${W - 14}V${mid}`} className="art-wire" fill="none" />
          <path d={`M${W / 2 - 9} ${by - 13}V${by + 13}`} className="art-wire" strokeWidth={2} /><path d={`M${W / 2 + 9} ${by - 7}V${by + 7}`} stroke="var(--fg)" strokeWidth={5} />
          <text className="art-label" x={W / 2 + 20} y={by - 8}>{num(V, 'V')}</text>
          <text className="art-label is-sub" x={W / 2 - 18} y={by - 8} textAnchor="end">{num(s.amps, 'A')} →</text>
          {draw(spec.root, 14, mid, W - 28)}
        </svg>
      </div>
      <Readouts items={[{ label: 'Total resistance', value: Number.isFinite(s.ohms) ? num(s.ohms, 'Ω') : 'broken circuit' }, { label: 'Current from the battery', value: num(s.amps, 'A') }, { label: 'Total power', value: num(V * s.amps, 'W') }]} />
      <div className="art-sliders">
        <Slider label="Battery" min={0} max={Math.max(24, spec.volts * 2)} step={niceStep(Math.max(24, spec.volts * 2))} value={V} unit="V" onChange={setVolts} />
        {part && <Slider label={`${part.label} resistance`} min={niceStep(part.ohms * 3)} max={part.ohms * 3} step={niceStep(part.ohms * 3)} value={of(part.id, part.ohms)} unit="Ω" onChange={(v) => setOhms({ ...ohms, [part.id]: v })} />}
      </div>
      {part && state && <p className="art-note"><strong>{part.label}.</strong> {broken.includes(part.id) ? 'Removed: nothing flows here.' : `${num(state.volts, 'V')} across it, ${num(state.amps, 'A')} through it, ${num(state.watts, 'W')}.`}</p>}
      {!part && <p className="art-count">Tap a part to change it or take it out.</p>}
      <Actions ask={`In this ${V} V circuit (${spec.parts.map((x) => `${x.label} ${fmt(of(x.id, x.ohms))} Ω${broken.includes(x.id) ? ', removed' : ''}`).join('; ')}), the battery gives ${fmt(s.amps, 3)} A. Explain how to work out the current in each part.`}>
        {part && <Btn onClick={() => setBroken(broken.includes(part.id) ? broken.filter((x) => x !== part.id) : [...broken, part.id])}>{broken.includes(part.id) ? `Put ${part.label} back` : `Take out ${part.label}`}</Btn>}
        {(volts !== null || Object.keys(ohms).length > 0 || broken.length > 0) && <Btn onClick={() => { setVolts(null); setOhms({}); setBroken([]); }}>Reset</Btn>}
      </Actions>
    </div>
  );
}

const VIEWS: Partial<Record<ArtifactProps['kind'], (p: ViewProps) => ReactNode>> = { sim: Sim, forces: Forces, circuit: Circuit };

export default function PhysicsArtifact({ kind, ...props }: ArtifactProps) {
  const View = VIEWS[kind];
  return View ? <View {...props} /> : null;
}

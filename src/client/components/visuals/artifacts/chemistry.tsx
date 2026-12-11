import { useRef, type PointerEvent, type ReactNode } from 'react';
import { atomCount, parseElements, parseEnergy, parseReaction, parseShape, prettyFormula, speedUp, yieldOf, type Trend, type Vec } from '../../../visuals/artifacts/chemistry';
import { electrons, element, ELEMENTS, type Element } from '../../../visuals/artifacts/elements';
import { fmt } from '../../../visuals/artifacts/read';
import { parseMolecule, type Atom } from '../../../visuals/artifacts/smiles';
import { Actions, Arrow, Btn, Chart, Readouts, Seg, Slider, Stage, tone, useKept, useParsed, type ArtifactProps, type ViewProps } from './shared';

/** The colours chemists use, darkened or lightened to read on either theme. */
const ATOM: Record<string, string> = { O: '#e5484d', N: '#4a7dff', S: '#c99a00', P: '#e07b1f', F: '#2fa84f', Cl: '#2fa84f', Br: '#a5472f', I: '#8b45c9', B: '#c77f6a', H: 'var(--fg-2)' };
const atomColor = (el: string) => ATOM[el] ?? 'var(--fg)';

// --- molecules ---------------------------------------------------------------------------------

function MoleculeView(props: ViewProps) {
  const spec = useParsed(parseMolecule, props);
  const [on, setOn] = useKept<string | null>('group', null);
  const [all, setAll] = useKept('all', false);
  if (!spec) return null;
  const { atoms, bonds, rings, groups } = spec.molecule;
  const lit = new Set(groups.find((g) => g.name === on)?.atoms ?? []);
  const links = atoms.map((_, i) => bonds.filter((b) => b.a === i || b.b === i));
  const shown = (a: Atom, i: number) => all || a.el !== 'C' || a.charge !== 0 || links[i]!.length === 0;
  const xs = atoms.map((a) => a.x);
  const ys = atoms.map((a) => a.y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sub = (n: number) => (n > 1 ? [...String(n)].map((d) => '₀₁₂₃₄₅₆₇₈₉'[Number(d)]).join('') : '');
  const ringOf = (a: number, b: number) => rings.find((r) => r.includes(a) && r.includes(b));
  return (
    <div>
      <Stage label={`${props.label}, ${spec.molecule.formula}`} expanded={props.expanded} height={(w) => Math.min(320, Math.max(130, (y1 - y0) * Math.min(46, (w - 70) / Math.max(1, x1 - x0)) + 80))}>
        {(w, h) => {
          const k = Math.min(props.expanded ? 72 : 46, (w - 70) / Math.max(0.01, x1 - x0), (h - 60) / Math.max(0.01, y1 - y0));
          const X = (i: number) => w / 2 + (atoms[i]!.x - (x0 + x1) / 2) * k;
          const Y = (i: number) => h / 2 - (atoms[i]!.y - (y0 + y1) / 2) * k;
          const size = Math.max(9, Math.min(15, k * 0.36));
          return (
            <>
              {[...lit].map((i) => <circle key={i} cx={X(i)} cy={Y(i)} r={k * 0.42} fill={tone(4)} opacity={0.45} />)}
              {bonds.map((b, i) => {
                const [ax, ay, bx, by] = [X(b.a), Y(b.a), X(b.b), Y(b.b)];
                const d = Math.hypot(bx - ax, by - ay) || 1;
                const [ux, uy] = [(bx - ax) / d, (by - ay) / d];
                const gap = (n: number) => (shown(atoms[n]!, n) ? size * 0.75 : 0);
                const [sx, sy, ex, ey] = [ax + ux * gap(b.a), ay + uy * gap(b.a), bx - ux * gap(b.b), by - uy * gap(b.b)];
                const line = (off: number, trim = 0) => <line key={off} x1={sx - uy * off + ux * trim} y1={sy + ux * off + uy * trim} x2={ex - uy * off - ux * trim} y2={ey + ux * off - uy * trim} />;
                const ring = ringOf(b.a, b.b);
                let side = 1;
                if (ring) {
                  // The second line of a ring's double bond goes on the inside.
                  const [mx, my] = [ring.reduce((s, n) => s + X(n), 0) / ring.length, ring.reduce((s, n) => s + Y(n), 0) / ring.length];
                  side = (mx - ax) * -uy + (my - ay) * ux > 0 ? 1 : -1;
                }
                const g = Math.max(2.5, k * 0.1);
                return (
                  <g key={i} stroke="var(--fg)" strokeWidth={1.8} strokeLinecap="round">
                    {b.order === 1 && line(0)}
                    {b.order === 2 && (ring ? [line(0), line(side * g * 1.5, k * 0.12)] : [line(-g * 0.7), line(g * 0.7)])}
                    {b.order === 3 && [line(0), line(-g * 1.2), line(g * 1.2)]}
                  </g>
                );
              })}
              {atoms.map((a, i) => {
                if (!shown(a, i)) return null;
                // Hydrogens go on the side with no bonds.
                const left = links[i]!.length > 0 && links[i]!.every((b) => X(b.a === i ? b.b : b.a) >= X(i) - 1) && links[i]!.some((b) => X(b.a === i ? b.b : b.a) > X(i) + 4);
                const h1 = a.h ? `H${sub(a.h)}` : '';
                const charge = a.charge ? `${Math.abs(a.charge) > 1 ? Math.abs(a.charge) : ''}${a.charge > 0 ? '⁺' : '⁻'}` : '';
                const text = left ? `${h1}${a.el}${charge}` : `${a.el}${h1}${charge}`;
                return <text key={i} className="art-atom" x={X(i) + (left ? size * 0.36 : -size * 0.36)} y={Y(i) + size * 0.36} fontSize={size} textAnchor={left ? 'end' : 'start'} fill={atomColor(a.el)}>{text}</text>;
              })}
            </>
          );
        }}
      </Stage>
      <Readouts items={[{ label: 'Formula', value: spec.molecule.formula }, { label: 'Molar mass', value: `${fmt(spec.molecule.mass, 5)} g/mol` }]} />
      {groups.length > 0 && (
        <div className="art-tags" role="group" aria-label="Functional groups">
          {groups.map((g) => <button key={g.name} type="button" aria-pressed={on === g.name} onClick={() => setOn(on === g.name ? null : g.name)}>{g.name}</button>)}
        </div>
      )}
      {spec.molecule.stereo && <p className="art-count">Drawn flat, without its 3D arrangement.</p>}
      <Actions ask={on ? `What does the ${on.replace(/ ×\d+$/, '').toLowerCase()} in ${spec.name || spec.molecule.formula} do, and how does it react?` : `How does the structure of ${spec.name || spec.molecule.formula} explain its properties?`}>
        <Btn onClick={() => setAll(!all)}>{all ? 'Hide the carbons' : 'Show every atom'}</Btn>
      </Actions>
    </div>
  );
}

// --- shapes ------------------------------------------------------------------------------------

function Shape3D(props: ViewProps) {
  const spec = useParsed(parseShape, props);
  const [turn, setTurn] = useKept<readonly [number, number]>('turn', [0.5, 0.35]);
  const [pairs, setPairs] = useKept('pairs', true);
  const drag = useRef<[number, number] | null>(null);
  if (!spec) return null;
  const [a, b] = turn;
  const rotate = ([x, y, z]: Vec): Vec => {
    const [x2, z2] = [x * Math.cos(a) + z * Math.sin(a), -x * Math.sin(a) + z * Math.cos(a)];
    return [x2, y * Math.cos(b) - z2 * Math.sin(b), y * Math.sin(b) + z2 * Math.cos(b)];
  };
  const spin = (dx: number, dy: number) => setTurn([a + dx, Math.max(-1.5, Math.min(1.5, b + dy))]);
  const parts = [
    ...spec.atoms.map((v, i) => ({ v: rotate(v), el: spec.bonded[i]! })),
    ...(pairs ? spec.pairs.map((v) => ({ v: rotate(v), el: '' })) : []),
    { v: [0, 0, 0] as Vec, el: spec.center }
  ].sort((p, q) => p.v[2] - q.v[2]);
  return (
    <div>
      <div className="art-spin" onPointerDown={(e: PointerEvent) => { drag.current = [e.clientX, e.clientY]; e.currentTarget.setPointerCapture?.(e.pointerId); }}
        onPointerMove={(e: PointerEvent) => { if (drag.current) { spin((e.clientX - drag.current[0]) * 0.01, (e.clientY - drag.current[1]) * 0.01); drag.current = [e.clientX, e.clientY]; } }} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)}>
        <Stage label={`${spec.label}: ${spec.name}`} expanded={props.expanded} height={240} className="is-dots">
          {(w, h) => {
            const R = h * 0.34;
            const P = (v: Vec) => [w / 2 + v[0] * R * (1 + v[2] * 0.12), h / 2 - v[1] * R * (1 + v[2] * 0.12)] as const;
            return parts.map(({ v, el }, i) => {
              const [x, y] = P(v);
              // Bonds leave from the edge of the middle atom, so near ones don't cross its name.
              const [x0, y0] = P([v[0] * 0.28, v[1] * 0.28, v[2] * 0.28]);
              const mid = el === spec.center && Math.hypot(...v) === 0;
              if (!el) return (
                <g key={i} opacity={0.85}>
                  <line x1={x0} y1={y0} x2={x} y2={y} stroke={tone(3)} strokeDasharray="3 4" />
                  <ellipse cx={x} cy={y} rx={h * 0.075} ry={h * 0.055} fill={tone(3)} opacity={0.35} />
                  <circle cx={x - 5} cy={y} r={2.5} fill={tone(3)} /><circle cx={x + 5} cy={y} r={2.5} fill={tone(3)} />
                </g>
              );
              const r = h * (mid ? 0.1 : el === 'H' ? 0.06 : 0.082) * (1 + v[2] * 0.18);
              return (
                <g key={i}>
                  {!mid && <line x1={x0} y1={y0} x2={x} y2={y} stroke="var(--fg-2)" strokeWidth={5 + v[2] * 2} />}
                  <circle cx={x} cy={y} r={r} fill={mid ? 'var(--fg)' : el === 'H' ? 'var(--card-strong)' : atomColor(el)} stroke="var(--stage)" strokeWidth={1.5} />
                  <text className="art-ball" x={x} y={y + 4.5} textAnchor="middle" style={{ fill: mid ? 'var(--stage)' : el === 'H' ? 'var(--fg)' : '#fff' }}>{el}</text>
                </g>
              );
            });
          }}
        </Stage>
      </div>
      <Readouts items={[{ label: 'Shape', value: spec.name }, { label: 'Bond angle', value: spec.angle }, { label: 'Electron groups', value: `${spec.bonded.length + spec.lone} (${spec.domains}${spec.lone ? `, ${spec.lone} lone` : ''})` }, { label: 'Hybridisation', value: spec.hybrid }, ...(spec.polar === null ? [] : [{ label: 'Polar?', value: spec.polar ? 'Yes' : 'No, the pulls cancel' }])]} />
      <Actions ask={`Why is ${spec.label} ${spec.name.toLowerCase()}${spec.polar === null ? '' : spec.polar ? ' and polar' : ' and not polar'}?`}>
        <Btn onClick={() => spin(-0.4, 0)} aria-label="Turn left">←</Btn>
        <Btn onClick={() => spin(0.4, 0)} aria-label="Turn right">→</Btn>
        <Btn onClick={() => spin(0, 0.3)} aria-label="Tilt forward">↓</Btn>
        <Btn onClick={() => spin(0, -0.3)} aria-label="Tilt back">↑</Btn>
        {spec.lone > 0 && <Btn onClick={() => setPairs(!pairs)}>{pairs ? 'Hide lone pairs' : 'Show lone pairs'}</Btn>}
      </Actions>
    </div>
  );
}

// --- reactions ------------------------------------------------------------------------------------

function Reaction(props: ViewProps) {
  const spec = useParsed(parseReaction, props);
  const [c, setC] = useKept<readonly number[]>('coefficients', []);
  const [grams, setGrams] = useKept<Readonly<Record<number, number>>>('grams', {});
  const [amounts, setAmounts] = useKept('amounts', false);
  if (!spec) return null;
  const all = [...spec.left, ...spec.right];
  const now = all.map((_, i) => c[i] ?? 1);
  const counts = atomCount(spec, now);
  const even = counts.every((r) => r.left === r.right);
  const simplest = even && now.every((x, i) => x === spec.answer[i]);
  const set = (i: number, v: number) => setC(now.map((x, j) => (j === i ? Math.max(1, Math.min(99, v)) : x)));
  const g = spec.left.map((s, i) => grams[i] ?? Math.round(s.mass * spec.answer[i]! * 10) / 10);
  const y = yieldOf(spec, g);
  const one = (s: (typeof all)[number], i: number) => (
    <span key={i} className="art-species">
      <span className="art-step">
        <button type="button" onClick={() => set(i, now[i]! - 1)} disabled={now[i]! <= 1} aria-label={`Fewer ${prettyFormula(s)}`}>−</button>
        <output aria-label={`How many ${prettyFormula(s)}`}>{now[i]}</output>
        <button type="button" onClick={() => set(i, now[i]! + 1)} aria-label={`More ${prettyFormula(s)}`}>+</button>
      </span>
      <b>{prettyFormula(s)}</b>
    </span>
  );
  const join = (xs: ReactNode[]) => xs.flatMap((x, i) => (i ? [<i key={`p${i}`}>+</i>, x] : [x]));
  const limits = spec.left.every((s) => s.mass > 0);
  return (
    <div className="art-reaction">
      <div className="art-equation">
        {join(spec.left.map(one))}
        <i className="art-arrow">{spec.reversible ? '⇌' : '→'}</i>
        {join(spec.right.map((s, i) => one(s, spec.left.length + i)))}
      </div>
      <table className="art-tally">
        <thead><tr><td /><th scope="col">Left</th><th scope="col">Right</th></tr></thead>
        <tbody>
          {counts.map((r) => (
            <tr key={r.name} className={r.left === r.right ? 'is-even' : undefined}>
              <th scope="row">{r.name === 'charge' ? 'Charge' : r.name}</th><td>{r.left}</td><td>{r.right}</td><td>{r.left === r.right ? '✓' : r.left < r.right ? 'too few on the left' : 'too few on the right'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p role="status" className={`art-note ${even ? 'is-ok' : 'is-blank'}`}>{simplest ? 'Balanced.' : even ? 'Balanced, but every number can be divided down.' : ''}</p>
      {amounts && simplest && limits && (
        <div className="art-amounts">
          <div className="art-sliders">
            {spec.left.map((s, i) => <Slider key={i} label={`${prettyFormula(s)} you have`} min={0} max={Math.ceil(s.mass * spec.answer[i]! * 3)} step={0.1} value={g[i]!} unit="g" onChange={(v) => setGrams({ ...grams, [i]: v })} />)}
          </div>
          <Readouts items={[{ label: 'Runs out first', value: spec.left.length > 1 ? prettyFormula(spec.left[y.limiting]!) : 'all of it is used' }, ...spec.right.map((s, i) => ({ label: `${prettyFormula(s)} made`, value: `${fmt(y.made[i]!, 4)} g` })), ...spec.left.map((s, i) => ({ s, i })).filter(({ i }) => y.left[i]! > 1e-9).map(({ s, i }) => ({ label: `${prettyFormula(s)} left over`, value: `${fmt(y.left[i]!, 4)} g` }))]} />
        </div>
      )}
      <Actions ask={`${even ? 'What kind of reaction is this, and why does it happen' : 'Give me a hint (not the answer) for balancing this'}: ${spec.left.map((s, i) => `${now[i]} ${prettyFormula(s)}`).join(' + ')} → ${spec.right.map((s, i) => `${now[spec.left.length + i]} ${prettyFormula(s)}`).join(' + ')}?`}>
        {!simplest && <Btn onClick={() => setC(spec.answer)}>Balance it for me</Btn>}
        {simplest && limits && <Btn onClick={() => setAmounts(!amounts)}>{amounts ? 'Hide the amounts' : 'How much is made?'}</Btn>}
        {now.some((x) => x !== 1) && <Btn onClick={() => { setC([]); setAmounts(false); }}>Start over</Btn>}
      </Actions>
    </div>
  );
}

// --- the periodic table ------------------------------------------------------------------------

const TRENDS = [['none', 'Families'], ['electronegativity', 'Electronegativity'], ['radius', 'Radius'], ['mass', 'Mass']] as const;
const valueOf = (e: Element, t: Trend) => (t === 'electronegativity' ? e.en : t === 'radius' ? e.radius : e.mass);
const KINDS = ['alkali metal', 'alkaline earth metal', 'transition metal', 'post-transition metal', 'metalloid', 'reactive nonmetal', 'halogen', 'noble gas', 'lanthanide', 'actinide', 'unknown'];

function Elements(props: ViewProps) {
  const spec = useParsed(parseElements, props);
  const [trend, setTrend] = useKept<'none' | Trend | null>('trend', null);
  const [pick, setPick] = useKept<string | null>('pick', null);
  if (!spec) return null;
  const by = trend ?? spec.trend ?? 'none';
  const at = element(pick ?? spec.pick);
  const values = by === 'none' ? [] : ELEMENTS.map((e) => valueOf(e, by)).filter((v): v is number => v !== null);
  const [lo, hi] = [Math.min(...values), Math.max(...values)];
  const shade = (e: Element) => {
    const v = by === 'none' ? null : valueOf(e, by);
    return by === 'none' ? `color-mix(in srgb, ${tone(KINDS.indexOf(e.kind))} ${e.kind === 'unknown' ? 0 : 20}%, var(--card))` : v === null ? 'var(--card)' : `color-mix(in srgb, ${tone(0)} ${Math.round(8 + ((v - lo) / (hi - lo)) * 72)}%, var(--card))`;
  };
  const cell = (e: Element) => {
    const inner = e.group === null;
    // Lanthanides and actinides in their own two rows.
    const col = inner ? 4 + (e.z - (e.period === 6 ? 57 : 89)) : e.group!;
    const row = inner ? e.period + 3 : e.period;
    const faded = spec.highlight.length > 0 && !spec.highlight.includes(e.symbol);
    return (
      <button key={e.z} type="button" style={{ gridColumn: col, gridRow: row, background: shade(e) }} className={`${faded ? 'is-faded' : ''}${at?.z === e.z ? ' is-on' : ''}`} aria-pressed={at?.z === e.z} aria-label={`${e.name}, ${e.symbol}, number ${e.z}`} onClick={() => setPick(e.symbol)}>
        <small>{e.z}</small>{e.symbol}
      </button>
    );
  };
  const el = at && electrons(at);
  return (
    <div>
      <Seg label="Colour by" options={TRENDS} value={by} onChange={setTrend} />
      <div className="art-ptable-wrap"><div className="art-ptable">{ELEMENTS.map(cell)}</div></div>
      {at && el && (
        <div className="art-element">
          <div className="art-tile" style={{ background: shade(at) }}><small>{at.z}</small><b>{at.symbol}</b></div>
          <div>
            <strong>{at.name}</strong> <span className="art-count">{at.kind}</span>
            <p>{el.core && `[${el.core}] `}{el.outer.map((o) => <span key={o.name}>{o.name}<sup>{o.count}</sup> </span>)}</p>
            <p className="art-count">Shells {el.shells.join(', ')} · {fmt(at.mass, 5)} g/mol{at.en !== null && ` · electronegativity ${at.en}`}{at.radius !== null && ` · radius ${at.radius} pm`}</p>
          </div>
        </div>
      )}
      <Actions ask={by !== 'none' ? `Why does ${by} change the way it does across and down the periodic table?` : at ? `How does ${at.name.toLowerCase()}’s electron arrangement explain how it reacts?` : undefined} />
    </div>
  );
}

// --- energy profiles -----------------------------------------------------------------------------

function Energy(props: ViewProps) {
  const spec = useParsed(parseEnergy, props);
  const [cat, setCat] = useKept('catalyst', false);
  const [back, setBack] = useKept('reverse', false);
  if (!spec) return null;
  const [from, to, left, right] = back ? [spec.products, spec.reactants, spec.right, spec.left] : [spec.reactants, spec.products, spec.left, spec.right];
  // Two half-cosines: flat at both ends, smooth over the top.
  const curve = (peak: number) => (x: number) => {
    if (x < 2) return from;
    if (x > 8) return to;
    const ease = (u: number) => (1 - Math.cos(Math.PI * u)) / 2;
    return x <= 5 ? from + (peak - from) * ease((x - 2) / 3) : to + (peak - to) * ease((8 - x) / 3);
  };
  const withCat = cat && spec.catalyst !== null;
  const peak = withCat ? spec.catalyst! : spec.peak;
  const ea = peak - from;
  const dh = to - from;
  const low = Math.min(from, to);
  const pad = (spec.peak - low) * 0.14;
  const faster = speedUp(spec);
  const u = (n: number) => `${fmt(n, 3)} ${spec.unit}`;
  return (
    <div>
      <Chart label={`${props.label}: activation energy ${u(ea)}, overall change ${u(dh)}`} expanded={props.expanded} height={240} x={[0, 10]} y={[low - pad, spec.peak + pad]} xLabel="As the reaction goes on" noX yLabel={`Energy (${spec.unit})`} lines={[{ label: 'path', tone: 1, dashed: withCat, at: curve(spec.peak) }, ...(withCat ? [{ label: 'with catalyst', tone: 2, at: curve(spec.catalyst!) }] : [])]}
        over={(s) => (
          <g>
            <line x1={s.x(1.5)} x2={s.x(8.6)} y1={s.y(from)} y2={s.y(from)} stroke="var(--fg-3)" strokeDasharray="3 4" />
            <Arrow x1={s.x(5)} y1={s.y(from)} x2={s.x(5)} y2={s.y(peak)} color="var(--fg-2)" width={1.5} />
            <text className="art-label" x={s.x(5) + 7} y={(s.y(from) + s.y(peak)) / 2}>Ea</text>
            {Math.abs(dh) > 1e-9 && <><Arrow x1={s.x(8.5)} y1={s.y(from)} x2={s.x(8.5)} y2={s.y(to)} color="var(--fg-2)" width={1.5} /><text className="art-label" x={s.x(8.5) + 6} y={(s.y(from) + s.y(to)) / 2 + 4}>ΔH</text></>}
            <text className="art-label" x={s.x(0.1)} y={s.y(from) - 7}>{left}</text>
            <text className="art-label" x={s.x(9.9)} y={s.y(to) + (to < from ? 16 : -7)} textAnchor="end">{right}</text>
          </g>
        )}
      />
      <Readouts items={[{ label: 'Activation energy', value: u(ea) }, { label: 'Overall change', value: `${u(dh)} (${dh < 0 ? 'gives out heat' : dh > 0 ? 'takes in heat' : 'no change'})` }, ...(withCat && faster !== null ? [{ label: 'Faster at 25 °C', value: `about ${fmt(faster, 2)} times` }] : [])]} />
      <Actions ask={`This reaction has an activation energy of ${u(ea)} and an overall change of ${u(dh)}. What does that say about how fast it goes and whether it needs heat?`}>
        {spec.catalyst !== null && <Btn onClick={() => setCat(!cat)}>{cat ? 'Without the catalyst' : 'Add the catalyst'}</Btn>}
        <Btn onClick={() => setBack(!back)}>{back ? 'Run it forwards' : 'Run it backwards'}</Btn>
      </Actions>
    </div>
  );
}

const VIEWS: Partial<Record<ArtifactProps['kind'], (p: ViewProps) => ReactNode>> = { molecule: MoleculeView, shape: Shape3D, reaction: Reaction, elements: Elements, energy: Energy };

export default function ChemistryArtifact({ kind, ...props }: ArtifactProps) {
  const View = VIEWS[kind];
  return View ? <View {...props} /> : null;
}

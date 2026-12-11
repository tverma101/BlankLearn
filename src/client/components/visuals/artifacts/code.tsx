import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react';
import { evalLogic, logicParts, logicRows, logicText, parseLogic, parseTrace } from '../../../visuals/artifacts/code';
import { Highlight } from '../../CodeBlock';
import { Actions, Btn, Rich, Slider, tone, useKept, useParsed, type ArtifactProps, type ViewProps } from './shared';

function Trace(props: ViewProps) {
  const spec = useParsed(parseTrace, props);
  const [at, setAt] = useKept('at', 0);
  /** Steps whose question has been answered. */
  const [told, setTold] = useKept<readonly number[]>('told', []);
  const [playing, setPlaying] = useState(false);
  const steps = spec?.steps ?? [];
  const last = steps.length - 1;
  const step = steps[Math.min(at, Math.max(0, last))];
  const asking = Boolean(step?.ask) && !told.includes(at);
  useEffect(() => {
    if (!playing) return;
    if (at >= last || asking) {
      setPlaying(false);
      return;
    }
    const id = setTimeout(() => setAt(at + 1), 1100);
    return () => clearTimeout(id);
  }, [playing, at, last, asking, setAt]);
  if (!spec || !step) return null;
  const go = (n: number) => {
    setPlaying(false);
    setAt(Math.max(0, Math.min(last, n)));
  };
  const onKey = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      go(at + (e.key === 'ArrowRight' ? 1 : -1));
    }
  };
  // Until the learner has guessed, the panel shows how things stood the step before.
  const before = steps[at - 1];
  const vars = asking ? (before?.vars ?? []) : step.vars;
  const cells = asking ? (before?.list ?? null) : step.list;
  const out = steps.slice(0, asking ? at : at + 1).map((s) => s.out).filter(Boolean).join('\n');
  return (
    <div className="art-trace" onKeyDown={onKey}>
      {spec.code.length > 0 && (
        <pre className="art-code"><code>
          {spec.code.map((line, i) => (
            <span key={i} className={`art-line${step.line === i + 1 ? ' is-on' : ''}`} aria-current={step.line === i + 1 ? 'step' : undefined}><i aria-hidden="true">{i + 1}</i><Highlight code={line || ' '} lang={spec.lang} />{'\n'}</span>
          ))}
        </code></pre>
      )}
      {cells && (
        <div className="art-cells">
          {cells.map((c, i) => <span key={i} className={!asking && step.mark.includes(i) ? 'is-on' : undefined}>{c}<small>{i}</small></span>)}
        </div>
      )}
      {vars.length > 0 && (
        <dl className="art-vars">
          {vars.map(([k, v]) => <div key={k} className={!asking && step.changed.includes(k) ? 'is-changed' : undefined}><dt>{k}</dt><dd>{v}</dd></div>)}
        </dl>
      )}
      {out && <pre className="art-out" aria-label="Printed so far">{out}</pre>}
      <div aria-live="polite">
        {asking ? (
          <div className="art-think">
            <Rich>{step.ask}</Rich>
            <Btn primary onClick={() => setTold([...told, at])}>Check my guess</Btn>
          </div>
        ) : step.note && <p className="art-note"><Rich>{step.note}</Rich></p>}
      </div>
      <Slider label={`Step ${at + 1} of ${steps.length}`} min={0} max={Math.max(0, last)} step={1} value={Math.min(at, last)} show="" onChange={go} />
      <Actions ask={`In this code trace, I don’t follow step ${at + 1}${step.line ? ` (line ${step.line}: \`${spec.code[step.line - 1]?.trim()}\`)` : ''}. What happens there, and why?`}>
        <Btn onClick={() => go(at - 1)} disabled={at === 0} aria-label="Previous step">←</Btn>
        <Btn primary={!asking} onClick={() => go(at + 1)} disabled={at >= last} aria-label="Next step">Next →</Btn>
        <Btn onClick={() => { if (!playing && at >= last) setAt(0); setPlaying(!playing); }}>{playing ? 'Pause' : 'Play'}</Btn>
      </Actions>
    </div>
  );
}

function Logic(props: ViewProps) {
  const spec = useParsed(parseLogic, props);
  const [row, setRow] = useKept('row', 0);
  const [test, setTest] = useKept('test', false);
  const [guess, setGuess] = useKept<Readonly<Record<number, boolean>>>('guess', {});
  if (!spec) return null;
  const rows = logicRows(spec.vars);
  const parts = spec.exprs.length === 1 ? logicParts(spec.exprs[0]!.tree) : spec.exprs.map((e) => e.tree);
  const results = rows.map((r) => spec.exprs.map((e) => evalLogic(e.tree, r)));
  const same = spec.exprs.length > 1 && results.every((r) => r.every((x) => x === r[0]));
  const first = results.map((r) => r[0]!);
  const words = spec.exprs.length > 1 ? (same ? 'The same in every row: they are equivalent.' : `Different in ${results.filter((r) => r.some((x) => x !== r[0])).length} of ${rows.length} rows, so they are not equivalent.`) : first.every(Boolean) ? 'Always true (a tautology).' : first.some(Boolean) ? '' : 'Never true (a contradiction).';
  const mark = (x: boolean) => <span className={x ? 'is-true' : 'is-false'}>{x ? 'T' : 'F'}</span>;
  const answered = rows.filter((_, i) => guess[i] !== undefined).length;
  const right = rows.filter((_, i) => guess[i] === first[i]).length;
  const cols = test ? [spec.exprs[0]!.tree] : parts;
  return (
    <div className="art-logic">
      <div className="art-row" role="group" aria-label="Inputs">
        {spec.vars.map((v) => (
          <button key={v} type="button" className="art-switch" aria-pressed={rows[row]![v]} onClick={() => { const next = { ...rows[row]!, [v]: !rows[row]![v] }; setRow(rows.findIndex((r) => spec.vars.every((x) => r[x] === next[x]))); }}>{v} = {rows[row]![v] ? 'T' : 'F'}</button>
        ))}
        {!test && spec.exprs.map((e, i) => <span key={i} className="art-result">{e.text} = {mark(results[row]![i]!)}</span>)}
      </div>
      <div className="vis-table-wrap">
        <table>
          <thead><tr>{spec.vars.map((v) => <th key={v} scope="col">{v}</th>)}{cols.map((t, i) => <th key={i} scope="col" style={spec.exprs.length > 1 ? { ['--t' as string]: tone(i) } : undefined}>{logicText(t)}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={`${i === row ? 'is-on' : ''}${!test && spec.exprs.length > 1 && results[i]!.some((x) => x !== results[i]![0]) ? ' is-odd' : ''}`}>
                {spec.vars.map((v) => <td key={v}>{mark(r[v]!)}</td>)}
                {cols.map((t, k) => (
                  <td key={k}>
                    {test ? (guess[i] === undefined ? (
                      <span className="art-guess"><button type="button" aria-label={`Row ${i + 1} is true`} onClick={() => setGuess({ ...guess, [i]: true })}>T</button><button type="button" aria-label={`Row ${i + 1} is false`} onClick={() => setGuess({ ...guess, [i]: false })}>F</button></span>
                    ) : <>{mark(first[i]!)} {guess[i] === first[i] ? '✓' : '✕'}</>) : mark(evalLogic(t, r))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p role="status" className="art-note is-blank">{test ? (answered === rows.length ? `${right} of ${rows.length} right.` : '') : words}</p>
      <Actions ask={spec.exprs.length > 1 ? `Show me, with the laws of logic, whether ${spec.exprs.map((e) => e.text).join(' and ')} are equivalent.` : `Explain ${spec.exprs[0]!.text} in words, with an everyday example.`}>
        <Btn onClick={() => { setTest(!test); setGuess({}); }}>{test ? 'Show the table' : 'Test me'}</Btn>
        {test && answered > 0 && <Btn onClick={() => setGuess({})}>Start over</Btn>}
      </Actions>
    </div>
  );
}

const VIEWS: Partial<Record<ArtifactProps['kind'], (p: ViewProps) => ReactNode>> = { trace: Trace, logic: Logic };

export default function CodeArtifact({ kind, ...props }: ArtifactProps) {
  const View = VIEWS[kind];
  return View ? <View {...props} /> : null;
}

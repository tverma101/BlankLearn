import { type ReactNode } from 'react';
import { hashOf, shuffled } from '../../../visuals/artifacts/read';
import { gapLabel, inPlace, parseAnnotate, parseCheck, parseCompare, parseOrder, parseSort, parseSteps, parseTimeline } from '../../../visuals/artifacts/study';
import Markdown from '../../Markdown';
import { Actions, Btn, Rich, Seg, Tex, tone, useKept, useParsed, type ArtifactProps, type ViewProps } from './shared';

// --- a worked solution, a step at a time ------------------------------------------------------

function Steps(props: ViewProps) {
  const spec = useParsed(parseSteps, props);
  /** Steps on show. */
  const [shown, setShown] = useKept('shown', 0);
  /** Steps whose reason is open. */
  const [open, setOpen] = useKept<readonly number[]>('why', []);
  if (!spec) return null;
  const next = spec.steps[shown];
  const done = shown >= spec.steps.length;
  const toggle = (i: number) => setOpen((o) => (o.includes(i) ? o.filter((x) => x !== i) : [...o, i]));
  return (
    <div className="art-steps">
      {spec.problem && (
        <div className="art-problem">
          <Markdown text={spec.problem} />
        </div>
      )}
      <ol aria-live="polite">
        {spec.steps.slice(0, shown).map((s, i) => (
          <li key={i}>
            <span className="art-num" aria-hidden="true">{i + 1}</span>
            <div>
              {s.say && <p><Rich>{s.say}</Rich></p>}
              {s.math && <Tex tex={s.math} />}
              {s.why && (
                <>
                  <button type="button" className="btn btn-link art-why-btn" aria-expanded={open.includes(i)} onClick={() => toggle(i)}>
                    {open.includes(i) ? 'Hide why' : 'Why?'}
                  </button>
                  {open.includes(i) && <p className="art-why"><Rich>{s.why}</Rich></p>}
                </>
              )}
            </div>
          </li>
        ))}
      </ol>
      {next?.ask && (
        <p className="art-think"><Rich>{next.ask}</Rich></p>
      )}
      {done && spec.answer && (
        <div className="art-answer">
          <span>Answer</span>
          <Markdown text={spec.answer} />
        </div>
      )}
      <Actions ask={done ? `Give me a similar problem to this one to try myself: ${spec.problem || spec.steps[0]?.say || ''}` : shown > 0 ? `I don’t follow step ${shown} (${spec.steps[shown - 1]?.say || spec.steps[shown - 1]?.math}). Can you explain it another way?` : undefined}>
        {!done && (
          <>
            <Btn primary onClick={() => setShown(shown + 1)}>{shown === 0 ? 'Show the first step' : next?.ask ? 'Check my guess' : 'Next step'}</Btn>
            {shown < spec.steps.length - 1 && <Btn onClick={() => setShown(spec.steps.length)}>Show all</Btn>}
          </>
        )}
        {shown > 0 && <Btn onClick={() => { setShown(0); setOpen([]); }}>Start over</Btn>}
        <span className="art-count">{shown} of {spec.steps.length}</span>
      </Actions>
    </div>
  );
}

// --- a quick check ------------------------------------------------------------------------

const SURE = [['guess', 'Guessing'], ['think', 'Think so'], ['sure', 'Certain']] as const;

function Check(props: ViewProps) {
  const spec = useParsed(parseCheck, props);
  const [tried, setTried] = useKept<readonly number[]>('tried', []);
  const [sure, setSure] = useKept<'' | 'guess' | 'think' | 'sure'>('sure', '');
  const [hint, setHint] = useKept('hint', false);
  if (!spec) return null;
  // Shuffled the same way each time: models like to put the right answer first.
  const order = shuffled(spec.choices.length, hashOf(props.source));
  const solved = tried.some((i) => spec.choices[i]?.right);
  const first = tried[0] === undefined ? null : spec.choices[tried[0]];
  const verdict = !solved ? null : !first?.right ? 'Got there.' : sure === 'guess' ? 'Right, though you guessed. Read why, so it sticks.' : 'Right.';
  const surprised = first && !first.right && sure === 'sure';
  return (
    <div className="art-check">
      <div className="art-question"><Markdown text={spec.question} /></div>
      {!tried.length && (
        <div className="art-sure">
          <span>How sure are you?</span>
          <Seg label="How sure are you?" options={SURE} value={sure as 'guess'} onChange={(v) => setSure(sure === v ? '' : v)} />
        </div>
      )}
      <ul className="art-choices">
        {order.map((i, n) => {
          const c = spec.choices[i]!;
          const picked = tried.includes(i);
          return (
            <li key={i}>
              <button type="button" className={picked ? (c.right ? 'is-right' : 'is-wrong') : undefined} disabled={picked || solved} onClick={() => setTried([...tried, i])}>
                <span className="art-letter" aria-hidden="true">{picked ? (c.right ? '✓' : '✕') : String.fromCharCode(65 + n)}</span>
                <span><Rich>{c.text}</Rich></span>
              </button>
              {(picked || (solved && c.why)) && c.why && <p className="art-why"><Rich>{c.why}</Rich></p>}
            </li>
          );
        })}
      </ul>
      <div role="status">
        {surprised && !solved && <p className="art-note is-bad">You were certain, so this one is worth a second look.</p>}
        {verdict && <p className="art-note is-ok"><strong>{verdict}</strong> {spec.why && <Rich>{spec.why}</Rich>}</p>}
        {hint && !solved && <p className="art-note"><Rich>{spec.hint}</Rich></p>}
      </div>
      <Actions ask={tried.length ? `In your question “${spec.question.slice(0, 200)}”, I chose “${first?.text}”${first?.right ? '. Ask me a harder one on the same idea.' : '. Why might someone think that, and what gives it away?'}` : undefined}>
        {spec.hint && !hint && !solved && <Btn onClick={() => setHint(true)}>Hint</Btn>}
        {tried.length > 0 && <Btn onClick={() => { setTried([]); setSure(''); setHint(false); }}>Try again</Btn>}
      </Actions>
    </div>
  );
}

// --- put in order ---------------------------------------------------------------------------

function Order(props: ViewProps) {
  const spec = useParsed(parseOrder, props);
  const [picked, setPicked] = useKept<readonly number[]>('picked', []);
  const [checked, setChecked] = useKept('checked', false);
  if (!spec) return null;
  const n = spec.items.length;
  const left = shuffled(n, hashOf(props.source)).filter((i) => !picked.includes(i));
  const right = inPlace(picked);
  const solved = checked && right === n;
  return (
    <div className="art-order">
      <p className="art-lead">{left.length ? 'Tap them in order, first to last.' : checked ? (solved ? 'All in order.' : `${right} of ${n} in the right place.`) : 'Check it, or tap one to take it back.'}</p>
      <ol className="art-slots">
        {spec.items.map((_, slot) => {
          const item = picked[slot];
          return (
            <li key={slot} className={item === undefined ? 'is-empty' : checked ? (item === slot ? 'is-right' : 'is-wrong') : undefined}>
              <span className="art-num" aria-hidden="true">{slot + 1}</span>
              {item === undefined ? <span className="sr-only">Empty</span> : (
                <button type="button" disabled={solved} onClick={() => { setPicked(picked.filter((x) => x !== item)); setChecked(false); }} aria-label={`Take back ${spec.items[item]}`}>
                  <Rich>{spec.items[item]!}</Rich>
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {left.length > 0 && (
        <div className="art-tray">
          {left.map((i) => (
            <button key={i} type="button" onClick={() => setPicked([...picked, i])}><Rich>{spec.items[i]!}</Rich></button>
          ))}
        </div>
      )}
      {solved && spec.why && <p className="art-note is-ok"><Rich>{spec.why}</Rich></p>}
      <Actions ask={checked ? `I put these in order as: ${picked.map((i) => spec.items[i]).join(', ')}. ${solved ? 'What links each one to the next?' : 'What am I mixing up?'}` : undefined}>
        {!left.length && !checked && <Btn primary onClick={() => setChecked(true)}>Check</Btn>}
        {checked && !solved && <Btn primary onClick={() => { setPicked(picked.slice(0, Math.max(0, picked.findIndex((x, i) => x !== i)))); setChecked(false); }}>Keep the right start, redo the rest</Btn>}
        {checked && !solved && <Btn onClick={() => setPicked(spec.items.map((_, i) => i))}>Show the order</Btn>}
        {picked.length > 0 && <Btn onClick={() => { setPicked([]); setChecked(false); }}>Start over</Btn>}
      </Actions>
    </div>
  );
}

// --- sort into groups --------------------------------------------------------------------------

function Sort(props: ViewProps) {
  const spec = useParsed(parseSort, props);
  /** Which group each item was first put in. */
  const [put, setPut] = useKept<Readonly<Record<number, number>>>('put', {});
  if (!spec) return null;
  const order = shuffled(spec.items.length, hashOf(props.source));
  const at = order.find((i) => put[i] === undefined);
  const last = [...order].reverse().find((i) => put[i] !== undefined);
  const done = at === undefined;
  const score = order.filter((i) => put[i] === spec.items[i]?.group).length;
  const missed = order.filter((i) => put[i] !== undefined && put[i] !== spec.items[i]?.group);
  const fed = last === undefined ? null : spec.items[last]!;
  return (
    <div className="art-sort">
      {!done ? (
        <>
          <p className="art-lead">Where does this go? <span className="art-count">{Object.keys(put).length + 1} of {order.length}</span></p>
          <p className="art-card" aria-live="polite"><Rich>{spec.items[at]!.text}</Rich></p>
          <div className="art-bins">
            {spec.groups.map((g, i) => (
              <button key={g} type="button" style={{ ['--t' as string]: tone(i) }} onClick={() => setPut({ ...put, [at]: i })}>{g}</button>
            ))}
          </div>
        </>
      ) : (
        <p className="art-lead"><strong>{score} of {order.length} right first time.</strong></p>
      )}
      <p role="status" className={`art-note ${fed ? (put[last!] === fed.group ? 'is-ok' : 'is-bad') : 'is-blank'}`}>
        {fed && !done && (put[last!] === fed.group ? <>Yes: <Rich>{fed.text}</Rich> is {spec.groups[fed.group]}.</> : <>Not quite: <Rich>{fed.text}</Rich> is {spec.groups[fed.group]}.</>)}
        {done && spec.why && <Rich>{spec.why}</Rich>}
      </p>
      {Object.keys(put).length > 0 && (
        <div className="art-columns" style={{ ['--n' as string]: spec.groups.length }}>
          {spec.groups.map((g, gi) => (
            <div key={g} style={{ ['--t' as string]: tone(gi) }}>
              <h4>{g}</h4>
              <ul>
                {order.filter((i) => put[i] !== undefined && spec.items[i]?.group === gi).map((i) => (
                  <li key={i} className={put[i] === gi ? 'is-right' : 'is-wrong'}><Rich>{spec.items[i]!.text}</Rich></li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      <Actions ask={done ? (missed.length ? `Sorting ${spec.groups.join(' / ')}, I got these wrong: ${missed.map((i) => spec.items[i]!.text).join(', ')}. How can I tell them apart?` : `I sorted ${spec.groups.join(' / ')} correctly. Give me trickier ones.`) : undefined}>
        {done && missed.length > 0 && <Btn primary onClick={() => setPut(Object.fromEntries(Object.entries(put).filter(([i]) => !missed.includes(Number(i)))) as Record<number, number>)}>Redo the ones I missed</Btn>}
        {Object.keys(put).length > 0 && <Btn onClick={() => setPut({})}>Start over</Btn>}
      </Actions>
    </div>
  );
}

// --- compare ------------------------------------------------------------------------------------

function Compare(props: ViewProps) {
  const spec = useParsed(parseCompare, props);
  const [covered, setCovered] = useKept('covered', false);
  const [seen, setSeen] = useKept<readonly string[]>('seen', []);
  const [only, setOnly] = useKept('only', false);
  if (!spec) return null;
  const someSame = spec.rows.some((r) => r.same) && spec.rows.some((r) => !r.same);
  const rows = only ? spec.rows.filter((r) => !r.same) : spec.rows;
  return (
    <div className="art-compare">
      <div className="vis-table-wrap">
        <table>
          <thead>
            <tr>
              <td />
              {spec.items.map((x, i) => <th key={i} scope="col" style={{ ['--t' as string]: tone(i) }}><Rich>{x}</Rich></th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const ri = spec.rows.indexOf(r);
              return (
                <tr key={ri} className={r.same ? 'is-same' : undefined}>
                  <th scope="row"><Rich>{r.label}</Rich></th>
                  {r.cells.map((c, i) => {
                    const hidden = covered && c !== '' && !seen.includes(`${ri}.${i}`);
                    return (
                      <td key={i}>
                        {hidden ? (
                          <button type="button" className="art-cover" onClick={() => setSeen([...seen, `${ri}.${i}`])} aria-label={`Show ${r.label} of ${spec.items[i]}`}>?</button>
                        ) : <Rich>{c || '–'}</Rich>}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Actions ask={`Quiz me on the difference between ${spec.items.join(' and ')}.`}>
        <Btn onClick={() => { setCovered(!covered); setSeen([]); }}>{covered ? 'Show everything' : 'Cover it and test me'}</Btn>
        {someSame && <Btn onClick={() => setOnly(!only)}>{only ? 'Show every row' : 'Only what differs'}</Btn>}
      </Actions>
    </div>
  );
}

// --- close reading ----------------------------------------------------------------------------

function Annotate(props: ViewProps) {
  const spec = useParsed(parseAnnotate, props);
  const [at, setAt] = useKept<number | null>('at', null);
  if (!spec) return null;
  const note = at === null ? null : spec.notes[at];
  const step = (by: number) => setAt(at === null ? (by > 0 ? 0 : spec.notes.length - 1) : (at + by + spec.notes.length) % spec.notes.length);
  return (
    <div className="art-annotate">
      <p className={`art-passage${spec.mono ? ' is-mono' : ''}`}>
        {spec.parts.map((p, i) => p.note === null ? <span key={i}>{p.text}</span> : (
          <button key={i} type="button" className={at === p.note ? 'is-on' : undefined} aria-pressed={at === p.note} style={{ ['--t' as string]: tone(spec.notes[p.note]!.tone) }} onClick={() => setAt(at === p.note ? null : p.note)}>{p.text}</button>
        ))}
      </p>
      <div className="art-note" role="status" style={note ? { ['--t' as string]: tone(note.tone) } : undefined}>
        {note ? <>{note.label && <strong>{note.label}. </strong>}<Rich>{note.note}</Rich></> : 'Tap a marked phrase to read about it.'}
      </div>
      {spec.labels.length > 1 && (
        <div className="vis-legend">
          {spec.labels.map((l, i) => <span key={l} className="vis-key"><i style={{ background: tone(i) }} aria-hidden="true" />{l}</span>)}
        </div>
      )}
      <Actions ask={note ? `Tell me more about “${spec.parts.find((p) => p.note === at)?.text}”${note.label ? ` (${note.label})` : ''}.` : undefined}>
        <Btn onClick={() => step(-1)} aria-label="Previous note">←</Btn>
        <Btn onClick={() => step(1)} aria-label="Next note">→</Btn>
        <span className="art-count">{at === null ? `${spec.notes.length} ${spec.notes.length === 1 ? 'note' : 'notes'}` : `${at + 1} of ${spec.notes.length}`}</span>
      </Actions>
    </div>
  );
}

// --- timeline ----------------------------------------------------------------------------------

function Timeline(props: ViewProps) {
  const spec = useParsed(parseTimeline, props);
  const [at, setAt] = useKept<number | null>('at', null);
  const [quiz, setQuiz] = useKept('quiz', false);
  const [seen, setSeen] = useKept<readonly number[]>('seen', []);
  if (!spec) return null;
  const span = spec.until - spec.from || 1;
  const pos = (y: number) => ((y - spec.from) / span) * 100;
  return (
    <div className="art-timeline">
      <div className="art-scale" aria-hidden="true">
        {spec.events.map((e, i) => e.to === null
          ? <i key={i} className={at === i ? 'is-on' : undefined} style={{ left: `${pos(e.at)}%` }} />
          : <i key={i} className={`is-span${at === i ? ' is-on' : ''}`} style={{ left: `${pos(e.at)}%`, width: `${Math.max(1, pos(e.to) - pos(e.at))}%` }} />)}
      </div>
      <div className="art-scale-ends" aria-hidden="true"><span>{spec.events[0]!.when}</span><span>{quiz ? '' : spec.events.find((e) => (e.to ?? e.at) === spec.until)?.when}</span></div>
      <ol>
        {spec.events.map((e, i) => {
          const gap = i ? gapLabel(e.at - spec.events[i - 1]!.at) : '';
          const hidden = quiz && !seen.includes(i);
          return (
            <li key={i} className={at === i ? 'is-on' : undefined}>
              {gap && !quiz && <span className="art-gap">{gap} later</span>}
              <button type="button" aria-expanded={e.detail ? at === i : undefined} onClick={() => (hidden ? setSeen([...seen, i]) : setAt(at === i ? null : i))}>
                <span className="art-when">{hidden ? 'When?' : e.when}</span>
                <span className="art-what"><Rich>{e.label}</Rich></span>
              </button>
              {at === i && !hidden && e.detail && <p className="art-why"><Rich>{e.detail}</Rich></p>}
            </li>
          );
        })}
      </ol>
      <Actions ask={at === null ? `What caused what in this timeline: ${spec.events.map((e) => e.label).join(', ')}?` : `Why did “${spec.events[at]!.label}” happen, and what did it lead to?`}>
        <Btn onClick={() => { setQuiz(!quiz); setSeen([]); }}>{quiz ? 'Show the dates' : 'Hide the dates and test me'}</Btn>
      </Actions>
    </div>
  );
}

const VIEWS: Partial<Record<ArtifactProps['kind'], (p: ViewProps) => ReactNode>> = { steps: Steps, check: Check, order: Order, sort: Sort, compare: Compare, annotate: Annotate, timeline: Timeline };

export default function StudyArtifact({ kind, ...props }: ArtifactProps) {
  const View = VIEWS[kind];
  return View ? <View {...props} /> : null;
}

import { type ReactNode } from 'react';
import { childOf, complement, gametes, mutationEffect, offspring, parseGene, parsePunnett, phenotype, tally, toRna, translate } from '../../../visuals/artifacts/life';
import { hashOf, seeded } from '../../../visuals/artifacts/read';
import { Actions, Btn, Seg, tone, useKept, useParsed, type ArtifactProps, type ViewProps } from './shared';

/** A genotype with its alleles small and raised after an X: XᴬXᵃ. */
const Geno = ({ g }: { g: string }) => (g.startsWith('X') ? <>{g.split(/(X[A-Za-z]|Y)/).filter(Boolean).map((p, i) => (p === 'Y' ? 'Y' : <span key={i}>X<sup>{p[1]}</sup></span>))}</> : <>{g}</>);

function Punnett(props: ViewProps) {
  const spec = useParsed(parsePunnett, props);
  const [shown, setShown] = useKept<readonly string[]>('shown', []);
  const [bred, setBred] = useKept('bred', 0);
  if (!spec) return null;
  const [rows, cols] = [gametes(spec.parents[0]), gametes(spec.parents[1])];
  const kids = offspring(spec.parents);
  const look = (g: string) => phenotype(g, spec.traits);
  const kinds = tally(kids.map(look));
  const color = (g: string) => tone([...kinds].map((k) => k.name).indexOf(look(g)));
  const all = shown.includes('all');
  const open = kids.every((_, i) => all || shown.includes(String(i)));
  // Chance, but the same chance every time for the same cross.
  const rand = seeded(hashOf(props.source));
  const litter = Array.from({ length: bred }, () => kids[Math.floor(rand() * kids.length)]!);
  const born = tally(litter.map(look));
  const cells = rows.length * cols.length;
  return (
    <div className="art-punnett">
      <div className="vis-table-wrap">
        <table className={cells > 16 ? 'is-small' : undefined}>
          <thead>
            <tr><td />{cols.map((c, i) => <th key={i} scope="col"><Geno g={c.join('')} /></th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r, y) => (
              <tr key={y}>
                <th scope="row"><Geno g={r.join('')} /></th>
                {cols.map((c, x) => {
                  const i = y * cols.length + x;
                  const g = childOf(r, c);
                  const on = all || shown.includes(String(i));
                  return (
                    <td key={x} style={on ? { background: `color-mix(in srgb, ${color(g)} 28%, transparent)` } : undefined}>
                      {on ? <span title={look(g)}><Geno g={g} /></span> : <button type="button" className="art-cover" onClick={() => setShown([...shown, String(i)])} aria-label={`Show the square for ${r.join('')} and ${c.join('')}`}>?</button>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && (
        <ul className="art-ratios">
          {kinds.map((k, i) => (
            <li key={k.name}>
              <i style={{ background: tone(i), width: `${(k.count / cells) * 100}%` }} aria-hidden="true" />
              <span>{k.name}</span>
              <span className="art-count">{k.count} in {cells} ({Math.round((k.count / cells) * 1000) / 10}%){bred > 0 && `, born ${born.find((b) => b.name === k.name)?.count ?? 0} of ${bred}`}</span>
            </li>
          ))}
        </ul>
      )}
      <Actions ask={`In the cross ${spec.parents.map((p) => p.flat().join('')).join(' × ')}, why are the offspring ${kinds.map((k) => `${k.count} ${k.name}`).join(' : ')}?`}>
        {!open && <Btn primary onClick={() => setShown(['all'])}>Fill it in</Btn>}
        {open && bred < 100 && <Btn onClick={() => setBred(bred + 10)}>Breed 10{bred ? ' more' : ''}</Btn>}
        {open && bred < 1000 && bred > 0 && <Btn onClick={() => setBred(1000)}>Breed 1,000</Btn>}
        {shown.length > 0 && <Btn onClick={() => { setShown([]); setBred(0); }}>Start over</Btn>}
      </Actions>
    </div>
  );
}

const TOOLS = [['swap', 'Change'], ['add', 'Insert'], ['cut', 'Delete']] as const;

function Gene(props: ViewProps) {
  const spec = useParsed(parseGene, props);
  const [dna, setDna] = useKept<string | null>('dna', null);
  const [tool, setTool] = useKept<'swap' | 'add' | 'cut'>('tool', 'swap');
  if (!spec) return null;
  const now = dna ?? spec.dna;
  const codons = translate(now);
  const effect = mutationEffect(spec.dna, now);
  const was = translate(spec.dna);
  const change = (i: number) => {
    const base = now[i]!;
    const next = tool === 'cut' ? now.slice(0, i) + now.slice(i + 1) : tool === 'add' ? `${now.slice(0, i)}A${now.slice(i)}` : now.slice(0, i) + 'ACGT'['ACGT'.indexOf(base) + 1 === 4 ? 0 : 'ACGT'.indexOf(base) + 1]! + now.slice(i + 1);
    if (next.length >= 3 && next.length <= 63) setDna(next);
  };
  const groups = Array.from({ length: Math.ceil(now.length / 3) }, (_, i) => now.slice(i * 3, i * 3 + 3));
  return (
    <div className="art-gene">
      <div className="art-row"><Seg label="What tapping a base does" options={TOOLS} value={tool} onChange={setTool} /><span className="art-count">Tap a DNA base to mutate it</span></div>
      <div className="art-codons">
        {groups.map((bases, n) => {
          const c = codons[n];
          const changed = c && c.letter !== was[n]?.letter;
          return (
            <div key={n} className={`art-codon${c?.made ? '' : ' is-off'}${changed ? ' is-changed' : ''}`}>
              <div className="art-bases">
                {[...bases].map((b, k) => {
                  const i = n * 3 + k;
                  return <button key={k} type="button" data-base={b} className={spec.dna[i] !== b ? 'is-changed' : undefined} onClick={() => change(i)} aria-label={`Base ${i + 1}, ${b}`}>{b}</button>;
                })}
              </div>
              <div className="art-strand" aria-hidden="true">{[...bases].map(complement).join('')}</div>
              <div className="art-rna">{toRna(bases)}</div>
              <div className="art-amino" style={c?.made ? { ['--t' as string]: tone(c.letter.charCodeAt(0)) } : undefined} title={c?.name}>{c ? (c.made ? c.short : c.letter === '*' ? 'Stop' : '–') : '…'}</div>
            </div>
          );
        })}
      </div>
      <div className="art-row art-count"><span>Rows: DNA (coding), DNA (template), mRNA, amino acid</span></div>
      <p role="status" className={`art-note ${effect ? (effect.name === 'Silent' ? 'is-ok' : 'is-bad') : ''}`}>{effect ? <><strong>{effect.name}.</strong> {effect.text}</> : `Protein: ${codons.filter((c) => c.made).map((c) => c.short).join('-') || 'none'}`}</p>
      <Actions ask={effect ? `I changed ${spec.dna} to ${now}: a ${effect.name.toLowerCase()} mutation. What could that do to the protein?` : `Walk me through how ${now.slice(0, 12)}… becomes a protein.`}>
        {dna !== null && dna !== spec.dna && <Btn onClick={() => setDna(null)}>Undo the mutations</Btn>}
      </Actions>
    </div>
  );
}

const VIEWS: Partial<Record<ArtifactProps['kind'], (p: ViewProps) => ReactNode>> = { punnett: Punnett, gene: Gene };

export default function LifeArtifact({ kind, ...props }: ArtifactProps) {
  const View = VIEWS[kind];
  return View ? <View {...props} /> : null;
}

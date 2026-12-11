/** Biology artifacts: genetic crosses and genes. Pure. */

import { bad, good, isRaw, object, str } from './read';
import type { Checked } from '../specs';

// --- punnett ---------------------------------------------------------------------------

/** One parent: for each gene, its two alleles. X-linked parents hold "XA", "Xa" or "Y". */
export type Parent = Array<[string, string]>;
export type PunnettSpec = { parents: [Parent, Parent]; linked: boolean; traits: Record<string, string> };

/** "AaBb" as gene pairs, or null when it isn't a genotype. */
export function readGenotype(text: string): Parent | null {
  const t = text.replace(/[\s^_{}]/g, '');
  const linked = /^X([A-Za-z])X([A-Za-z])$/.exec(t);
  if (linked) return (linked[1] as string).toLowerCase() === (linked[2] as string).toLowerCase() ? [[`X${linked[1]}`, `X${linked[2]}`]] : null;
  const male = /^X([A-Za-z])Y$/.exec(t);
  if (male) return [[`X${male[1]}`, 'Y']];
  if (!/^[A-Za-z]+$/.test(t) || t.length % 2 || t.length > 6) return null;
  const genes: Parent = [];
  for (let i = 0; i < t.length; i += 2) {
    const [a, b] = [t[i] as string, t[i + 1] as string];
    if (a.toLowerCase() !== b.toLowerCase()) return null;
    genes.push([a, b]);
  }
  return genes;
}

const geneOf = (allele: string) => (allele === 'Y' ? 'Y' : allele.replace(/^X(?=.)/, '')).toLowerCase();

export function parsePunnett(source: string): Checked<PunnettSpec> {
  const text = source.trim();
  const raw = text.startsWith('{') ? object(text) : good<Record<string, unknown>>({ cross: text });
  if (!raw.ok) return raw;
  const cross = str(raw.value.cross, 60) || [str(raw.value.mother ?? raw.value.parent1), str(raw.value.father ?? raw.value.parent2)].join(' x ');
  // × or a lone x between the parents; the X of X-linked genes stays.
  const sides = cross.split(/\s*×\s*|\s+[xX*]\s+/).map(readGenotype);
  const [one, two] = sides;
  if (sides.length !== 2 || !one || !two) return bad('Write the cross as two genotypes, like "Aa x Aa"');
  const linked = one.flat().some((a) => a.startsWith('X') && a.length > 1);
  const genes = (p: Parent) => p.map(([a]) => geneOf(a)).join();
  if (genes(one) !== genes(two)) return bad('Both parents need the same genes');
  const traits: Record<string, string> = {};
  for (const [allele, name] of isRaw(raw.value.traits) ? Object.entries(raw.value.traits).slice(0, 12) : []) if (str(name)) traits[allele.replace(/^X\^?/, '')] = str(name, 40);
  return good({ parents: [one, two], linked, traits });
}

/** Every gamete a parent makes, one allele per gene, all equally likely. */
export function gametes(parent: Parent): string[][] {
  return parent.reduce<string[][]>((made, [a, b]) => made.flatMap((g) => [[...g, a], [...g, b]]), [[]]);
}

/** Capital letters first, X before Y: "Aa", never "aA". */
export function childOf(a: readonly string[], b: readonly string[]): string {
  return a
    .map((x, i) => {
      const y = b[i] as string;
      if (x === 'Y' || y === 'Y') return x === 'Y' ? `${y}Y` : `${x}Y`;
      const [p, q] = [x.replace(/^X(?=.)/, ''), y.replace(/^X(?=.)/, '')];
      const first = p === p.toUpperCase() || q !== q.toUpperCase();
      return first ? x + y : y + x;
    })
    .join('');
}

/** What a genotype looks like: the dominant trait wherever there is one. */
export function phenotype(genotype: string, traits: Readonly<Record<string, string>>): string {
  const male = genotype.endsWith('Y') && genotype.startsWith('X');
  const alleles = genotype.startsWith('X') ? (genotype.match(/X[A-Za-z]/g) ?? []).map((a) => a[1] as string) : [...genotype];
  const shown: string[] = [];
  const step = genotype.startsWith('X') ? alleles.length : 2;
  for (let i = 0; i < alleles.length; i += step) {
    const pair = alleles.slice(i, i + step);
    const dominant = pair.find((a) => a === a.toUpperCase());
    const allele = dominant ?? (pair[0] as string);
    shown.push(traits[allele] ?? (dominant ? `${allele} (dominant)` : `${allele}${allele} (recessive)`.replace(/^(.)\1/, male ? '$1' : '$1$1')));
  }
  return `${shown.join(', ')}${genotype.startsWith('X') ? (male ? ' male' : ' female') : ''}`;
}

export type Tally = Array<{ name: string; count: number }>;
export function tally(values: readonly string[]): Tally {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
}

export const offspring = (parents: readonly [Parent, Parent]): string[] => {
  const [rows, cols] = [gametes(parents[0]), gametes(parents[1])];
  return rows.flatMap((r) => cols.map((c) => childOf(r, c)));
};

// --- gene ------------------------------------------------------------------------------

const BASES = 'TCAG';
const AMINO = 'FFLLSSSSYY**CC*WLLLLPPPPHHQQRRRRIIIMTTTTNNKKSSRRVVVVAAAADDEEGGGG';
const AMINO_NAMES: Record<string, [string, string]> = {
  A: ['Ala', 'alanine'], R: ['Arg', 'arginine'], N: ['Asn', 'asparagine'], D: ['Asp', 'aspartic acid'], C: ['Cys', 'cysteine'], Q: ['Gln', 'glutamine'], E: ['Glu', 'glutamic acid'],
  G: ['Gly', 'glycine'], H: ['His', 'histidine'], I: ['Ile', 'isoleucine'], L: ['Leu', 'leucine'], K: ['Lys', 'lysine'], M: ['Met', 'methionine'], F: ['Phe', 'phenylalanine'],
  P: ['Pro', 'proline'], S: ['Ser', 'serine'], T: ['Thr', 'threonine'], W: ['Trp', 'tryptophan'], Y: ['Tyr', 'tyrosine'], V: ['Val', 'valine'], '*': ['Stop', 'stop']
};

export type GeneSpec = { dna: string };

export function parseGene(source: string): Checked<GeneSpec> {
  const text = source.trim();
  const raw = text.startsWith('{') ? object(text) : good<Record<string, unknown>>({ dna: text });
  if (!raw.ok) return raw;
  const dna = (typeof (raw.value.dna ?? raw.value.sequence ?? raw.value.rna) === 'string' ? String(raw.value.dna ?? raw.value.sequence ?? raw.value.rna) : '')
    .toUpperCase()
    .replace(/[\s\d'’-]/g, '')
    .replace(/U/g, 'T');
  if (dna.length < 3 || !/^[ACGT]+$/.test(dna)) return bad('The DNA should be at least three of the letters A, C, G and T');
  return good({ dna: dna.slice(0, 60) });
}

export const complement = (base: string): string => ({ A: 'T', T: 'A', C: 'G', G: 'C' })[base] ?? base;
export const toRna = (dna: string): string => dna.replace(/T/g, 'U');

export type Codon = { bases: string; letter: string; short: string; name: string; /** Read before the first stop. */ made: boolean };

/** The codons from the first base, and the amino acid each one calls for. */
export function translate(dna: string): Codon[] {
  const out: Codon[] = [];
  let open = true;
  for (let i = 0; i + 3 <= dna.length; i += 3) {
    const bases = dna.slice(i, i + 3);
    const [a, b, c] = [...bases].map((x) => BASES.indexOf(x)) as [number, number, number];
    const letter = AMINO[a * 16 + b * 4 + c] as string;
    const [short, name] = AMINO_NAMES[letter] as [string, string];
    if (letter === '*') open = false;
    out.push({ bases, letter, short, name, made: open });
  }
  return out;
}

const protein = (dna: string) => translate(dna).filter((c) => c.made).map((c) => c.letter).join('');

/** What a changed sequence does to the protein, named as biologists name it. */
export function mutationEffect(before: string, after: string): { name: string; text: string } | null {
  if (before === after) return null;
  const [p, q] = [protein(before), protein(after)];
  const shift = Math.abs(after.length - before.length) % 3;
  if (shift) return { name: 'Frameshift', text: 'Every codon after the change is read differently, so the rest of the protein is scrambled.' };
  if (p === q) return { name: 'Silent', text: 'The DNA changed but the protein didn’t: several codons mean the same amino acid.' };
  if (after.length !== before.length) return { name: after.length > before.length ? 'Insertion' : 'Deletion', text: 'Whole codons were added or lost, so the reading frame holds.' };
  if (q.length < p.length) return { name: 'Nonsense', text: `A stop comes early: the protein is ${q.length} amino acid${q.length === 1 ? '' : 's'} long instead of ${p.length}.` };
  if (q.length > p.length) return { name: 'Readthrough', text: 'The stop is gone, so the protein runs on too long.' };
  const changed = [...p].filter((c, i) => c !== q[i]).length;
  return { name: 'Missense', text: `${changed === 1 ? 'One amino acid is' : `${changed} amino acids are`} swapped for another.` };
}

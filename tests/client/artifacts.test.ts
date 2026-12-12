import { describe, expect, it } from 'vitest';
import { ARTIFACT_KINDS, ARTIFACTS, ARTIFACTS_PROMPT, artifactKind, looksLikeArtifact, type ArtifactKind } from '../../src/client/visuals/artifacts/registry';
import { parseAnnotate, parseCheck, parseCompare, parseOrder, parseSort, parseSteps, parseTimeline, yearOf } from '../../src/client/visuals/artifacts/study';
import { eigen, exploreEnv, markTerms, measureValue, parseDistribution, parseExplore, parseFormulaBlock, parseGeometry, parseMatrix, probability } from '../../src/client/visuals/artifacts/math';
import { collide, epidemic, equivalence, lensImage, netForce, orbitAt, parseCircuit, parseForces, parseSim, pendulumAngle, pendulumPeriod, projectile, simDef, SIMS, solveCircuit, springAt, titrationPh, undecayed, type SimName } from '../../src/client/visuals/artifacts/physics';
import { atomCount, balance, molarMass, parseElements, parseEnergy, parseReaction, parseShape, prettyFormula, readFormula, speedUp, yieldOf, type Formula } from '../../src/client/visuals/artifacts/chemistry';
import { electrons, element, ELEMENTS } from '../../src/client/visuals/artifacts/elements';
import { parseMolecule, readSmiles } from '../../src/client/visuals/artifacts/smiles';
import { mutationEffect, offspring, parseGene, parsePunnett, phenotype, tally, translate } from '../../src/client/visuals/artifacts/life';
import { evalLogic, logicRows, logicText, parseLogic, parseTrace, readLogic } from '../../src/client/visuals/artifacts/code';
import { parseLoose } from '../../src/client/visuals/json';
import { MAX_SLIDES, parseMap, parsePoster, parseSlides, visualFence } from '../../src/client/visuals/artifacts/design';

const ok = <T>(r: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const f = (t: string) => readFormula(t) as Formula;

const PARSERS: Record<ArtifactKind, (s: string) => { ok: boolean; error?: string }> = {
  explore: parseExplore, steps: parseSteps, check: parseCheck, order: parseOrder, sort: parseSort, compare: parseCompare, annotate: parseAnnotate, timeline: parseTimeline,
  formula: parseFormulaBlock, geometry: parseGeometry, matrix: parseMatrix, distribution: parseDistribution, sim: parseSim, forces: parseForces, circuit: parseCircuit,
  molecule: parseMolecule, shape: parseShape, reaction: parseReaction, elements: parseElements, energy: parseEnergy, punnett: parsePunnett, gene: parseGene, trace: parseTrace, logic: parseLogic,
  slides: parseSlides, poster: parsePoster, map: parseMap
};

/** The JSON at the start of an example, without the note some have after it. */
export const exampleOf = (kind: ArtifactKind): string => {
  const text = ARTIFACTS[kind].example;
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    if (text[i] === '}' && (depth -= 1) === 0) return text.slice(0, i + 1);
  }
  return text;
};

describe('artifact registry', () => {
  it.each(ARTIFACT_KINDS)('the AI’s own example of %s reads', (kind) => {
    const result = PARSERS[kind](exampleOf(kind));
    expect(result.error).toBeUndefined();
    expect(result.ok).toBe(true);
    expect(looksLikeArtifact(kind, exampleOf(kind))).toBe(true);
  });

  it.each(ARTIFACT_KINDS)('%s turns down nonsense instead of throwing', (kind) => {
    for (const junk of ['', '{', '[]', '{}', '{"title":5}', '{"points":null,"steps":[null],"params":[[]],"smiles":{}}', 'a\nb', '\u0000', '{"__proto__":{"x":1}}']) {
      expect(() => PARSERS[kind](junk)).not.toThrow();
    }
  });

  it('tells the AI about every artifact, in a prompt small enough to send each time', () => {
    for (const kind of ARTIFACT_KINDS) expect(ARTIFACTS_PROMPT).toContain(`\`\`\`${kind}`);
    expect(ARTIFACTS_PROMPT.length).toBeLessThan(10_000);
    expect(artifactKind('vsepr')).toBe('shape');
    expect(artifactKind('constructor')).toBeNull();
  });

  it('leaves an ordinary code block that shares a name alone', () => {
    expect(looksLikeArtifact('steps', '1. Mix\n2. Bake')).toBe(false);
    expect(looksLikeArtifact('order', 'SELECT * FROM orders')).toBe(false);
    expect(looksLikeArtifact('logic', 'A and B')).toBe(true);
    expect(looksLikeArtifact('trace', 'Traceback (most recent call last):\n  File')).toBe(false);
  });
});

describe('JSON as AI models write it', () => {
  it('keeps LaTeX written with single backslashes', () => {
    expect(parseLoose(String.raw`{"a":"\frac{1}{2}","b":"$x \times y$","c":"$\nu \ne \theta$"}`)).toEqual({ a: String.raw`\frac{1}{2}`, b: String.raw`$x \times y$`, c: String.raw`$\nu \ne \theta$` });
  });
  it('reads a LaTeX field as math, and a line break in prose as a line break', () => {
    expect(parseLoose(String.raw`{"tex": "a \nu b \to c", "note": "one\not two"}`)).toEqual({ tex: String.raw`a \nu b \to c`, note: 'one\not two' });
  });
  it('leaves JSON that was right alone', () => {
    const value = { a: 'x\ny\tz', b: '\\frac', c: '"', d: 'é' };
    expect(parseLoose(JSON.stringify(value))).toEqual(value);
  });
  it('drops trailing commas and keeps line breaks in strings', () => {
    expect(parseLoose('{"a":[1,2,],"b":"x\ny",}')).toEqual({ a: [1, 2], b: 'x\ny' });
    expect(parseLoose('{"a": "1,]"}')).toEqual({ a: '1,]' });
  });
});

describe('chemistry', () => {
  it.each([
    ['H2 + O2 -> H2O', [2, 1, 2]],
    ['C3H8 + O2 -> CO2 + H2O', [1, 5, 3, 4]],
    ['Fe + O2 = Fe2O3', [4, 3, 2]],
    ['KMnO4 + HCl -> KCl + MnCl2 + H2O + Cl2', [2, 16, 2, 2, 8, 5]],
    ['MnO4^- + Fe^2+ + H+ -> Mn^2+ + Fe^3+ + H2O', [1, 5, 8, 1, 5, 4]],
    ['Ca(OH)2 + H3PO4 → Ca3(PO4)2 + H2O', [3, 2, 1, 6]],
    ['2 Na + 2 H2O -> 2 NaOH + H2', [2, 2, 2, 1]],
    ['C6H12O6 + O2 ⇌ CO2 + H2O', [1, 6, 6, 6]]
  ])('balances %s', (equation, answer) => {
    const spec = ok(parseReaction(equation));
    expect(spec.answer).toEqual(answer);
    for (const row of atomCount(spec, spec.answer)) expect(row.left).toBe(row.right);
  });

  it('says so when a reaction can’t be balanced', () => {
    expect(parseReaction('H2 -> O2').ok).toBe(false);
    expect(parseReaction('H2 + Xx -> H2O').ok).toBe(false);
    // Two separate reactions at once have no single answer.
    expect(balance([f('H2'), f('O2'), f('N2')], [f('H2O'), f('NH3')])).toBeNull();
  });

  it('reads formulas the ways people write them', () => {
    expect(f('CuSO4·5H2O').atoms).toEqual({ Cu: 1, S: 1, O: 9, H: 10 });
    expect(f('SO₄²⁻')).toMatchObject({ atoms: { S: 1, O: 4 }, charge: -2 });
    expect(f('SO42-')).toMatchObject({ atoms: { S: 1, O: 4 }, charge: -2 });
    expect(f('NH4+')).toMatchObject({ atoms: { N: 1, H: 4 }, charge: 1 });
    expect(f('Fe3+')).toMatchObject({ atoms: { Fe: 1 }, charge: 3 });
    expect(f('Cl-').charge).toBe(-1);
    expect(f('Fe2(SO4)3').atoms).toEqual({ Fe: 2, S: 3, O: 12 });
    expect(prettyFormula(f('SO4^2-'))).toBe('SO₄²⁻');
    expect(prettyFormula(f('CuSO4·5H2O'))).toBe('CuSO₄·5H₂O');
    expect(molarMass(f('H2O').atoms)).toBeCloseTo(18.015, 2);
    expect(readFormula('Hello')).toBeNull();
    expect(readFormula('H2O)')).toBeNull();
  });

  it('finds what runs out first and how much is made', () => {
    const spec = ok(parseReaction('H2 + O2 -> H2O'));
    const y = yieldOf(spec, [4, 16]);
    expect(y.limiting).toBe(1);
    expect(y.made[0]).toBeCloseTo(18.01, 1);
    expect(y.left[0]).toBeCloseTo(1.98, 1);
  });

  it.each([
    ['H2O', 'Bent', true], ['NH3', 'Trigonal pyramidal', true], ['CH4', 'Tetrahedral', false], ['CO2', 'Linear', false], ['BF3', 'Trigonal planar', false], ['SO2', 'Bent', true],
    ['SF4', 'Seesaw', true], ['ClF3', 'T-shaped', true], ['XeF2', 'Linear', false], ['XeF4', 'Square planar', false], ['SF6', 'Octahedral', false], ['PCl5', 'Trigonal bipyramidal', false],
    ['BrF5', 'Square pyramidal', true], ['CHCl3', 'Tetrahedral', true], ['O3', 'Bent', null], ['HCN', 'Linear', true], ['CH2O', 'Trigonal planar', true]
  ])('%s is %s', (formula, name, polar) => {
    const s = ok(parseShape(formula));
    expect(s.name).toBe(name);
    if (polar !== null) expect(s.polar).toBe(polar);
  });

  it.each([['SO4^2-', 'Tetrahedral'], ['NO3-', 'Trigonal planar'], ['NO2-', 'Bent'], ['NH4+', 'Tetrahedral'], ['H3O+', 'Trigonal pyramidal'], ['I3-', 'Linear'], ['CO3^2-', 'Trigonal planar']])('the ion %s is %s', (ion, name) => {
    expect(ok(parseShape(ion))).toMatchObject({ name, polar: null });
  });

  it('won’t guess the shape of a molecule without one centre', () => {
    expect(parseShape('C2H6').ok).toBe(false);
    expect(parseShape('H2SO4').ok).toBe(false);
    expect(parseShape('HCl').ok).toBe(false);
  });

  it('knows the elements', () => {
    expect(ELEMENTS).toHaveLength(118);
    expect(new Set(ELEMENTS.map((e) => e.symbol)).size).toBe(118);
    expect(ELEMENTS.every((e) => e.mass > 0 && Number.isFinite(e.mass))).toBe(true);
    const at = (s: string) => [element(s)?.period, element(s)?.group];
    expect(at('He')).toEqual([1, 18]);
    expect(at('Al')).toEqual([3, 13]);
    expect(at('Fe')).toEqual([4, 8]);
    expect(at('La')).toEqual([6, null]);
    expect(at('Lu')).toEqual([6, 3]);
    expect(at('Og')).toEqual([7, 18]);
    const show = (s: string) => { const e = electrons(element(s)!); return `${e.core ? `[${e.core}] ` : ''}${e.outer.map((o) => o.name + o.count).join(' ')}`; };
    expect(show('O')).toBe('1s2 2s2 2p4'.replace('1s2 ', '[He] '));
    expect(show('Cu')).toBe('[Ar] 3d10 4s1');
    expect(show('Br')).toBe('[Ar] 3d10 4s2 4p5');
    for (const e of ELEMENTS) expect(electrons(e).shells.reduce((a, b) => a + b, 0)).toBe(e.z);
  });

  it('works out a catalyst’s speed-up only when the energies are per mole', () => {
    const spec = ok(parseEnergy('{"reactants":0,"peak":80,"products":-40,"catalyst":50}'));
    expect(speedUp(spec)).toBeGreaterThan(1e5);
    expect(speedUp({ ...spec, unit: 'eV' })).toBeNull();
    expect(parseEnergy('{"reactants":0,"peak":10,"products":20}').ok).toBe(false);
  });
});

describe('molecules from SMILES', () => {
  it.each([
    ['O', 'H₂O', 18.015], ['CCO', 'C₂H₆O', 46.07], ['c1ccccc1', 'C₆H₆', 78.11], ['CC(=O)Oc1ccccc1C(=O)O', 'C₉H₈O₄', 180.16], ['CN1C=NC2=C1C(=O)N(C(=O)N2C)C', 'C₈H₁₀N₄O₂', 194.19],
    ['C1CC1', 'C₃H₆', 42.08], ['[NH4+]', 'H₄N⁺', 18.04], ['N[C@@H](C)C(=O)O', 'C₃H₇NO₂', 89.09], ['c1ccc2ccccc2c1', 'C₁₀H₈', 128.17], ['c1c[nH]cc1', 'C₄H₅N', 67.09], ['c1ccncc1', 'C₅H₅N', 79.1],
    ['OC[C@H]1OC(O)[C@H](O)[C@@H](O)[C@@H]1O', 'C₆H₁₂O₆', 180.16], ['CC12CCC3C(C1CCC2O)CCC4=CC(=O)CCC34C', 'C₁₉H₂₈O₂', 288.4], ['[Na+].[Cl-]', 'ClNa', 58.44], ['C1CC2CCC1C2', 'C₇H₁₂', 96.17], ['O=C=O', 'CO₂', 44.01], ['CS(=O)(=O)C', 'C₂H₆O₂S', 94.13]
  ])('%s is %s', (smiles, formula, mass) => {
    const m = ok(readSmiles(smiles));
    expect(m.formula).toBe(formula);
    expect(m.mass).toBeCloseTo(mass, 0);
    // Every atom has a place of its own, and no bond is stretched out of sight.
    for (const a of m.atoms) expect(Number.isFinite(a.x + a.y)).toBe(true);
    m.atoms.forEach((a, i) => m.atoms.slice(i + 1).forEach((b) => expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeGreaterThan(0.3)));
    for (const b of m.bonds) {
      const [p, q] = [m.atoms[b.a]!, m.atoms[b.b]!];
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      expect(d).toBeGreaterThan(0.5);
      expect(d).toBeLessThan(1.7);
    }
  });

  it('names functional groups', () => {
    const groups = (s: string) => ok(readSmiles(s)).groups.map((g) => g.name);
    expect(groups('CC(=O)Oc1ccccc1C(=O)O')).toEqual(expect.arrayContaining(['Ester', 'Carboxylic acid', 'Aromatic ring']));
    expect(groups('CC(=O)Nc1ccc(O)cc1')).toEqual(expect.arrayContaining(['Amide', 'Phenol']));
    expect(groups('CCO')).toEqual(['Alcohol']);
    expect(groups('CC=O')).toEqual(['Aldehyde']);
    expect(groups('CC(C)=O')).toEqual(['Ketone']);
    expect(groups('CCN')).toEqual(['Amine']);
    expect(groups('COC')).toEqual(['Ether']);
    expect(groups('C=C')).toEqual(['Alkene']);
    expect(groups('CC#N')).toEqual(['Nitrile']);
    expect(groups('C1=CC=CC=C1').length).toBeGreaterThan(0);
  });

  it('explains a SMILES it can’t use', () => {
    for (const bad of ['C(', 'C)', 'C1CC', 'C(C)(C)(C)(C)C', 'Xx', 'c1cccc1', '', '1CC', 'C'.repeat(81)]) expect(readSmiles(bad).ok).toBe(false);
  });
});

describe('physics', () => {
  it('adds forces', () => {
    expect(netForce([{ size: 3, angle: 0 }, { size: 4, angle: 90 }])).toMatchObject({ size: 5 });
    expect(ok(parseForces('{"forces":[{"label":"Weight","size":98,"direction":"down"}]}')).forces[0]?.angle).toBe(270);
  });

  it('solves series and parallel circuits', () => {
    const c = ok(parseCircuit('{"volts":12,"parts":[100,[200,300]]}'));
    const s = solveCircuit(c.root, c.volts, (p) => p.ohms, new Set());
    expect(s.ohms).toBeCloseTo(220);
    expect(s.parts.get(0)?.volts).toBeCloseTo(12 * (100 / 220));
    expect((s.parts.get(1)?.amps ?? 0) + (s.parts.get(2)?.amps ?? 0)).toBeCloseTo(s.amps);
    const broken = solveCircuit(c.root, c.volts, (p) => p.ohms, new Set([0]));
    expect(broken.amps).toBe(0);
    expect(broken.parts.get(0)?.volts).toBe(12);
    expect(broken.parts.get(1)).toEqual({ volts: 0, amps: 0, watts: 0 });
    // One branch gone: the other still works.
    expect(solveCircuit(c.root, 12, (p) => p.ohms, new Set([1])).ohms).toBeCloseTo(400);
    expect(parseCircuit('{"parts":[0]}').ok).toBe(false);
  });

  it('agrees with the textbook', () => {
    expect(projectile({ speed: 20, angle: 45, height: 0, gravity: 9.8 }, 0).range).toBeCloseTo(40.8, 1);
    expect(pendulumPeriod({ length: 1, gravity: 9.8, angle: 1 })).toBeCloseTo(2.007, 2);
    const p = { length: 1, gravity: 9.8, angle: 90 };
    expect(pendulumAngle(p, pendulumPeriod(p) / 4)).toBeCloseTo(0, 3);
    expect(springAt({ mass: 1, k: 4, amplitude: 1, damping: 0 }, Math.PI)).toBeCloseTo(1);
    expect(springAt({ mass: 1, k: 4, amplitude: 1, damping: 4 }, 1)).toBeCloseTo(3 * Math.exp(-2));
    expect(Number.isFinite(springAt({ mass: 0.1, k: 1, amplitude: 1, damping: 20 }, 30))).toBe(true);
    expect(orbitAt({ distance: 4, eccentricity: 0 }, 1)).toMatchObject({ period: 8, r: 4 });
    expect(lensImage({ focal: 10, distance: 30 }).di).toBeCloseTo(15);
    expect(lensImage({ focal: 10, distance: 10 }).none).toBe(true);
    expect(collide({ m1: 2, v1: 3, m2: 2, v2: 0, elasticity: 1 })).toMatchObject({ u1: 0, u2: 3 });
    expect(epidemic({ r0: 3, days: 7, vaccinated: 80 }).total).toBeLessThan(0.02);
    expect(undecayed({ halfLife: 5 }, 5).filter(Boolean).length).toBeGreaterThan(160);
    const acid = { pKa: 4.76, concentration: 0.1 };
    expect(titrationPh(acid, 0)).toBeCloseTo(2.88, 1);
    expect(titrationPh(acid, equivalence(acid) / 2)).toBeCloseTo(4.76, 1);
    expect(titrationPh(acid, 25)).toBeCloseTo(8.7, 1);
  });

  it.each(Object.keys(SIMS) as SimName[])('the %s simulation reads out at both ends of every slider', (name) => {
    const def = simDef(name);
    for (const end of ['min', 'max', 'value'] as const) {
      const values = Object.fromEntries(def.params.map((p) => [p.name, name === 'lens' && p.name === 'focal' && end === 'value' ? 10 : p[end]]));
      for (const t of [0, def.duration(values)]) for (const r of def.readouts(values, t)) expect(`${r.label}: ${r.value}`).not.toMatch(/NaN|–$|undefined/);
    }
  });
});

describe('maths', () => {
  it('works out probabilities', () => {
    expect(probability('normal', { mean: 100, sd: 15 }, 85, 115)).toBeCloseTo(0.6827, 3);
    expect(probability('normal', { mean: 0, sd: 1 }, null, 1.96)).toBeCloseTo(0.975, 3);
    expect(probability('t', { df: 5 }, null, 2.015)).toBeCloseTo(0.95, 3);
    expect(probability('binomial', { n: 10, p: 0.5 }, 5, 5)).toBeCloseTo(0.2461, 3);
    expect(probability('poisson', { rate: 4 }, null, 2)).toBeCloseTo(0.2381, 3);
    expect(probability('exponential', { rate: 1 }, 1, null)).toBeCloseTo(Math.exp(-1), 6);
  });

  it('finds eigenvectors', () => {
    const e = eigen([2, 1, 1, 2]);
    expect(e.values).toEqual([3, 1]);
    expect(Math.abs(e.vectors[0]![0])).toBeCloseTo(Math.abs(e.vectors[0]![1]));
    expect(eigen([0, -1, 1, 0]).complex).toBe(true);
    expect(eigen([2, 0, 0, 2]).every).toBe(true);
  });

  it('measures a figure', () => {
    const g = ok(parseGeometry('{"points":{"A":[0,0],"B":[4,0],"C":[0,3]},"shapes":["polygon ABC"],"measure":["BC","angle BAC","area ABC"]}'));
    expect(g.measures.map((m) => measureValue(m, g.points))).toEqual([5, 90, 6]);
  });

  it('runs a model, with later results using earlier ones', () => {
    const spec = ok(parseExplore('{"params":[{"name":"L","value":1}],"derived":[{"name":"T","fn":"2pi*sqrt(L/9.8)"},{"name":"f","fn":"1/T"}]}'));
    const env = exploreEnv(spec, { L: 4 });
    expect(env.T).toBeCloseTo(4.014, 2);
    expect(env.f).toBeCloseTo(1 / (env.T as number));
    expect(parseExplore('{"params":[{"name":"a"}],"curves":[{"fn":"constructor(x)"}]}').ok).toBe(false);
    expect(parseExplore('{"params":[{"name":"a"}],"curves":[{"fn":"q*x"}]}').ok).toBe(false);
  });

  it('marks symbols in a formula without breaking its LaTeX', () => {
    expect(markTerms('F = \\frac{m_1}{r^2}', ['r', 'm_1'])).toBe('F = \\frac{{\\htmlClass{art-term art-term-1}{m_1}}}{{\\htmlClass{art-term art-term-0}{r}}^2}');
    expect(markTerms('v_0 + v', ['v'])).toBe('v_0 + {\\htmlClass{art-term art-term-0}{v}}');
    expect(ok(parseFormulaBlock('{"tex":"\\\\href{javascript:alert(1)}{x}=1","terms":[{"tex":"x","name":"it"}]}')).tex).not.toContain('href');
  });
});

describe('biology', () => {
  it('crosses genes', () => {
    const count = (cross: string) => Object.fromEntries(tally(offspring(ok(parsePunnett(cross)).parents)).map((t) => [t.name, t.count]));
    expect(count('Aa x Aa')).toEqual({ AA: 1, Aa: 2, aa: 1 });
    expect(Object.values(count('AaBb × AaBb')).reduce((a, b) => a + b)).toBe(16);
    expect(count('XAXa x XAY')).toEqual({ XAXA: 1, XAXa: 1, XAY: 1, XaY: 1 });
    const kids = offspring(ok(parsePunnett('AaBb x AaBb')).parents).map((g) => phenotype(g, { A: 'tall', a: 'short', B: 'round', b: 'flat' }));
    expect(tally(kids).map((t) => t.count)).toEqual([9, 3, 3, 1]);
    expect(phenotype('XaY', { A: 'sees red', a: 'colour-blind' })).toBe('colour-blind male');
    expect(phenotype('XAXa', { A: 'sees red', a: 'colour-blind' })).toBe('sees red female');
    expect(parsePunnett('Aa x Bb').ok).toBe(false);
    expect(parsePunnett('purple x white').ok).toBe(false);
  });

  it('reads genes and names mutations', () => {
    const dna = ok(parseGene('ATG GTG CAC CTG ACT CCT GAG TAA')).dna;
    expect(translate(dna).map((c) => c.letter).join('')).toBe('MVHLTPE*');
    expect(mutationEffect(dna, dna.replace('GAG', 'GTG'))?.name).toBe('Missense');
    expect(mutationEffect(dna, dna.replace('GAG', 'GAA'))?.name).toBe('Silent');
    expect(mutationEffect(dna, dna.replace('GAG', 'TAG'))?.name).toBe('Nonsense');
    expect(mutationEffect(dna, dna.slice(0, 5) + dna.slice(6))?.name).toBe('Frameshift');
    expect(mutationEffect(dna, dna)).toBeNull();
  });
});

describe('computing', () => {
  it('reads logic with the usual precedence', () => {
    const text = (s: string) => logicText(ok(readLogic(s)));
    expect(text('not A or B and C')).toBe('¬A ∨ (B ∧ C)');
    expect(text('A -> B -> C')).toBe('A → (B → C)');
    expect(text('!(A && B) || C')).toBe('¬(A ∧ B) ∨ C');
    expect(readLogic('A and').ok).toBe(false);
    expect(readLogic('A B').ok).toBe(false);
    expect(readLogic('(A').ok).toBe(false);
  });

  it('De Morgan holds', () => {
    const spec = ok(parseLogic('{"exprs":["not (A and B)","not A or not B"]}'));
    expect(spec.vars).toEqual(['A', 'B']);
    for (const row of logicRows(spec.vars)) expect(evalLogic(spec.exprs[0]!.tree, row)).toBe(evalLogic(spec.exprs[1]!.tree, row));
    expect(logicRows(['A', 'B'])[1]).toEqual({ A: false, B: true });
  });

  it('carries a variable from step to step', () => {
    const t = ok(parseTrace('{"code":"a = 1\\nb = 2","steps":[{"line":1,"vars":{"a":1}},{"line":2,"vars":{"b":[1,2]}},{"line":9}]}'));
    expect(t.steps[1]).toMatchObject({ vars: [['a', '1'], ['b', '[1, 2]']], changed: ['b'] });
    expect(t.steps[2]?.line).toBeNull();
  });
});

describe('study artifacts', () => {
  it('reads dates as people write them', () => {
    expect(yearOf('500 BCE')).toBe(-500);
    expect(yearOf('66 million years ago')).toBe(-66e6);
    expect(yearOf('1914-07-28')).toBeCloseTo(1914.57, 1);
    expect(yearOf('soon')).toBeNull();
  });
  it('needs exactly one right choice', () => {
    expect(ok(parseCheck('{"question":"2+2?","choices":["3","4"],"answer":"4"}')).choices[1]?.right).toBe(true);
    expect(parseCheck('{"question":"2+2?","choices":["3","4"]}').ok).toBe(false);
  });
  it('marks the phrase a note is about, once', () => {
    const a = ok(parseAnnotate('{"text":"to be or not to be","notes":[{"find":"to be","note":"one"},{"find":"to be","note":"two"},{"find":"nowhere","note":"three"}]}'));
    expect(a.parts.map((p) => p.note)).toEqual([0, null, 1]);
  });
});

describe('design artifacts', () => {
  it('lays each slide out for its content, unless it asks for a layout it can fill', () => {
    const deck = ok(
      parseSlides(
        JSON.stringify({
          title: 'Cells',
          slides: [
            { title: 'Cells', subtitle: 'The basics' },
            { title: 'Parts', points: ['Nucleus', 'Membrane'] },
            { title: 'Rate', points: ['Rises'], visual: { kind: 'plot', fns: ['x^2'] } },
            { visual: { kind: 'mermaid', code: 'graph TD; A-->B' } },
            { quote: 'Omnis cellula e cellula', by: 'Virchow' },
            { big: '37T', subtitle: 'cells in you' },
            { title: 'Asks for quote', layout: 'quote', points: ['but has none'] },
            { title: 'Later section' },
            { notes: 'only notes' },
            7
          ]
        })
      )
    );
    expect(deck.slides.map((s) => s.layout)).toEqual(['title', 'points', 'split', 'visual', 'quote', 'big', 'points', 'section']);
    expect(deck.slides[2]!.visual).toBe('```plot\n{"fns":["x^2"]}\n```');
    expect(deck.slides[3]!.visual).toBe('```mermaid\ngraph TD; A-->B\n```');
    expect(deck.theme).toBe('auto');
  });

  it('keeps decks bounded, themed and free of nested design blocks', () => {
    const many = ok(parseSlides(JSON.stringify({ theme: 'OCEAN', slides: Array.from({ length: 80 }, (_, i) => ({ title: `S${i}` })) })));
    expect(many.slides).toHaveLength(MAX_SLIDES);
    expect(many.theme).toBe('ocean');
    expect(many.title).toBe('S0');
    expect(ok(parseSlides('{"theme":"neon","slides":["Just a title"]}')).theme).toBe('auto');
    expect(visualFence({ kind: 'slides', slides: [{ title: 'x' }] })).toBe('');
    expect(visualFence('```poster\n{"title":"x","sections":[{"heading":"a","points":["b"]}]}\n```')).toBe('');
    expect(visualFence({ kind: 'nonsense', a: 1 })).toBe('');
    expect(visualFence('```plot\n{"fns":["sin(x)"]}\n```')).toBe('```plot\n{"fns":["sin(x)"]}\n```');
    expect(visualFence({ kind: 'mermaid', code: 'a ``` b' })).toBe('````mermaid\na ``` b\n````');
    expect(parseSlides('{"slides":[{"notes":"only"}]}').ok).toBe(false);
  });

  it('reads a poster and drops sections with nothing in them', () => {
    const poster = ok(
      parsePoster(JSON.stringify({ title: 'Organelles', stats: [{ value: '2', label: 'kinds' }, { value: '', label: 'no value' }], sections: [{ heading: 'Nucleus', points: ['DNA'] }, { heading: 'Empty' }, 'junk'], callout: 'Remember the wall' }))
    );
    expect(poster.stats).toEqual([{ value: '2', label: 'kinds' }]);
    expect(poster.sections.map((s) => s.heading)).toEqual(['Nucleus']);
    expect(parsePoster('{"sections":[{"heading":"a","points":["b"]}]}').ok).toBe(false);
    expect(parsePoster('{"title":"No sections"}').ok).toBe(false);
  });

  it('places a concept map inside its space, the same way every time, and resolves links by label', () => {
    const source = JSON.stringify({
      center: 'Cell',
      branches: Array.from({ length: 10 }, (_, i) => ({ label: `B${i}`, children: Array.from({ length: 9 }, (_, j) => `B${i}c${j}`) })),
      links: [{ from: 'b0c0', to: 'B1', label: 'feeds' }, { from: 'B0', to: 'missing' }, { from: 'B2', to: 'B2' }]
    });
    const map = ok(parseMap(source));
    expect(map.nodes.filter((n) => n.depth === 1)).toHaveLength(8);
    expect(map.nodes.filter((n) => n.depth === 2)).toHaveLength(8 * 6);
    for (const n of map.nodes) {
      expect(n.x).toBeGreaterThanOrEqual(0);
      expect(n.x).toBeLessThanOrEqual(1000);
      expect(n.y).toBeGreaterThanOrEqual(0);
      expect(n.y).toBeLessThanOrEqual(640);
    }
    expect(map.links).toEqual([{ from: 2, to: 8, label: 'feeds' }]);
    expect(ok(parseMap(source))).toEqual(map);
    expect(parseMap('{"center":"Only","branches":["one"]}').ok).toBe(false);
  });
});

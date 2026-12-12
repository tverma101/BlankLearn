/**
 * The teaching artifacts an AI reply can hold: which fences they are, what
 * the chat calls them, and how the AI is told to write each one. Every
 * artifact is data in a fenced block; the app checks it, draws it and works
 * out the answers (balanced equations, probabilities, currents…) itself.
 * Pure; no DOM.
 */

/** Which lazy chunk draws it. */
export type ArtifactGroup = 'study' | 'math' | 'physics' | 'chemistry' | 'life' | 'code' | 'design';

type Info = {
  group: ArtifactGroup;
  /** In the card's header. */
  label: string;
  /** In a sentence: "Couldn't draw this model." */
  noun: string;
  aliases?: string[];
  /** May also be written as plain text rather than JSON (a SMILES string, an equation). */
  plain?: boolean;
  /** A drawing worth saving as SVG. */
  svg?: boolean;
  /** A worked example, shown to the AI. */
  example: string;
  /** When to reach for it, shown to the AI. */
  use: string;
};

export const ARTIFACTS = {
  explore: {
    group: 'math', label: 'Explore', noun: 'model', aliases: ['model', 'explorable', 'interactive'], svg: true,
    use: 'any formula with sliders (physics, chemistry kinetics, economics, finance…). "derived" values can be used in later ones; "goal" sets a challenge',
    example: '{"title":"Pendulum period","params":[{"name":"L","label":"Length","min":0.2,"max":4,"value":1,"unit":"m"}],"x":{"var":"t","min":0,"max":6,"label":"Time (s)"},"curves":[{"fn":"sin(2pi*t/T)","label":"swing"}],"derived":[{"name":"T","label":"Period","fn":"2pi*sqrt(L/9.8)","unit":"s"}],"goal":{"ask":"Make it swing once every 3 s","fn":"T","target":3,"tolerance":0.05}}'
  },
  steps: {
    group: 'study', label: 'Step by step', noun: 'worked solution', aliases: ['solution', 'worked'],
    use: 'a worked solution, proof or process, shown one step at a time; "ask" makes the learner predict the step first',
    example: '{"title":"Solve it","problem":"$x^2-5x+6=0$","steps":[{"do":"Factor","math":"(x-2)(x-3)=0","why":"two numbers with product 6 and sum -5","ask":"Which two numbers multiply to 6 and add to -5?"}],"answer":"$x=2$ or $x=3$"}'
  },
  check: {
    group: 'study', label: 'Quick check', noun: 'question', aliases: ['predict'],
    use: 'one question mid-explanation, best before the answer is given; say why each wrong choice is tempting',
    example: '{"question":"…","choices":[{"text":"…","why":"…"},{"text":"…","right":true,"why":"…"}],"hint":"…"}'
  },
  order: {
    group: 'study', label: 'Put in order', noun: 'ordering', aliases: ['sequence'],
    use: 'stages, events or steps to put in order (list them in the right order)',
    example: '{"title":"Mitosis","items":["Prophase","Metaphase","Anaphase","Telophase"],"why":"…"}'
  },
  sort: {
    group: 'study', label: 'Sort it', noun: 'sorting task', aliases: ['categorize', 'classify'],
    use: 'things to sort into 2–4 groups',
    example: '{"title":"Acid or base?","groups":{"Acid":["HCl","vinegar"],"Base":["NaOH","soap"]}}'
  },
  compare: {
    group: 'study', label: 'Compare', noun: 'comparison',
    use: 'ideas that get mixed up, side by side; the learner can cover the cells to test themselves',
    example: '{"title":"Mitosis vs meiosis","items":["Mitosis","Meiosis"],"rows":[["Divisions","1","2"],["Cells made","2","4"]]}'
  },
  annotate: {
    group: 'study', label: 'Close read', noun: 'reading', aliases: ['annotation'],
    use: 'a short passage, poem, law, proof or sentence with notes on exact phrases',
    example: '{"title":"…","text":"Shall I compare thee to a summer’s day?","notes":[{"find":"summer’s day","label":"Metaphor","note":"…"}]}'
  },
  timeline: {
    group: 'study', label: 'Timeline', noun: 'timeline',
    use: 'dated events to scale ("to" for a span; BCE years negative)',
    example: '{"title":"…","events":[{"at":1914,"to":1918,"label":"World War I","detail":"…"},{"at":1929,"label":"Wall Street crash"}]}'
  },
  formula: {
    group: 'math', label: 'Formula', noun: 'formula', aliases: ['equation'],
    use: 'what each symbol in a formula means (give each "tex" exactly as it is in the formula)',
    example: '{"title":"Gravity","tex":"F = G\\\\frac{m_1 m_2}{r^2}","terms":[{"tex":"r","name":"distance between centres","unit":"m","note":"doubling it quarters F"}]}'
  },
  geometry: {
    group: 'math', label: 'Geometry', noun: 'figure', aliases: ['figure'], svg: true,
    use: 'a figure with points to drag; lengths, angles and areas are measured by the app',
    example: '{"title":"Right triangle","points":{"A":[0,0],"B":[4,0],"C":[0,3]},"shapes":["polygon ABC","angle BAC"],"measure":["AB","BC","angle ABC","area ABC"]} (shapes: polygon, segment, line, vector, angle; "circle A 2" or "circle AB")'
  },
  matrix: {
    group: 'math', label: 'Transformation', noun: 'transformation', svg: true,
    use: 'what a 2×2 matrix does to the plane; determinant and eigenvectors by the app',
    example: '{"title":"Shear","matrix":[[1,1],[0,1]],"vector":[1,1]}'
  },
  distribution: {
    group: 'math', label: 'Distribution', noun: 'distribution', aliases: ['probability'], svg: true,
    use: 'normal, t, uniform, exponential, binomial or poisson, with a shaded probability worked out by the app',
    example: '{"type":"normal","mean":100,"sd":15,"from":85,"to":115} (binomial: n, p; poisson, exponential: rate; t: df)'
  },
  sim: {
    group: 'physics', label: 'Simulation', noun: 'simulation', aliases: ['simulation'],
    use: 'a ready-made simulation. Choose "sim" and any starting values: projectile (speed, angle, height, gravity), pendulum (length, angle, gravity), spring (mass, k, amplitude, damping), waves (amp1, freq1, amp2, freq2, standing), orbit (distance, eccentricity), gas (particles, temperature, volume), lens (focal, distance), collision (m1, v1, m2, v2, elasticity), decay (halfLife), epidemic (r0, days), predator (prey, predators), titration (pKa, concentration)',
    example: '{"sim":"projectile","title":"Best angle?","speed":20,"angle":30,"ask":"Which angle goes furthest?"}'
  },
  forces: {
    group: 'physics', label: 'Forces', noun: 'force diagram', aliases: ['vectors', 'freebody'], svg: true,
    use: 'a free-body diagram or vector sum (angles in degrees, 0 = right, 90 = up); the app adds them',
    example: '{"title":"Sled","object":"sled","mass":10,"forces":[{"label":"Pull","size":50,"angle":30},{"label":"Friction","size":20,"angle":180}]}'
  },
  circuit: {
    group: 'physics', label: 'Circuit', noun: 'circuit', svg: true,
    use: 'resistors or lamps in ohms: a list is in series, a list inside it is branches in parallel; the app solves it',
    example: '{"title":"…","volts":12,"parts":[100,[200,300]],"lamps":true}'
  },
  molecule: {
    group: 'chemistry', label: 'Molecule', noun: 'molecule', aliases: ['smiles'], plain: true, svg: true,
    use: 'a structure from SMILES; formula, mass and functional groups by the app',
    example: '{"name":"Aspirin","smiles":"CC(=O)Oc1ccccc1C(=O)O"}'
  },
  shape: {
    group: 'chemistry', label: 'Molecular shape', noun: 'shape', aliases: ['vsepr'], plain: true, svg: true,
    use: 'the 3D VSEPR shape of a small molecule or ion',
    example: '{"formula":"NH3"} (add "charge" for ions)'
  },
  reaction: {
    group: 'chemistry', label: 'Reaction', noun: 'reaction', plain: true,
    use: 'an equation to balance, then limiting reactant and yield; write it unbalanced',
    example: '{"equation":"C3H8 + O2 -> CO2 + H2O"}'
  },
  elements: {
    group: 'chemistry', label: 'Periodic table', noun: 'periodic table', aliases: ['periodic'],
    use: 'the periodic table; trend is electronegativity, radius or mass',
    example: '{"title":"Alkali metals","highlight":["Li","Na","K"],"trend":"electronegativity"}'
  },
  energy: {
    group: 'chemistry', label: 'Energy profile', noun: 'energy profile', svg: true,
    use: 'a reaction’s energy profile, with or without a catalyst',
    example: '{"title":"…","reactants":0,"peak":80,"products":-40,"catalyst":50,"unit":"kJ/mol"}'
  },
  punnett: {
    group: 'life', label: 'Punnett square', noun: 'Punnett square', aliases: ['cross'], plain: true,
    use: 'a genetic cross (one to three genes, or X-linked: "XAXa x XAY")',
    example: '{"cross":"Aa x Aa","traits":{"A":"purple","a":"white"}}'
  },
  gene: {
    group: 'life', label: 'Gene', noun: 'gene', aliases: ['dna'], plain: true,
    use: 'DNA to mRNA to protein, with mutations to try (coding strand, up to 60 bases)',
    example: '{"title":"…","dna":"ATGGTGCACCTGACTCCTGAGTAA"}'
  },
  trace: {
    group: 'code', label: 'Code trace', noun: 'code trace', aliases: ['algorithm'],
    use: 'code or an algorithm run one step at a time: line numbers from 1, the variables, and an optional "list" with "mark"ed positions',
    example: '{"title":"…","lang":"python","code":"total = 0\\nfor n in [4, 7]:\\n    total += n","steps":[{"line":1,"vars":{"total":0},"note":"…"},{"line":3,"vars":{"total":4,"n":4},"list":[4,7],"mark":[0],"ask":"What is total now?"}]}'
  },
  slides: {
    group: 'design', label: 'Slides', noun: 'slide deck', aliases: ['deck', 'presentation'],
    use: 'a presentation the learner can present full screen and print: 3–12 slides, each with a short "title" and up to 5 short "points" (not paragraphs), optional "notes" for the speaker, "quote" + "by", "big" (a number with "subtitle"), or a "visual" ({"kind": any visual block\'s name, …its fields}; mermaid: {"kind": "mermaid", "code": "…"}). The first slide is the title slide. "theme": auto, paper, night, ocean, sunset, forest or mono',
    example: '{"title":"Photosynthesis","theme":"forest","slides":[{"title":"Photosynthesis","subtitle":"How plants store sunlight"},{"title":"Two stages","points":["Light reactions make ATP","Calvin cycle fixes CO₂"],"notes":"Ask who has seen a leaf under a microscope."},{"title":"Rate vs light","points":["Rises, then levels off"],"visual":{"kind":"plot","fns":["10x/(2+x)"],"x":[0,10]}},{"big":"~1%","subtitle":"of sunlight becomes sugar"}]}'
  },
  poster: {
    group: 'design', label: 'Poster', noun: 'poster', aliases: ['cheatsheet', 'infographic'],
    use: 'a one-page cheat sheet or infographic to revise from and print: 2–6 "sections" with a "heading" and short "points", up to 4 "stats" ({"value", "label"}), a "callout" to remember; "theme" as for slides',
    example: '{"title":"Cell organelles","subtitle":"What each part does","theme":"ocean","stats":[{"value":"~37 trillion","label":"cells in a human body"}],"sections":[{"heading":"Nucleus","points":["Holds DNA","Controls the cell"]},{"heading":"Mitochondria","points":["Aerobic respiration","Makes ATP"]}],"callout":"Plant cells add a cell wall, chloroplasts and a large vacuole."}'
  },
  map: {
    group: 'design', label: 'Concept map', noun: 'concept map', aliases: ['conceptmap', 'mindmap'],
    use: 'how ideas connect: a "center", 2–8 "branches" each with optional "link" (the relation) and up to 6 "children", plus cross "links" between any two labels; the learner can drag ideas and hide labels to test themselves',
    example: '{"center":"Cell","branches":[{"label":"Nucleus","link":"contains","children":["DNA","Nucleolus"]},{"label":"Ribosome","link":"has","children":["Makes proteins"]},{"label":"Membrane","children":["Controls entry"]}],"links":[{"from":"DNA","to":"Ribosome","label":"codes for"}]}'
  },
  logic: {
    group: 'code', label: 'Logic', noun: 'truth table', aliases: ['truthtable', 'boolean'], plain: true,
    use: 'truth tables; two expressions are compared for equivalence',
    example: '{"exprs":["not (A and B)","not A or not B"]}'
  }
} satisfies Record<string, Info>;

export type ArtifactKind = keyof typeof ARTIFACTS;

export const ARTIFACT_KINDS = Object.keys(ARTIFACTS) as ArtifactKind[];

export const isArtifact = (kind: string): kind is ArtifactKind => Object.hasOwn(ARTIFACTS, kind);

export const artifactInfo = (kind: ArtifactKind): Info => ARTIFACTS[kind];

const BY_NAME: Record<string, ArtifactKind> = Object.fromEntries(
  ARTIFACT_KINDS.flatMap((kind) => [kind, ...(artifactInfo(kind).aliases ?? [])].map((name) => [name, kind]))
);

export function artifactKind(name: string): ArtifactKind | null {
  return Object.hasOwn(BY_NAME, name) ? (BY_NAME[name] as ArtifactKind) : null;
}

/**
 * Whether a fenced block's text could be this artifact. A note that happens
 * to hold a plain ```steps or ```order block keeps showing as text.
 */
export function looksLikeArtifact(kind: ArtifactKind, source: string): boolean {
  const text = source.trim();
  return text.startsWith('{') || (artifactInfo(kind).plain === true && text !== '' && !text.includes('\n'));
}

/** How the AI is told about the artifacts: one line each, with an example the app's own tests draw. */
export const ARTIFACTS_PROMPT = [
  'You can also add an interactive artifact: one fenced block of JSON whose language is the name below. Prefer one that lets the learner do something (predict, adjust, sort) over a static picture. The app draws it and computes every result, so give inputs, never results. Double every backslash in JSON.',
  ...ARTIFACT_KINDS.map((kind) => `- \`\`\`${kind}: ${artifactInfo(kind).use}. ${artifactInfo(kind).example}`)
].join('\n');

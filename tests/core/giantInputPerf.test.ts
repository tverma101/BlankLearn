import { describe, expect, it } from 'vitest';
import { MAX_SOURCE_BYTES } from '../../src/core/constants.js';
import { generateCloze, gradeAnswers } from '../../src/core/index.js';
import { buildAnswerConflictIndex, matchTypedAnswer } from '../../src/core/study.js';
import { sha256Hex } from '../../src/core/hash.js';
import type { GenerateResponse } from '../../src/core/types.js';

/**
 * Giant-input performance regression pins.
 *
 * A pasted blob at the 100 KiB source limit (`MAX_SOURCE_BYTES`) with one
 * unpunctuated line took seconds in `generateCloze`. A companion change
 * fixes that slow path; this file was written from the spec, blind to the
 * fix, so the fix cannot silently change output or stay slow:
 *
 * - Output pins: for several input shapes at 4-20 KiB (where the pre-fix
 *   code is still fast), the inline snapshots freeze the exercise id,
 *   candidate count, blank answers and a hash of `clozeMarkdown` produced
 *   by the pre-fix code. An optimisation that changes any of these fails.
 *   Every shape also asserts determinism (two runs identical), well-formed
 *   blank ranges, and that swapping each placeholder back for its source
 *   span reproduces the source byte for byte.
 * - Time bounds: the at-limit shapes must finish under `TIME_BUDGET_MS`,
 *   scaled by how busy the machine is (`slowdown`).
 *   On the pre-fix code the unpunctuated shapes exceed it and those tests
 *   fail; that failure is the regression signal, so nothing is skipped.
 *
 * Existing coverage this complements (not duplicated): robustness.test.ts
 * already covers oversized-source rejection, one giant word (timed), deep
 * blockquotes/bracket-dense notes, and a 95 KiB all-repeat punctuated
 * document. It does not time the giant-line path it runs, pin output at
 * 2-20 KiB for unpunctuated/comma/line shapes, or bound at-limit prose-word
 * and comma-run inputs.
 */

const VOCAB =
  'photosynthesis chloroplast glucose energy light oxygen mitochondria cellular respiration ATP enzyme membrane protein synthesis water carbon dioxide sunlight electron transport chain';

const TERMS = `photosynthesis chloroplast glucose mitochondria respiration enzyme membrane cytoplasm nucleus ribosome vacuole golgi apparatus lysosome cytoskeleton chromatin chromosome genome allele genotype phenotype mutation protein lipid carbohydrate nucleic acid amino acid peptide bond covalent hydrogen ionic polarity exothermic endothermic equilibrium catalyst inhibitor substrate product activation energy entropy enthalpy thermodynamics kinetics isolation adiabatic isothermal reversible irreversible osmotic diffusion facilitated transport channel carrier pump voltage gradient membrane potential action neuron synapse neurotransmitter receptor ligand hormone insulin glucagon pancreas liver kidney nephron glomerulus filtration reabsorption secretion alveolus bronchioles trachea diaphragm ventilation oxygen carbon dioxide hemoglobin erythrocyte leukocyte platelet plasma antigen antibody immunity pathogen bacteria virus fungus antibiotic vaccine inflammation fever tissue organ system homeostasis feedback stimulus response adaptation evolution natural selection speciation fossil extinction biodiversity ecosystem habitat niche population community biome trophic producer consumer decomposer nitrogen cycle evaporation condensation precipitation runoff groundwater erosion weathering deposition volcano earthquake plate tectonic crust mantle magma lava mineral rock sediment sedimentary metamorphic igneous fossil fuel renewable solar wind hydroelectric geothermal biomass generator turbine alternator circuit voltage current resistance conductor insulator capacitor battery transformer frequency wavelength amplitude spectrum photon electron proton neutron orbit shell valency electronegativity oxidation reduction acid base titration indicator molarity concentration solution solute solvent saturated precipitate electrolyte cathode anode electrolysis corrosion rust alloy metal nonmetal reactivity displacement halogen alkali periodic table group period atomic mass isotope ionisation electron affinity solubility lattice hydration combustion limiting factor temperature intensity chlorophyll stomata guard cell transpiration cohesion adhesion xylem phloem cambium meristem differentiation mitosis meiosis cytokinesis haploid diploid gamete zygote embryo fertilisation pollination seed dispersal germination dormancy auxin gibberellin cytokinin ethylene phototropism gravitropism`.split(
  /\s+/,
);

/** Repeat `unit` and slice to exactly `bytes` chars (all builders are ASCII). */
function sizedUnit(unit: string, bytes: number): string {
  return unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);
}

/** Cycle a varied vocabulary with `separator` to exactly `bytes` chars. */
function sizedWords(words: string[], bytes: number, separator = ' '): string {
  let out = '';
  let index = 0;
  while (out.length < bytes) {
    out += words[index % words.length] + separator;
    index += 1;
  }
  return out.slice(0, bytes);
}

/** Varied real sentences; unlike a word salad this yields real blanks. */
function sentenceRun(bytes: number): string {
  let out = '';
  let i = 0;
  while (out.length < bytes) {
    out += `The ${TERMS[i % TERMS.length]} influences ${TERMS[(i + 37) % TERMS.length]} during ${TERMS[(i + 91) % TERMS.length]}. `;
    i += 1;
  }
  return out.slice(0, bytes);
}

function answersOf(source: string, result: GenerateResponse): string[] {
  return result.blanks.map((blank) => source.slice(blank.range.start, blank.range.end));
}

function fingerprint(source: string, result: GenerateResponse) {
  return {
    exerciseId: result.exerciseId,
    candidateCount: result.stats.candidateCount,
    blankCount: result.blanks.length,
    answers: answersOf(source, result),
    clozeHash: sha256Hex(result.clozeMarkdown).slice(0, 16),
  };
}

/**
 * Blanks must be well-formed and lossless: in-bounds, sorted,
 * non-overlapping ranges, one placeholder per blank, and replacing each
 * placeholder with its source span reproduces the source exactly.
 */
function expectWellFormed(source: string, result: GenerateResponse): void {
  const sorted = [...result.blanks].sort((a, b) => a.range.start - b.range.start);
  let previousEnd = 0;
  for (const blank of sorted) {
    expect(blank.range.start).toBeGreaterThanOrEqual(0);
    expect(blank.range.end).toBeLessThanOrEqual(source.length);
    expect(blank.range.end).toBeGreaterThan(blank.range.start);
    expect(blank.range.start).toBeGreaterThanOrEqual(previousEnd);
    expect(blank).not.toHaveProperty('answer');
    previousEnd = blank.range.end;
  }

  const byId = new Map(
    result.blanks.map((blank) => [blank.blankId, source.slice(blank.range.start, blank.range.end)]),
  );
  let placeholders = 0;
  const restored = result.clozeMarkdown.replace(/⟦BL(\d{6})⟧/g, (_match, digits: string) => {
    placeholders += 1;
    const text = byId.get(`BL${digits}`);
    if (text === undefined) throw new Error(`placeholder BL${digits} has no blank`);
    return text;
  });
  expect(placeholders).toBe(result.blanks.length);
  expect(restored).toBe(source);
}

/** Generate twice: identical responses, well-formed blanks, pinned output. */
function pinOutput(source: string, difficulty: number): GenerateResponse {
  const first = generateCloze({ sourceMarkdown: source, difficulty });
  expect(generateCloze({ sourceMarkdown: source, difficulty })).toEqual(first);
  expectWellFormed(source, first);
  return first;
}

describe('giant-input output pins (pre-fix behaviour)', () => {
  it('pins an unpunctuated small-vocabulary run at 8 KiB', () => {
    const source = sizedUnit(`${VOCAB} `, 8 * 1024);
    const result = pinOutput(source, 65);
    expect(fingerprint(source, result)).toMatchInlineSnapshot(`
      {
        "answers": [],
        "blankCount": 0,
        "candidateCount": 1081,
        "clozeHash": "0b762cb4c000a6de",
        "exerciseId": "ex_d8c730e7887d63baf9f8",
      }
    `);
  });

  it('pins the same run with commas at 8 KiB', () => {
    const source = sizedUnit(`${VOCAB}, `, 8 * 1024);
    const result = pinOutput(source, 65);
    expect(fingerprint(source, result)).toMatchInlineSnapshot(`
      {
        "answers": [],
        "blankCount": 0,
        "candidateCount": 1073,
        "clozeHash": "069b0617e454faf1",
        "exerciseId": "ex_b340fabe87fcaac1f784",
      }
    `);
  });

  it('pins the same run with one period at the very end at 8 KiB', () => {
    const source = `${sizedUnit(`${VOCAB} `, 8 * 1024).trimEnd()}.`;
    const result = pinOutput(source, 65);
    expect(fingerprint(source, result)).toMatchInlineSnapshot(`
      {
        "answers": [],
        "blankCount": 0,
        "candidateCount": 1081,
        "clozeHash": "e607e3a6c6be45e8",
        "exerciseId": "ex_785e95431a5c75efc140",
      }
    `);
  });

  it('pins many one-word lines at 8 KiB', () => {
    const source = sizedWords(TERMS, 8 * 1024, '\n');
    const result = pinOutput(source, 65);
    expect(fingerprint(source, result)).toMatchInlineSnapshot(`
      {
        "answers": [],
        "blankCount": 0,
        "candidateCount": 900,
        "clozeHash": "89af21d103fdd39a",
        "exerciseId": "ex_571e8ce3567f4ce7a32f",
      }
    `);
  });

  it('pins a varied unpunctuated word run at 4 KiB', () => {
    const source = sizedWords(TERMS, 4 * 1024);
    const result = pinOutput(source, 65);
    expect(fingerprint(source, result)).toMatchInlineSnapshot(`
      {
        "answers": [],
        "blankCount": 0,
        "candidateCount": 529,
        "clozeHash": "fdfeca4d8d0fd6fd",
        "exerciseId": "ex_f2b04aebd8497bc79b18",
      }
    `);
  });

  it('pins blank answers for varied sentences at 16 KiB', () => {
    const source = sentenceRun(16 * 1024);
    const result = pinOutput(source, 65);
    expect(result.blanks.length).toBeGreaterThan(0);
    expect(fingerprint(source, result)).toMatchInlineSnapshot(`
      {
        "answers": [
          "neuron influences",
          "receptor influences",
          "ligand influences",
          "glucagon influences",
          "pancreas influences stimulus",
          "liver influences",
          "secretion influences",
          "diaphragm influences",
          "ventilation influences",
          "plasma influences nitrogen",
          "antigen influences cycle",
          "bacteria influences",
          "antibiotic influences",
          "inflammation influences",
          "fever influences",
          "stimulus influences",
          "response influences",
          "adaptation influences",
          "habitat influences",
          "biome influences generator",
          "producer influences alternator",
          "evaporation influences conductor",
          "condensation influences insulator",
          "precipitation influences capacitor",
          "volcano influences spectrum",
          "earthquake influences photon",
          "plate influences electron",
          "sedimentary influences",
          "fossil influences indicator",
          "wind influences",
          "generator influences",
          "turbine influences",
          "alternator influences",
          "insulator influences",
          "transformer influences halogen",
          "frequency influences",
          "proton influences",
          "neutron influences",
          "shell influences electron",
          "titration influences factor",
          "indicator influences",
          "solution influences",
          "electrolysis influences cambium",
          "solubility influences ethylene",
          "factor influences glucose",
          "cell influences nucleus",
          "xylem influences apparatus",
          "cambium influences cytoskeleton",
          "germination influences peptide",
          "gibberellin influences hydrogen",
        ],
        "blankCount": 50,
        "candidateCount": 2113,
        "clozeHash": "5349131afc6a12e7",
        "exerciseId": "ex_d61540392b8535199545",
      }
    `);
  });

  it('keeps Markdown/code/math spans byte-identical inside a long unpunctuated paragraph', () => {
    const inlineCode = '`rate = k * [A]`';
    const inlineMath = '$x^2 + y^2$';
    const fenced = '```ts\nconst rate = k * glucose + oxygen;\n```';
    const source =
      `${sizedWords(TERMS, 6 * 1024)} ${inlineCode} ${sizedWords(TERMS, 3 * 1024)} ${inlineMath} ` +
      `${sizedWords(TERMS, 3 * 1024)}\n${fenced}\n${sizedUnit(`${VOCAB} `, 4 * 1024)}`;

    const result = pinOutput(source, 65);

    for (const span of [inlineCode, inlineMath, fenced]) {
      expect(result.clozeMarkdown).toContain(span);
      const spanStart = source.indexOf(span);
      expect(spanStart).toBeGreaterThanOrEqual(0);
      const spanEnd = spanStart + span.length;
      for (const blank of result.blanks) {
        const overlaps = blank.range.start < spanEnd && blank.range.end > spanStart;
        expect(overlaps, `blank ${blank.blankId} must not overlap ${span.slice(0, 12)}`).toBe(false);
      }
    }
    expect(fingerprint(source, result)).toMatchInlineSnapshot(`
      {
        "answers": [],
        "blankCount": 0,
        "candidateCount": 2126,
        "clozeHash": "c086d6feaffcc91e",
        "exerciseId": "ex_ae3d5a26f4815df5b0ff",
      }
    `);
  });
});

/**
 * How much slower this machine is right now than an idle M-series Mac, from a
 * fixed job that never calls the engine (as `benchmark:100k` does in CI). A
 * busy machine slows both; a regression slows only the engine.
 */
function slowdown(): number {
  const IDLE_MS = 50;
  const text = 'photosynthesis turns light into energy; '.repeat(2_560);
  const started = performance.now();
  let chars = 0;
  for (let pass = 0; pass < 100; pass += 1) for (const word of text.matchAll(/[\p{L}\p{N}]+(?:['’ʼ-][\p{L}\p{N}]+)*/gu)) chars += word[0].length;
  expect(chars).toBeGreaterThan(0);
  return Math.max(1, (performance.now() - started) / IDLE_MS);
}

describe('giant-input time bounds at the source limit', { retry: 2 }, () => {
  const TIME_BUDGET_MS = 1500;

  function timedAtLimit(source: string): { result: GenerateResponse; elapsedMs: number } {
    const started = Date.now();
    const result = generateCloze({ sourceMarkdown: source, difficulty: 45 });
    return { result, elapsedMs: Date.now() - started };
  }

  it('bounds one giant unpunctuated word line at MAX_SOURCE_BYTES', () => {
    const source = 'word '.repeat(MAX_SOURCE_BYTES / 5);
    expect(source.length).toBe(MAX_SOURCE_BYTES);
    const { result, elapsedMs } = timedAtLimit(source);
    expect(elapsedMs, `giant line took ${elapsedMs} ms`).toBeLessThan(TIME_BUDGET_MS * slowdown());
    expect(result.clozeMarkdown).toBe(source);
    expect(result.blanks).toEqual([]);
  }, 30_000);

  it('bounds real study words without periods at MAX_SOURCE_BYTES', () => {
    const source = sizedWords(TERMS, MAX_SOURCE_BYTES);
    expect(source.length).toBe(MAX_SOURCE_BYTES);
    const { result, elapsedMs } = timedAtLimit(source);
    expect(elapsedMs, `unpunctuated prose words took ${elapsedMs} ms`).toBeLessThan(TIME_BUDGET_MS * slowdown());
    expect(result.clozeMarkdown).toBe(source);
    expect(result.blanks).toEqual([]);
  }, 30_000);

  it('bounds a comma-separated run at MAX_SOURCE_BYTES', () => {
    const source = 'word, '.repeat(Math.floor(MAX_SOURCE_BYTES / 6));
    const { result, elapsedMs } = timedAtLimit(source);
    expect(elapsedMs, `comma run took ${elapsedMs} ms`).toBeLessThan(TIME_BUDGET_MS * slowdown());
    expect(result.clozeMarkdown).toBe(source);
    expect(result.blanks).toEqual([]);
  }, 30_000);

  it('bounds 1,000 text exclude overrides on a MAX_SOURCE_BYTES document', () => {
    const source = sentenceRun(MAX_SOURCE_BYTES);
    const exclude = Array.from({ length: 1_000 }, (_, i) => ({ text: TERMS[i % TERMS.length]! }));
    const started = Date.now();
    const first = generateCloze({ sourceMarkdown: source, difficulty: 65, overrides: { exclude } });
    const elapsedMs = Date.now() - started;
    expect(elapsedMs, `1000 text excludes took ${elapsedMs} ms`).toBeLessThan(TIME_BUDGET_MS * slowdown());
    expect(generateCloze({ sourceMarkdown: source, difficulty: 65, overrides: { exclude } })).toEqual(first);
    expectWellFormed(source, first);
  }, 30_000);

  it('bounds 1,000 valid range include overrides on a MAX_SOURCE_BYTES document', () => {
    const lines: string[] = [];
    const include: Array<{ range: { start: number; end: number } }> = [];
    let offset = 0;
    for (let i = 0; i < 1_000; i += 1) {
      const term = `Term${String(i).padStart(4, '0')}alpha`;
      const line = `- **${term}**: explains concept number ${i} in clear biology study notes for review.\n`;
      const start = offset + 4;
      include.push({ range: { start, end: start + term.length } });
      lines.push(line);
      offset += line.length;
    }
    const base = lines.join('');
    const source = (base + 'Extra study sentence for padding. '.repeat(Math.ceil((MAX_SOURCE_BYTES - base.length) / 34))).slice(0, MAX_SOURCE_BYTES);
    expect(source.length).toBe(MAX_SOURCE_BYTES);
    const started = Date.now();
    const first = generateCloze({ sourceMarkdown: source, difficulty: 50, overrides: { include } });
    const elapsedMs = Date.now() - started;
    expect(elapsedMs, `1000 range includes took ${elapsedMs} ms`).toBeLessThan(TIME_BUDGET_MS * slowdown());
    expect(first.blanks.length).toBeGreaterThanOrEqual(1_000);
    expect(generateCloze({ sourceMarkdown: source, difficulty: 50, overrides: { include } })).toEqual(first);
    expectWellFormed(source, first);
  }, 30_000);

  it('bounds close-match grading across hundreds of typoed blanks', () => {
    const lines = Array.from({ length: 300 }, (_, i) => {
      const term = `Term${String(i).padStart(3, '0')}alpha`;
      return `- **${term}**: explains concept number ${i} in detail.`;
    });
    const source = lines.join('\n');
    const include: Array<{ range: { start: number; end: number } }> = [];
    for (let i = 0; i < 300; i += 1) {
      const term = `Term${String(i).padStart(3, '0')}alpha`;
      const start = source.indexOf(term);
      include.push({ range: { start, end: start + term.length } });
    }
    const generationInput = { sourceMarkdown: source, difficulty: 50, overrides: { include } };
    const generated = generateCloze(generationInput);
    expect(generated.blanks.length).toBeGreaterThanOrEqual(300);
    const answers = generated.blanks.map((blank) => {
      const raw = source.slice(blank.range.start, blank.range.end);
      return { blankId: blank.blankId, value: `${raw.slice(0, -1)}z` };
    });
    const started = Date.now();
    const graded = gradeAnswers({ generationInput, exerciseId: generated.exerciseId, answers });
    const elapsedMs = Date.now() - started;
    expect(elapsedMs, `grading ${generated.blanks.length} typoed blanks took ${elapsedMs} ms`).toBeLessThan(TIME_BUDGET_MS * slowdown());
    expect(graded.score.total).toBe(generated.blanks.length);
  }, 30_000);

  it('bounds grading with 300 blanks carrying 50 hyphenated and charged aliases each', () => {
    const lines = Array.from({ length: 300 }, (_, i) => {
      const term = `Term${String(i).padStart(3, '0')}alpha`;
      return `- **${term}**: explains concept number ${i} in detail.`;
    });
    const source = lines.join('\n');
    const include: Array<{ range: { start: number; end: number }; acceptedAnswers: string[] }> = [];
    for (let i = 0; i < 300; i += 1) {
      const term = `Term${String(i).padStart(3, '0')}alpha`;
      const start = source.indexOf(term);
      const acceptedAnswers = Array.from({ length: 48 }, (_, j) => `alt-${i}-${j}-term`);
      acceptedAnswers.push(`Cl⁻`, `acid-base-${i}`);
      include.push({ range: { start, end: start + term.length }, acceptedAnswers });
    }
    const generationInput = { sourceMarkdown: source, difficulty: 50, overrides: { include } };
    const generated = generateCloze(generationInput);
    const answers = generated.blanks.map((blank) => {
      const raw = source.slice(blank.range.start, blank.range.end);
      return { blankId: blank.blankId, value: `${raw.slice(0, -1)}z` };
    });
    const started = Date.now();
    const graded = gradeAnswers({ generationInput, exerciseId: generated.exerciseId, answers });
    const elapsedMs = Date.now() - started;
    expect(elapsedMs, `grading with 15,000 hyphenated/charged aliases took ${elapsedMs} ms`).toBeLessThan(TIME_BUDGET_MS * slowdown());
    expect(graded.score.total).toBe(generated.blanks.length);
  }, 30_000);

  it('keeps buildAnswerConflictIndex equivalent to direct array matching across charged, dashed, and neutral answers', () => {
    const pool = [
      'Cl⁻', 'Cl+', 'Cl-', 'Cl', 'Cl–', 'Na+', 'Na', 'OH⁻', 'SO₄²⁻', '$Cl^-$',
      'Pa', 'Pa-', 'DNA', 'DNA-', 'acid-base', 'the acid-base', 'a substance that donates H⁺',
      'foo-', 'foo+', 'café', 'mitochondria', 'ATP (energy)'
    ];
    const entries = pool.map((answer, i) => ({ id: `id_${i}`, answers: [answer] }));
    for (const normalization of [undefined, { stripDiacritics: true }] as const) {
      const indexed = buildAnswerConflictIndex(entries, normalization);
      for (let i = 0; i < pool.length; i += 1) {
        const expected = pool[i]!;
        const others = pool.filter((_v, j) => j !== i);
        const matcher = indexed(`id_${i}`);
        for (const submitted of [...pool, 'Cl−', 'Cl^+', 'Cl^{2-}', 'cafe', 'mitochondira', 'the Cl⁻', 'acid-baze']) {
          const direct = matchTypedAnswer(expected, submitted, 'term', others, normalization);
          const viaIndex = matchTypedAnswer(expected, submitted, 'term', matcher, normalization);
          expect(viaIndex, `${expected} vs ${submitted} (strip=${Boolean(normalization)})`).toEqual(direct);
        }
      }
    }
  });
});

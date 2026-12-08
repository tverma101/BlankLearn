/**
 * Conservative English inflectional variants for answer visibility.
 *
 * Basis: English has a closed set of inflectional suffixes (plural/possessive
 * nouns; -s, -ed, -ing verbs) that change grammatical form without creating a
 * new lexeme. See the University of Nevada, Las Vegas overview of inflectional
 * morphemes (https://nagelhout.faculty.unlv.edu/AGiC/s4d.html) and Cambridge
 * Dictionary's spelling rules for plurals and regular verb forms
 * (https://dictionary.cambridge.org/grammar/british-grammar/plurals).
 *
 * This is intentionally narrower than Porter/Snowball stemming. Derivational
 * suffixes such as -ular, -ization, -ic and -ity create different words, so
 * `cell`/`cellular`/`cellulose`, `ion`/`ionization`/`region`, and
 * `acid`/`acidic`/`placidity` must stay distinct. Irregular plurals are a
 * closed, explicit map rather than a guessed suffix rule.
 */

const IRREGULAR_PLURALS = new Map<string, readonly string[]>([
  ['addendum', ['addenda', 'addendums']],
  ['alga', ['algae']],
  ['alumna', ['alumnae', 'alumnas']],
  ['alumnus', ['alumni']],
  ['alveolus', ['alveoli', 'alveoluses']],
  ['amoeba', ['amoebae', 'amoebas']],
  ['analysis', ['analyses']],
  ['antenna', ['antennae', 'antennas']],
  ['appendix', ['appendices', 'appendixes']],
  ['axis', ['axes']],
  ['bacillus', ['bacilli', 'bacilluses']],
  ['basis', ['bases']],
  ['bacterium', ['bacteria']],
  ['bronchus', ['bronchi', 'bronchuses']],
  ['cactus', ['cacti', 'cactuses']],
  ['carcinoma', ['carcinomas', 'carcinomata']],
  ['calf', ['calves']],
  ['child', ['children']],
  ['cilium', ['cilia', 'ciliums']],
  ['coccus', ['cocci', 'coccuses']],
  ['cornea', ['corneas', 'corneae']],
  ['corpus', ['corpora', 'corpuses']],
  ['cortex', ['cortices', 'cortexes']],
  ['criterion', ['criteria']],
  ['crisis', ['crises']],
  ['curriculum', ['curricula', 'curriculums']],
  ['curve', ['curves']],
  ['datum', ['data']],
  ['diagnosis', ['diagnoses']],
  ['die', ['dice', 'dies']],
  ['dogma', ['dogmas', 'dogmata']],
  ['elf', ['elves']],
  ['emphasis', ['emphases']],
  ['epoch', ['epochs']],
  ['erratum', ['errata']],
  ['focus', ['foci', 'focuses']],
  ['foot', ['feet']],
  ['formula', ['formulas', 'formulae']],
  ['fez', ['fezzes']],
  ['fimbria', ['fimbriae', 'fimbrias']],
  ['flagellum', ['flagella', 'flagellums']],
  ['forum', ['fora', 'forums']],
  ['fungus', ['fungi', 'funguses']],
  ['ganglion', ['ganglia', 'ganglions']],
  ['genus', ['genera', 'genuses']],
  ['glomerulus', ['glomeruli', 'glomeruluses']],
  ['goose', ['geese']],
  ['half', ['halves']],
  ['helix', ['helices', 'helixes']],
  ['hoof', ['hooves', 'hoofs']],
  ['hypothesis', ['hypotheses']],
  ['index', ['indices', 'indexes']],
  ['knife', ['knives']],
  ['larva', ['larvae']],
  ['leaf', ['leaves']],
  ['lemma', ['lemmas', 'lemmata']],
  ['life', ['lives']],
  ['loaf', ['loaves']],
  ['locus', ['loci', 'locuses']],
  ['louse', ['lice']],
  ['man', ['men']],
  ['matrix', ['matrices', 'matrixes']],
  ['maximum', ['maxima', 'maximums']],
  ['medium', ['media', 'mediums']],
  ['melanoma', ['melanomas', 'melanomata']],
  ['memorandum', ['memoranda', 'memorandums']],
  ['metastasis', ['metastases']],
  ['minimum', ['minima', 'minimums']],
  ['minutia', ['minutiae', 'minutias']],
  ['mitochondrion', ['mitochondria']],
  ['monarch', ['monarchs']],
  ['mouse', ['mice']],
  ['nebula', ['nebulae', 'nebulas']],
  ['nemesis', ['nemeses']],
  ['nucleolus', ['nucleoli', 'nucleoluses']],
  ['nucleus', ['nuclei', 'nucleuses']],
  ['oasis', ['oases']],
  ['octopus', ['octopi', 'octopuses']],
  ['persona', ['personae', 'personas']],
  ['optimum', ['optima', 'optimums']],
  ['ovum', ['ova']],
  ['ox', ['oxen']],
  ['parenthesis', ['parentheses']],
  ['pelvis', ['pelves', 'pelvises']],
  ['patriarch', ['patriarchs']],
  ['person', ['people', 'persons']],
  ['phylum', ['phyla', 'phylums']],
  ['phenomenon', ['phenomena']],
  ['pilus', ['pili', 'piluses']],
  ['prognosis', ['prognoses']],
  ['pupa', ['pupae']],
  ['quantum', ['quanta', 'quantums']],
  ['quiz', ['quizzes']],
  ['radius', ['radii', 'radiuses']],
  ['retina', ['retinas', 'retinae']],
  ['sarcoma', ['sarcomas', 'sarcomata']],
  ['scarf', ['scarves', 'scarfs']],
  ['schema', ['schemas', 'schemata']],
  ['self', ['selves']],
  ['shelf', ['shelves']],
  ['soma', ['somas', 'somata']],
  ['spectrum', ['spectra', 'spectrums']],
  ['stasis', ['stases']],
  ['stigma', ['stigmas', 'stigmata']],
  ['stimulus', ['stimuli', 'stimuluses']],
  ['stoma', ['stomas', 'stomata']],
  ['stomach', ['stomachs']],
  ['stratum', ['strata', 'stratums']],
  ['streptococcus', ['streptococci', 'streptococcuses']],
  ['staphylococcus', ['staphylococci', 'staphylococcuses']],
  ['syllabus', ['syllabi', 'syllabuses']],
  ['synopsis', ['synopses']],
  ['synthesis', ['syntheses']],
  ['testis', ['testes']],
  ['thesis', ['theses']],
  ['thief', ['thieves']],
  ['taxon', ['taxa', 'taxons']],
  ['tooth', ['teeth']],
  ['trauma', ['traumas', 'traumata']],
  ['vertebra', ['vertebrae']],
  ['vertex', ['vertices', 'vertexes']],
  ['villus', ['villi', 'villuses']],
  ['vita', ['vitae', 'vitas']],
  ['wharf', ['wharves', 'wharfs']],
  ['wife', ['wives']],
  ['wolf', ['wolves']],
  ['woman', ['women']],
]);

// A few words are spelled the same in singular and plural, or end in -s but are
// not plurals. They must not be shortened into a different word.
const NO_SINGULAR_STRIP = new Set([
  'analysis',
  'apparatus',
  'athletics',
  'axis',
  'basis',
  'bus',
  'cactus',
  'corpus',
  'crisis',
  'diagnosis',
  'diabetes',
  'economics',
  'ethics',
  'focus',
  'fungus',
  'gas',
  'genus',
  'gymnastics',
  'herpes',
  'mathematics',
  'measles',
  'means',
  'news',
  'nucleus',
  'oasis',
  'octopus',
  'parenthesis',
  'physics',
  'politics',
  'prognosis',
  'rabies',
  'radius',
  'series',
  'species',
  'statistics',
  'status',
  'stimulus',
  'syllabus',
  'synopsis',
  'testis',
  'thesis',
  'virus',
]);

const IRREGULAR_SINGULARS = new Map<string, string[]>();
for (const [singular, plurals] of IRREGULAR_PLURALS) {
  for (const plural of plurals) {
    const values = IRREGULAR_SINGULARS.get(plural) ?? [];
    if (!values.includes(singular)) values.push(singular);
    IRREGULAR_SINGULARS.set(plural, values);
  }
}
// These plural spellings are also the present-tense form of a different verb.
for (const [plural, singulars] of [
  ['leaves', ['leaf', 'leave']],
  ['lives', ['life', 'live']],
  ['bases', ['base', 'basis']],
  ['axes', ['axis', 'axe']],
] as const) {
  const values = IRREGULAR_SINGULARS.get(plural) ?? [];
  for (const singular of singulars) if (!values.includes(singular)) values.push(singular);
  IRREGULAR_SINGULARS.set(plural, values);
}

const MORPHABLE_SURFACE_RE = /^[\p{L}\p{M}\s'’\-‐‑]+$/u;
const VOWEL_RE = /[aeiouy]/i;
const CVC_END_RE = /[^aeiouy][aeiouy][^aeiouywxy]$/i;

function isConsonant(char: string | undefined): boolean {
  return char !== undefined && /[a-z]/i.test(char) && !VOWEL_RE.test(char);
}

function isSingleSyllableCvc(word: string): boolean {
  if (word.length < 3 || !CVC_END_RE.test(word)) return false;
  const vowelGroups = word.match(/[aeiouy]+/gi)?.length ?? 0;
  return vowelGroups === 1;
}

function hasCvcEnding(word: string): boolean {
  return word.length >= 3 && CVC_END_RE.test(word);
}

function addAll(target: Set<string>, values: Iterable<string>): void {
  for (const value of values) target.add(value);
}

function pluralForms(base: string): Set<string> {
  const out = new Set<string>();
  const irregular = IRREGULAR_PLURALS.get(base);
  if (irregular) {
    addAll(out, irregular);
    return out;
  }
  if (IRREGULAR_SINGULARS.has(base)) return out;

  if (/[^aeiouy]y$/i.test(base)) {
    out.add(`${base.slice(0, -1)}ies`);
  } else if (/(?:s|x|z|ch|sh)$/i.test(base)) {
    out.add(`${base}es`);
  } else if (/o$/i.test(base)) {
    out.add(`${base}s`);
    out.add(`${base}es`);
  } else if (/fe$/i.test(base)) {
    out.add(`${base}s`);
    out.add(`${base.slice(0, -2)}ves`);
  } else if (/f$/i.test(base)) {
    out.add(`${base}s`);
    out.add(`${base.slice(0, -1)}ves`);
  } else {
    out.add(`${base}s`);
  }
  return out;
}

function pastForms(base: string): Set<string> {
  const out = new Set<string>();
  if (base.length < 3) return out;

  if (/e$/i.test(base)) {
    out.add(`${base}d`);
  } else if (/[^aeiouy]y$/i.test(base)) {
    out.add(`${base.slice(0, -1)}ied`);
  } else if (/c$/i.test(base)) {
    out.add(`${base}ked`);
  } else if (isSingleSyllableCvc(base)) {
    out.add(`${base}${base.slice(-1)}ed`);
  } else {
    out.add(`${base}ed`);
    // Multi-syllable CVC verbs differ on final-consonant doubling by stress
    // (visit -> visited, prefer -> preferred). Include both spellings; the
    // source text decides which one is actually visible.
    if (hasCvcEnding(base)) out.add(`${base}${base.slice(-1)}ed`);
  }
  return out;
}

function ingForms(base: string): Set<string> {
  const out = new Set<string>();
  if (base.length < 3) return out;

  if (/ie$/i.test(base)) {
    out.add(`${base.slice(0, -2)}ying`);
  } else if (/(?:ee|ye|oe)$/i.test(base)) {
    out.add(`${base}ing`);
  } else if (/e$/i.test(base)) {
    out.add(`${base.slice(0, -1)}ing`);
  } else if (/c$/i.test(base)) {
    out.add(`${base}king`);
  } else if (isSingleSyllableCvc(base)) {
    out.add(`${base}${base.slice(-1)}ing`);
  } else {
    out.add(`${base}ing`);
    if (hasCvcEnding(base)) out.add(`${base}${base.slice(-1)}ing`);
  }
  return out;
}

function possessiveForms(form: string): Set<string> {
  const out = new Set<string>();
  if (form.includes("'") || form.includes('’') || form.length === 0) return out;
  out.add(`${form}'s`);
  out.add(`${form}’s`);
  if (form.endsWith('s')) {
    out.add(`${form}'`);
    out.add(`${form}’`);
  }
  return out;
}

function addVerbForms(target: Set<string>, base: string): void {
  addAll(target, pluralForms(base));
  addAll(target, pastForms(base));
  addAll(target, ingForms(base));
}

function addInflectedBase(target: Set<string>, base: string): void {
  target.add(base);
  addVerbForms(target, base);
}

/** Bases from a single word after stripping only inflectional endings. */
function wordBases(raw: string): string[] {
  const word = raw.toLowerCase().replace(/’/g, "'");
  const out = new Set<string>([word]);
  if (word === '') return [];

  const irregular = IRREGULAR_SINGULARS.get(word);
  if (irregular) {
    addAll(out, irregular);
    return [...out];
  }

  let base = word;
  if (base.endsWith("'s")) base = base.slice(0, -2);
  else if (base.endsWith("'")) base = base.slice(0, -1);
  if (base !== word) out.add(base);

  if (IRREGULAR_SINGULARS.has(base)) {
    addAll(out, IRREGULAR_SINGULARS.get(base) ?? []);
    return [...out];
  }
  if (IRREGULAR_PLURALS.has(base) || NO_SINGULAR_STRIP.has(base)) {
    return [...out];
  }

  if (base.endsWith('ies') && base.length > 3) {
    out.add(`${base.slice(0, -3)}y`);
  }
  if (base.endsWith('es') && base.length > 3) {
    const esStem = base.slice(0, -2);
    const esStemLooksRight =
      esStem.length >= 3 && /(?:s|x|z|ch|sh|o)$/i.test(esStem);
    if (esStemLooksRight) out.add(esStem);
    const sStem = base.slice(0, -1);
    // `boxes` is box + es, not boxe + s. Only fall back to the single-s
    // spelling when the -es stem cannot itself be a base (`enzymes`).
    if (!esStemLooksRight && sStem.length >= 3) out.add(sStem);
  }
  if (
    base.endsWith('s') &&
    base.length > 3 &&
    !base.endsWith('ss') &&
    !/(?:us|is|os|ics|ous|ness)$/i.test(base)
  ) {
    out.add(base.slice(0, -1));
  }

  if (base.endsWith('ing') && base.length > 4) {
    const stem = base.slice(0, -3);
    if (stem.endsWith('y') && stem.length === 2) {
      out.add(`${stem.slice(0, -1)}ie`);
    } else if (stem.endsWith('ck')) {
      out.add(stem);
      out.add(stem.slice(0, -1));
    } else if (isSingleSyllableCvc(stem)) {
      out.add(`${stem}e`);
    } else {
      out.add(stem);
      out.add(`${stem}e`);
      if (stem.length > 2 && isConsonant(stem.at(-1)) && stem.at(-1) === stem.at(-2)) {
        out.add(stem.slice(0, -1));
      }
    }
  }

  if (base.endsWith('ed') && base.length > 3) {
    const stem = base.slice(0, -2);
    if (stem.length > 0 && stem.endsWith('i')) {
      out.add(stem.length > 2 ? `${stem.slice(0, -1)}y` : `${stem.slice(0, -1)}ie`);
    } else if (stem.endsWith('ck')) {
      out.add(stem);
      out.add(stem.slice(0, -1));
    } else if (isSingleSyllableCvc(stem)) {
      out.add(`${stem}e`);
    } else {
      out.add(stem);
      out.add(`${stem}e`);
      if (stem.length > 2 && isConsonant(stem.at(-1)) && stem.at(-1) === stem.at(-2)) {
        out.add(stem.slice(0, -1));
      }
    }
  }

  return [...out];
}

function wordVariants(raw: string): Set<string> {
  const word = raw.toLowerCase().replace(/’/g, "'");
  const out = new Set<string>([word]);
  const bases = wordBases(raw);
  let inflected = false;
  for (const base of bases) {
    if (base === word) continue;
    inflected = true;
    addInflectedBase(out, base);
  }
  // If the surface is already inflected, its lemma forms above are enough;
  // generating another round of suffixes from the inflected form only adds
  // non-words such as `analysesed`.
  if (!inflected) addInflectedBase(out, word);

  // Possessives apply to the base and to every singular/plural form.
  for (const form of [...out]) {
    addAll(out, possessiveForms(form));
  }
  // The source may use a typographic apostrophe while a candidate uses ASCII.
  for (const form of [...out]) {
    if (form.includes("'")) out.add(form.replace(/'/g, '’'));
  }
  return out;
}

function separatorVariants(surface: string): string[] {
  const out = new Set<string>([surface]);
  const hyphenated = surface.replace(/\s+/g, '-');
  if (hyphenated !== surface) out.add(hyphenated);
  const spaced = surface.replace(/[-‐‑]/g, ' ').replace(/\s+/g, ' ').trim();
  if (spaced !== surface) out.add(spaced);
  return [...out];
}

/**
 * All surface spellings that are grammatical variants of `surface`.
 * Case is handled by the caller's case-insensitive search.
 */
export function inflectionalVariants(surface: string): string[] {
  const trimmed = surface.trim();
  if (trimmed === '') return [];
  const out = new Set<string>(separatorVariants(trimmed));
  if (!MORPHABLE_SURFACE_RE.test(trimmed)) return [...out];

  const match = /([\p{L}]+(?:['’][\p{L}]*)?)([^\p{L}]*)$/u.exec(trimmed);
  if (!match) return [...out];
  const prefix = trimmed.slice(0, match.index);
  const word = match[1] as string;
  const suffix = match[2] as string;

  for (const form of wordVariants(word)) {
    const combined = `${prefix}${form}${suffix}`;
    out.add(combined);
    for (const variant of separatorVariants(combined)) out.add(variant);
  }
  return [...out];
}

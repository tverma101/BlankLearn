/** Shared dependency-free chemistry syntax for candidate extraction and typing. */
const ELEMENTS = new Set(
  (
    'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og'
  ).split(/\s+/),
);

// Single-element formulas that are plausible with a stoichiometric digit (O2, H2, N2, ...).
const SINGLE_SEGMENT_OK = new Set(['H', 'C', 'N', 'O', 'F', 'P', 'S', 'Cl', 'Br', 'I']);

type ElementSeg = { symbol: string; digits: string };

function parseSegments(token: string): ElementSeg[] | null {
  const segs: ElementSeg[] = [];
  const re = /([A-Z][a-z]?)(\d*)/gy;
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(token)) !== null) {
    if (m.index !== pos) return null;
    segs.push({ symbol: m[1] as string, digits: m[2] as string });
    pos = re.lastIndex;
    if (pos >= token.length) break;
  }
  return pos === token.length && segs.length > 0 ? segs : null;
}

function allElements(segs: ElementSeg[] | null): boolean {
  return segs !== null && segs.every((s) => ELEMENTS.has(s.symbol));
}

/**
 * Conservative chemistry check: the token must segment entirely into real
 * element symbols and either carry a stoichiometric digit (H2O, CO2,
 * Fe2(SO4)3) or be a multi-element symbol with a two-letter element (NaCl,
 * HCl). Plain capitalised words and acronyms do not qualify.
 */
export function validateChemistry(token: string): boolean {
  const parenAt = token.indexOf('(');
  if (parenAt >= 0) {
    const m = /^((?:[A-Z][a-z]?\d*)+)\(((?:[A-Z][a-z]?\d*)+)\)(\d*)$/.exec(token);
    if (!m) return false;
    return allElements(parseSegments(m[1] as string)) && allElements(parseSegments(m[2] as string));
  }
  const segs = parseSegments(token);
  if (!allElements(segs) || segs === null) return false;
  const hasDigit = /\d/.test(token);
  if (segs.length >= 2) return hasDigit || segs.some((s) => s.symbol.length === 2);
  return hasDigit && SINGLE_SEGMENT_OK.has((segs[0] as ElementSeg).symbol);
}

// Common English words/abbreviations that also happen to spell an element
// symbol need explicit charge notation. In particular "No-" in ordinary
// prose is not automatically an ion, and all-caps CO/NO are ambiguous too.
const AMBIGUOUS_SINGLE_ELEMENTS = new Set(['Am', 'As', 'At', 'Be', 'Co', 'He', 'In', 'No', 'Re']);

/** Recognize an ASCII charge context without treating every acronym as an
 * element sequence. A digit or a genuine mixed-case element is a signal;
 * all-uppercase letter-only expressions need explicit TeX/Unicode charge. */
export function hasChargeFormulaContext(token: string): boolean {
  if (validateChemistry(token)) return true;
  const segs = parseSegments(token);
  if (!allElements(segs) || segs === null || segs.length !== 1) return false;
  const { symbol, digits } = segs[0] as ElementSeg;
  return Boolean(digits) || (symbol.length === 2 && !AMBIGUOUS_SINGLE_ELEMENTS.has(symbol));
}

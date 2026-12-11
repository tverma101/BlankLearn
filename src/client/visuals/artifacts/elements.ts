/** The 118 elements (IUPAC abridged masses, Pauling electronegativities, Cordero covalent radii in pm). Pure reference data. */

export type Element = { z: number; symbol: string; name: string; mass: number; en: number | null; radius: number | null; group: number | null; period: number; kind: ElementKind };
export type ElementKind = 'alkali metal' | 'alkaline earth metal' | 'transition metal' | 'post-transition metal' | 'metalloid' | 'reactive nonmetal' | 'halogen' | 'noble gas' | 'lanthanide' | 'actinide' | 'unknown';

// symbol name mass electronegativity radius, in order of atomic number; – where there is no settled value.
const DATA = `H Hydrogen 1.008 2.20 31|He Helium 4.0026 - 28|Li Lithium 6.94 0.98 128|Be Beryllium 9.0122 1.57 96|B Boron 10.81 2.04 84|C Carbon 12.011 2.55 76|N Nitrogen 14.007 3.04 71|O Oxygen 15.999 3.44 66|F Fluorine 18.998 3.98 57|Ne Neon 20.180 - 58
Na Sodium 22.990 0.93 166|Mg Magnesium 24.305 1.31 141|Al Aluminium 26.982 1.61 121|Si Silicon 28.085 1.90 111|P Phosphorus 30.974 2.19 107|S Sulfur 32.06 2.58 105|Cl Chlorine 35.45 3.16 102|Ar Argon 39.95 - 106
K Potassium 39.098 0.82 203|Ca Calcium 40.078 1.00 176|Sc Scandium 44.956 1.36 170|Ti Titanium 47.867 1.54 160|V Vanadium 50.942 1.63 153|Cr Chromium 51.996 1.66 139|Mn Manganese 54.938 1.55 139|Fe Iron 55.845 1.83 132|Co Cobalt 58.933 1.88 126|Ni Nickel 58.693 1.91 124|Cu Copper 63.546 1.90 132|Zn Zinc 65.38 1.65 122|Ga Gallium 69.723 1.81 122|Ge Germanium 72.630 2.01 120|As Arsenic 74.922 2.18 119|Se Selenium 78.971 2.55 120|Br Bromine 79.904 2.96 120|Kr Krypton 83.798 3.00 116
Rb Rubidium 85.468 0.82 220|Sr Strontium 87.62 0.95 195|Y Yttrium 88.906 1.22 190|Zr Zirconium 91.224 1.33 175|Nb Niobium 92.906 1.6 164|Mo Molybdenum 95.95 2.16 154|Tc Technetium 97 1.9 147|Ru Ruthenium 101.07 2.2 146|Rh Rhodium 102.91 2.28 142|Pd Palladium 106.42 2.20 139|Ag Silver 107.87 1.93 145|Cd Cadmium 112.41 1.69 144|In Indium 114.82 1.78 142|Sn Tin 118.71 1.96 139|Sb Antimony 121.76 2.05 139|Te Tellurium 127.60 2.1 138|I Iodine 126.90 2.66 139|Xe Xenon 131.29 2.60 140
Cs Caesium 132.91 0.79 244|Ba Barium 137.33 0.89 215|La Lanthanum 138.91 1.10 207|Ce Cerium 140.12 1.12 204|Pr Praseodymium 140.91 1.13 203|Nd Neodymium 144.24 1.14 201|Pm Promethium 145 - 199|Sm Samarium 150.36 1.17 198|Eu Europium 151.96 - 198|Gd Gadolinium 157.25 1.20 196|Tb Terbium 158.93 - 194|Dy Dysprosium 162.50 1.22 192|Ho Holmium 164.93 1.23 192|Er Erbium 167.26 1.24 189|Tm Thulium 168.93 1.25 190|Yb Ytterbium 173.05 - 187|Lu Lutetium 174.97 1.27 187|Hf Hafnium 178.49 1.3 175|Ta Tantalum 180.95 1.5 170|W Tungsten 183.84 2.36 162|Re Rhenium 186.21 1.9 151|Os Osmium 190.23 2.2 144|Ir Iridium 192.22 2.20 141|Pt Platinum 195.08 2.28 136|Au Gold 196.97 2.54 136|Hg Mercury 200.59 2.00 132|Tl Thallium 204.38 1.62 145|Pb Lead 207.2 2.33 146|Bi Bismuth 208.98 2.02 148|Po Polonium 209 2.0 140|At Astatine 210 2.2 150|Rn Radon 222 - 150
Fr Francium 223 0.7 260|Ra Radium 226 0.9 221|Ac Actinium 227 1.1 215|Th Thorium 232.04 1.3 206|Pa Protactinium 231.04 1.5 200|U Uranium 238.03 1.38 196|Np Neptunium 237 1.36 190|Pu Plutonium 244 1.28 187|Am Americium 243 1.3 180|Cm Curium 247 - 169|Bk Berkelium 247 - -|Cf Californium 251 - -|Es Einsteinium 252 - -|Fm Fermium 257 - -|Md Mendelevium 258 - -|No Nobelium 259 - -|Lr Lawrencium 262 - -|Rf Rutherfordium 267 - -|Db Dubnium 268 - -|Sg Seaborgium 269 - -|Bh Bohrium 270 - -|Hs Hassium 269 - -|Mt Meitnerium 278 - -|Ds Darmstadtium 281 - -|Rg Roentgenium 282 - -|Cn Copernicium 285 - -|Nh Nihonium 286 - -|Fl Flerovium 289 - -|Mc Moscovium 290 - -|Lv Livermorium 293 - -|Ts Tennessine 294 - -|Og Oganesson 294 - -`;

const NOBLE = [0, 2, 10, 18, 36, 54, 86, 118];

/** Period and group (null in the two rows drawn below the table). */
function place(z: number): { period: number; group: number | null } {
  const period = NOBLE.findIndex((n) => z <= n);
  const into = z - (NOBLE[period - 1] as number);
  const size = (NOBLE[period] as number) - (NOBLE[period - 1] as number);
  if (into <= 2 && period > 1) return { period, group: into };
  if (period === 1) return { period, group: z === 1 ? 1 : 18 };
  if (size === 32 && into >= 3 && into <= 16) return { period, group: null };
  return { period, group: 18 - (size - into) };
}

const METALLOIDS = new Set(['B', 'Si', 'Ge', 'As', 'Sb', 'Te']);
const NONMETALS = new Set(['H', 'C', 'N', 'O', 'P', 'S', 'Se']);

function kindOf(symbol: string, z: number, group: number | null): ElementKind {
  if (z > 108 && z !== 112) return 'unknown';
  if (NONMETALS.has(symbol)) return 'reactive nonmetal';
  if (METALLOIDS.has(symbol)) return 'metalloid';
  if (group === null) return z < 89 ? 'lanthanide' : 'actinide';
  if (group === 1) return 'alkali metal';
  if (group === 2) return 'alkaline earth metal';
  if (group === 17) return 'halogen';
  if (group === 18) return 'noble gas';
  return group <= 12 ? 'transition metal' : 'post-transition metal';
}

export const ELEMENTS: Element[] = DATA.split(/[|\n]/).map((entry, i) => {
  const [symbol, name, mass, en, radius] = entry.split(' ') as [string, string, string, string, string];
  const { period, group } = place(i + 1);
  return { z: i + 1, symbol, name, mass: Number(mass), en: en === '-' ? null : Number(en), radius: radius === '-' ? null : Number(radius), group, period, kind: kindOf(symbol, i + 1, group) };
});

const BY_SYMBOL = new Map(ELEMENTS.map((e) => [e.symbol, e]));
export const element = (symbol: string): Element | undefined => BY_SYMBOL.get(symbol);

/** "Na", "sodium", "11": the element meant, if any. */
export function findElement(text: string): Element | undefined {
  const t = text.trim();
  return BY_SYMBOL.get(t) ?? ELEMENTS.find((e) => e.name.toLowerCase() === t.toLowerCase() || String(e.z) === t) ?? (/^alumin?um$/i.test(t) ? BY_SYMBOL.get('Al') : /^cesium$/i.test(t) ? BY_SYMBOL.get('Cs') : /^sulphur$/i.test(t) ? BY_SYMBOL.get('S') : undefined);
}

const ORDER = ['1s', '2s', '2p', '3s', '3p', '4s', '3d', '4p', '5s', '4d', '5p', '6s', '4f', '5d', '6p', '7s', '5f', '6d', '7p'];
const ROOM: Record<string, number> = { s: 2, p: 6, d: 10, f: 14 };
/** Where the real arrangement differs from the filling order. */
const EXCEPTIONS: Record<string, string> = {
  Cr: '3d5 4s1', Cu: '3d10 4s1', Nb: '4d4 5s1', Mo: '4d5 5s1', Ru: '4d7 5s1', Rh: '4d8 5s1', Pd: '4d10', Ag: '4d10 5s1',
  La: '5d1 6s2', Ce: '4f1 5d1 6s2', Gd: '4f7 5d1 6s2', Pt: '4f14 5d9 6s1', Au: '4f14 5d10 6s1', Ac: '6d1 7s2', Th: '6d2 7s2', Pa: '5f2 6d1 7s2', U: '5f3 6d1 7s2', Np: '5f4 6d1 7s2', Cm: '5f7 6d1 7s2', Lr: '5f14 7s2 7p1'
};

export type Subshell = { name: string; count: number };
/** The electrons beyond the last noble gas, and how many each shell holds. */
export function electrons(e: Element): { core: string; outer: Subshell[]; shells: number[] } {
  const core = e.period > 1 ? (ELEMENTS[(NOBLE[e.period - 1] as number) - 1] as Element) : null;
  const fill = (z: number): Subshell[] => {
    const out: Subshell[] = [];
    let left = z;
    for (const name of ORDER) {
      if (left <= 0) break;
      const count = Math.min(left, ROOM[name[1] as string] as number);
      out.push({ name, count });
      left -= count;
    }
    return out;
  };
  const given = EXCEPTIONS[e.symbol];
  const inner = core ? fill(core.z) : [];
  const outer = given
    ? given.split(' ').map((s) => ({ name: s.slice(0, 2), count: Number(s.slice(2)) }))
    : fill(e.z).slice(inner.length).sort((a, b) => Number(a.name[0]) - Number(b.name[0]) || ORDER.indexOf(a.name) - ORDER.indexOf(b.name));
  const shells: number[] = [];
  for (const s of [...inner, ...outer]) shells[Number(s.name[0]) - 1] = (shells[Number(s.name[0]) - 1] ?? 0) + s.count;
  return { core: core?.symbol ?? '', outer, shells };
}

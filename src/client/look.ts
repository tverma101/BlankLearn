/**
 * The learner's own look (Settings → Appearance): any hue for the pages in
 * both themes, with or without the picture behind them, plus a font and a size
 * for notes. A choice only turns the hue of the app's own colours and makes
 * them stronger or weaker. How bright each one is never changes, so text stays
 * as readable as in the look the app comes with.
 */

import type { Look, LookColour } from './settings';
import type { WornLook } from './appShared';
import skyPng from './scenes/page-sky.png?inline';
import hillsPng from './scenes/page-hills.png?inline';
import nightSkyPng from './scenes/night-page-sky.png?inline';
import nightHillsPng from './scenes/night-page-hills.png?inline';

/** The light theme's own colours (evening.css) and the dark theme's (styles.css). A test keeps them the same as there. */
export const LIGHT = {
  '--sheet': '#f3f4ef', '--sky-low': '#a3cbb5', '--ground': '#184638', '--inset': '#fafbf7', '--card': '#e9ece5', '--card-strong': '#dee3da',
  '--line': '#d2d9d0', '--line-strong': '#aab6ac', '--dot': '#c3ccc3', '--fg-2': '#323d38', '--fg-3': '#333e39'
};
export const DARK = {
  '--frame': '#0e0e0e', '--stage': '#161616', '--card': '#1e1e1e', '--card-strong': '#272727', '--ink-bar': '#272727',
  '--line': '#313131', '--line-strong': '#474747', '--dot': '#3a3a3a'
};
type Tokens = Record<string, string>;
type Tint = { hue: number; strength: number };

export const COLOURS: ReadonlyArray<{ id: LookColour | 'evening'; label: string; /** In the dark theme, where a weak pink would be brown. */ night?: Tint } & Partial<Tint>> = [
  { id: 'evening', label: 'Evening' },
  { id: 'ocean', label: 'Ocean', hue: 238, strength: 1.25 },
  { id: 'lavender', label: 'Lavender', hue: 298, strength: 1.15 },
  { id: 'blossom', label: 'Blossom', hue: 5, strength: 1.05, night: { hue: 330, strength: 1.8 } },
  { id: 'stone', label: 'Stone', hue: 250, strength: 0.12 },
  { id: 'own', label: 'Your own' }
];
export const OWN_START: Tint = { hue: 200, strength: 1.2 };
export const MAX_STRENGTH = 1.8;

/** The app's own greens sit around this hue, and the night's blues around the other. */
const HOME_HUE = 165;
const NIGHT_HUE = 230;
/** The lowest band of the night sky (evening.css). */
export const NIGHT_SKY = '#1a2930';

/* ── Colour: hex ⇄ OKLCH (Björn Ottosson's matrices) ── */

const toLinear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const toGamma = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

function oklch(hex: string): { c: number; h: number } {
  const [r, g, b] = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
  const long = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const mid = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const short = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const x = 1.9779984951 * long - 2.428592205 * mid + 0.4505937099 * short;
  const y = 0.0259040371 * long + 0.7827717662 * mid - 0.808675766 * short;
  return { c: Math.hypot(x, y), h: ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360 };
}

function hexOf(l: number, c: number, h: number): string {
  const x = c * Math.cos((h * Math.PI) / 180);
  const y = c * Math.sin((h * Math.PI) / 180);
  const long = (l + 0.3963377774 * x + 0.2158037573 * y) ** 3;
  const mid = (l - 0.1055613458 * x - 0.0638541728 * y) ** 3;
  const short = (l - 0.0894841775 * x - 1.291485548 * y) ** 3;
  const rgb = [
    4.0767416621 * long - 3.3077115913 * mid + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * mid - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * mid + 1.707614701 * short
  ];
  // A screen can't show every strength at every lightness: weaken until it can.
  if (c > 0.001 && rgb.some((v) => v < -0.0005 || v > 1.0005)) return hexOf(l, c * 0.95, h);
  return `#${rgb.map((v) => Math.round(toGamma(Math.min(1, Math.max(0, v))) * 255).toString(16).padStart(2, '0')).join('')}`;
}

/** How bright a colour is on the screen, the way contrast is measured (WCAG). */
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => toLinear(parseInt(hex.slice(i, i + 2), 16) / 255)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** A hue and strength exactly as bright as `hex`. OKLCH's own lightness is not enough: at the same one, gray is darker than green. */
function asBrightAs(hex: string, c: number, h: number): string {
  const wanted = luminance(hex);
  let [low, high] = [0, 1];
  for (let i = 0; i < 16; i++) {
    const l = (low + high) / 2;
    if (luminance(hexOf(l, c, h)) < wanted) low = l;
    else high = l;
  }
  return hexOf(high, c, h);
}

const tint = (hex: string, { hue, strength }: Tint) => asBrightAs(hex, oklch(hex).c * strength, hue);

/** One of the picture's colours. Its small differences in hue are kept, but turned round, so the top of a pink sky goes to violet and not to brown; the sun and the moon stay yellow. */
function tintPicture(hex: string, { hue, strength }: Tint, home = HOME_HUE): string {
  const { c, h } = oklch(hex);
  return Math.abs(h - home) > 45 ? hex : asBrightAs(hex, c * strength, hue - (h - home) * 0.6);
}

/* ── The picture: a PNG with a list of colours, so only that list is rewritten ── */

const PALETTE_AT = 33; // After the 8-byte signature and the 25-byte header (scripts/scenes.mjs writes it first).

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function recolour(png: string, colour: (hex: string) => string): string {
  const [head, data] = png.split(',') as [string, string];
  const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  const start = PALETTE_AT + 8;
  const end = start + view.getUint32(PALETTE_AT);
  for (let i = start; i < end; i += 3) {
    const next = colour(`#${[0, 1, 2].map((k) => bytes[i + k]!.toString(16).padStart(2, '0')).join('')}`);
    for (let k = 0; k < 3; k++) bytes[i + k] = parseInt(next.slice(1 + k * 2, 3 + k * 2), 16);
  }
  view.setUint32(end, crc32(bytes.subarray(PALETTE_AT + 4, end)));
  return `${head},${btoa(String.fromCharCode(...bytes))}`;
}

/* ── A look, as the tokens it changes ── */

function tintOf(look: Look, night = false): Tint | null {
  if (look.colour === 'own') return { hue: look.hue ?? OWN_START.hue, strength: look.strength ?? OWN_START.strength };
  const { hue, strength, night: atNight } = COLOURS.find((c) => c.id === look.colour) ?? {};
  if (night && atNight) return atNight;
  return hue === undefined || strength === undefined ? null : { hue, strength };
}

const NO_PICTURE: Tokens = { '--page-sky': 'none', '--page-hills': 'none', '--foot': '48px' };

export function lightTokens(look: Look): Tokens {
  const by = tintOf(look);
  const tokens: Tokens = {};
  if (by) for (const [name, hex] of Object.entries(LIGHT)) tokens[name] = tint(hex, by);
  if (look.picture === false) Object.assign(tokens, NO_PICTURE);
  else if (by) {
    tokens['--page-sky'] = `url(${recolour(skyPng, (hex) => tintPicture(hex, by))})`;
    tokens['--page-hills'] = `url(${recolour(hillsPng, (hex) => tintPicture(hex, by))})`;
  }
  return tokens;
}

/** The dark theme's paper is a plain gray, which has no hue to turn: it takes a little of the chosen one. Without the picture the page is that gray too. */
export function darkTokens(look: Look): Tokens {
  const by = tintOf(look, true);
  const tokens: Tokens = {};
  if (by) for (const [name, hex] of Object.entries(DARK)) tokens[name] = asBrightAs(hex, 0.022 * by.strength, by.hue);
  if (look.picture === false) Object.assign(tokens, NO_PICTURE, { '--sky-low': 'var(--stage)' });
  else if (by) {
    const turn = (hex: string) => tintPicture(hex, by, NIGHT_HUE);
    tokens['--sky-low'] = turn(NIGHT_SKY);
    tokens['--page-sky'] = `url(${recolour(nightSkyPng, turn)})`;
    tokens['--page-hills'] = `url(${recolour(nightHillsPng, turn)})`;
  }
  return tokens;
}

const FONTS = {
  easy: "'Atkinson Hyperlegible Next Variable', var(--font-fallback)",
  serif: "ui-serif, 'New York', Georgia, 'Times New Roman', serif"
};
const NOTE_SIZE = { large: '1.2', larger: '1.45' };

const block = (selector: string, tokens: Tokens) => {
  const lines = Object.entries(tokens).map(([name, value]) => `${name}:${value}`);
  return lines.length ? `${selector}{${lines.join(';')}}` : '';
};

/** Everything a look changes, as one style sheet laid over the app's own. */
export function dress(look: Look): WornLook {
  const light = lightTokens(look);
  const dark = darkTokens(look);
  const both: Tokens = {};
  if (look.font) both['--font-sans'] = FONTS[look.font];
  if (look.noteText) both['--note-scale'] = NOTE_SIZE[look.noteText];
  return {
    css:
      block('html:root', both) +
      block("html:root[data-theme='light']", light) +
      block("html:root:not([data-theme='light'])", dark) +
      // The picture in a game goes too. Its bar and paper keep the game's colour.
      (look.picture === false ? 'html:root:root .play{background-image:none}' : ''),
    light: light['--ground'],
    dark: dark['--stage']
  };
}

/* ── Settings' pictures of a look ── */

/** A small page in a look, whatever look is on now. */
export function lookShot(look: Look, theme: 'light' | 'dark'): Tokens {
  if (theme === 'dark') {
    const own = { ...DARK, '--sky-low': NIGHT_SKY, '--page-sky': `url(${nightSkyPng})`, '--page-hills': `url(${nightHillsPng})`, ...darkTokens(look) };
    return { ...own, '--ground': own['--stage'], '--sheet': own['--stage'] };
  }
  return { ...LIGHT, '--page-sky': `url(${skyPng})`, '--page-hills': `url(${hillsPng})`, ...lightTokens(look) };
}

/** The hue and strength of a look, to start "Your own" from the one that is on. */
export const startOwn = (look: Look, theme: 'light' | 'dark'): Tint => (look.hue === undefined ? (tintOf(look, theme === 'dark') ?? OWN_START) : { hue: look.hue, strength: look.strength ?? OWN_START.strength });

const track = (stops: string[]) => `linear-gradient(to right, ${stops.join(', ')})`;
export const hueTrack = () => track(Array.from({ length: 13 }, (_, i) => hexOf(0.7, 0.11, i * 30)));
export const strengthTrack = (hue: number) => track([0, 0.5, 1].map((t) => hexOf(0.7, 0.13 * t, hue)));

const HUE_NAMES = ['Pink', 'Red', 'Orange', 'Yellow', 'Lime', 'Green', 'Teal', 'Cyan', 'Blue', 'Indigo', 'Violet', 'Magenta'];
/** What a screen reader says for a place on the colour slider. */
export const hueName = (hue: number) => HUE_NAMES[Math.round(hue / 30) % 12]!;

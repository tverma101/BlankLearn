// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { wearLook, WORN_LOOK_KEY } from '../../src/client/appShared';
import { DARK, darkTokens, dress, LIGHT, lightTokens, MAX_STRENGTH, NIGHT_SKY, recolour } from '../../src/client/look';
import { hasRoundCorners, parseLook, parseSettings, type Look } from '../../src/client/settings';

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

const png = (name: string) => `data:image/png;base64,${readFileSync(`src/client/scenes/${name}.png`).toString('base64')}`;
/** The colours a picture lists, and its pixels unpacked. */
const read = (uri: string) => {
  const bytes = Buffer.from(uri.split(',')[1]!, 'base64');
  const parts: Record<string, Buffer> = {};
  for (let at = 8; at < bytes.length; ) {
    const size = bytes.readUInt32BE(at);
    parts[bytes.toString('ascii', at + 4, at + 8)] = bytes.subarray(at + 8, at + 8 + size);
    at += size + 12;
  }
  const list = parts.PLTE!;
  return { colours: Array.from({ length: list.length / 3 }, (_, i) => `#${list.toString('hex', i * 3, i * 3 + 3)}`), pixels: inflateSync(parts.IDAT!) };
};

/** Every colour a learner can make, in steps. */
const LOOKS: Look[] = Array.from({ length: 24 }, (_, i) => i * 15).flatMap((hue) => [0, 0.6, 1.2, MAX_STRENGTH].map((strength) => ({ colour: 'own' as const, hue, strength })));

describe('a look of the learner’s own', () => {
  it('starts from the colours the style sheets have', () => {
    const evening = readFileSync('src/client/styles/evening.css', 'utf8');
    for (const [name, hex] of Object.entries(LIGHT)) expect(evening, name).toContain(`${name}: ${hex};`);
    const dark = readFileSync('src/client/styles.css', 'utf8').split(":root[data-theme='light']")[0]!;
    for (const [name, hex] of Object.entries(DARK)) expect(dark, name).toContain(`${name}: ${hex};`);
    expect(evening).toContain(`--sky-low: ${NIGHT_SKY};`);
  });

  it('keeps text readable in every colour and strength', () => {
    const darkest = read(png('page-sky')).colours[1]!;
    expect(darkest).toBe('#7fb0a8');
    for (const look of LOOKS) {
      const light = lightTokens(look) as typeof LIGHT & Record<string, string>;
      const said = JSON.stringify(look);
      const sky = read(light['--page-sky']!.slice(4, -1)).colours[1]!;
      for (const ink of [light['--fg-2'], light['--fg-3'], '#0a0e0c']) {
        for (const under of [sky, light['--sky-low'], light['--sheet'], light['--card'], light['--card-strong']]) expect(ratio(ink, under), `${said} ${ink} on ${under}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(ratio('#c8dad3', light['--ground']), `${said} bar`).toBeGreaterThanOrEqual(4.5);
      const dark = darkTokens(look) as typeof DARK & Record<string, string>;
      for (const under of [dark['--stage'], dark['--card'], dark['--card-strong']]) expect(ratio('#ababab', under), `${said} dark`).toBeGreaterThanOrEqual(4.5);
      // The three bands of the night sky, and the colour under them: small print stands on these.
      for (const under of [...read(dark['--page-sky']!.slice(4, -1)).colours.slice(1, 4), dark['--sky-low']!]) expect(ratio('#949494', under), `${said} on the night sky ${under}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('recolours the picture without touching its shapes, and leaves the sun yellow', () => {
    const before = read(png('page-sky'));
    const after = read((lightTokens({ colour: 'ocean' }) as Record<string, string>)['--page-sky']!.slice(4, -1));
    expect(after.pixels.equals(before.pixels)).toBe(true);
    expect(after.colours).toHaveLength(before.colours.length);
    expect(after.colours).not.toEqual(before.colours);
    expect(after.colours).toContain('#ffeaa8');
    // By night the sky turns too, and the moon stays as it is.
    const night = read(png('night-page-sky'));
    const turned = read((darkTokens({ colour: 'lavender' }) as Record<string, string>)['--page-sky']!.slice(4, -1));
    expect(turned.pixels.equals(night.pixels)).toBe(true);
    expect(turned.colours.slice(1, 4)).not.toEqual(night.colours.slice(1, 4));
    expect(turned.colours).toContain('#e9e4cc');
    // The colour list's checksum is written the way the picture's own was.
    expect(recolour(png('page-sky'), (hex) => hex)).toBe(png('page-sky'));
  });

  it('changes nothing when nothing is chosen, and only what is chosen', () => {
    expect(dress({}).css).toBe('');
    expect(dress({ noteText: 'large' }).css).toBe('html:root{--note-scale:1.2}');
    expect(lightTokens({ picture: false })).toEqual({ '--page-sky': 'none', '--page-hills': 'none', '--foot': '48px' });
    // In the dark theme the page is plain graphite again.
    expect(darkTokens({ picture: false })).toEqual({ '--page-sky': 'none', '--page-hills': 'none', '--foot': '48px', '--sky-low': 'var(--stage)' });
  });

  it('has square corners until round is chosen, and keeps the ones calm mode used to round', () => {
    const round = (settings: object) => hasRoundCorners(parseSettings(JSON.stringify(settings)));
    expect(round({})).toBe(false);
    expect(round({ look: { corners: 'round' } })).toBe(true);
    expect(round({ calm: true })).toBe(true);
    expect(round({ calm: true, look: { corners: 'square' } })).toBe(false);
    expect(round({ look: { corners: 'oval' } })).toBe(false);
  });

  it('drops anything unknown from saved settings', () => {
    expect(parseLook({ colour: 'evening', hue: 900, font: 'x', picture: true })).toBeUndefined();
    expect(parseLook({ colour: 'own', hue: 20, strength: '1;}body{', noteText: 'large' })).toEqual({ colour: 'own', hue: 20, noteText: 'large' });
    expect(parseSettings(null)).not.toHaveProperty('look');
    expect(parseSettings(JSON.stringify({ look: { colour: 'ocean', picture: false } })).look).toEqual({ colour: 'ocean', picture: false });
  });
});

describe('wearing a look', () => {
  afterEach(() => wearLook(null));

  it('is on the page and ready for the next visit’s first paint, until it is taken off', () => {
    document.head.innerHTML = '<meta name="theme-color" content="#184638">';
    document.documentElement.dataset.theme = 'light';
    const look = dress({ colour: 'blossom' });
    wearLook(look);
    expect(document.getElementById('look')?.textContent).toBe(look.css);
    expect(document.querySelector('meta')?.content).toBe(look.light);
    expect(JSON.parse(localStorage.getItem(WORN_LOOK_KEY)!)).toEqual(look);
    // index.html reads the same key and makes the same style element.
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain(`localStorage.getItem('${WORN_LOOK_KEY}')`);
    expect(html).toContain("sheet.id = 'look'");
    wearLook(null);
    expect(document.getElementById('look')).toBeNull();
    expect(document.querySelector('meta')?.content).toBe('#184638');
    expect(localStorage.getItem(WORN_LOOK_KEY)).toBeNull();
  });
});

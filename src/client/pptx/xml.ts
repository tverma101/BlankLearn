/** Small pieces every part of a PowerPoint file is written with. Pure. */

export const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
export const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
export const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export const NS_C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const NS_PKG = 'http://schemas.openxmlformats.org/package/2006';

/** EMU, the unit every position is written in. */
export const inches = (n: number): number => Math.round(n * 914_400);

/** `s` without the characters XML 1.0 can't hold (controls, non-characters, lone surrogates), and escaped. */
export function esc(s: string): string {
  let out = '';
  for (const ch of s.replace(/\r\n?/g, '\n')) {
    const cp = ch.codePointAt(0) ?? 0;
    const ok = cp === 9 || cp === 10 || (cp >= 0x20 && cp !== 0xfffe && cp !== 0xffff && !(cp >= 0xd800 && cp <= 0xdfff));
    out += ok ? ch : '�';
  }
  return out.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export type Rel = { id: string; type: string; target: string; external?: boolean };

/** Relationship types live under the document namespace, except core properties. */
const relType = (type: string) => (type === 'core-properties' ? `${NS_PKG}/relationships/metadata/core-properties` : `${NS_R}/${type}`);

export const relsXml = (rels: readonly Rel[]): string =>
  `${XML_HEAD}<Relationships xmlns="${NS_PKG}/relationships">${rels
    .map((r) => `<Relationship Id="${r.id}" Type="${relType(r.type)}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`)
    .join('')}</Relationships>`;

/** The file's list of what each part is: one entry per part, and a default per extension. */
export const contentTypesXml = (defaults: Readonly<Record<string, string>>, parts: ReadonlyArray<readonly [path: string, type: string]>): string =>
  `${XML_HEAD}<Types xmlns="${NS_PKG}/content-types">${Object.entries(defaults)
    .map(([ext, type]) => `<Default Extension="${ext}" ContentType="${type}"/>`)
    .join('')}${parts.map(([path, type]) => `<Override PartName="/${path}" ContentType="${type}"/>`).join('')}</Types>`;

export const RELS_TYPE = 'application/vnd.openxmlformats-package.relationships+xml';

/** Every file carries the same date, so the same deck gives the same bytes. */
export const ZIP_OPTIONS = { level: 6, mtime: new Date(1980, 0, 1) } as const;

/** How an item travels: gzipped text as base64 behind a "z", or as it is when that is no smaller (a picture is already packed). */
import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate';

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
export const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

export function pack(text: string, compress = true): string {
  if (!compress) return text;
  return `z${toBase64(gzipSync(strToU8(text)))}`;
}

/** Null when this version of the app can't read it. */
export function unpack(value: string): string | null {
  if (value.startsWith('{')) return value;
  if (!value.startsWith('z')) return null;
  try {
    return strFromU8(gunzipSync(fromBase64(value.slice(1))));
  } catch {
    return null;
  }
}

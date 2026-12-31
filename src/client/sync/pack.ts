/** How an item travels: gzipped text as base64 behind a "z", or as it is when that is no smaller (a picture is already packed). */
import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate';

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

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

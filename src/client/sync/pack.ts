/** How an item travels: gzipped text as base64 behind a "z", or as it is when that is no smaller (a picture is already packed). */
import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate';

export function pack(text: string, compress = true): string {
  if (!compress) return text;
  const bytes = gzipSync(strToU8(text));
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `z${btoa(binary)}`;
}

/** Null when this version of the app can't read it. */
export function unpack(value: string): string | null {
  if (value.startsWith('{')) return value;
  if (!value.startsWith('z')) return null;
  try {
    return strFromU8(gunzipSync(Uint8Array.from(atob(value.slice(1)), (char) => char.charCodeAt(0))));
  } catch {
    return null;
  }
}

/**
 * The lock on synced AI keys. A random code, made on the learner's first
 * device, encrypts them before they leave it. The account holds only what that
 * code locks, so whoever runs the site can't read the keys. The code reaches
 * another device by the learner's hand: scanned, typed, or opened by a passkey.
 */
import type { Passkey } from '../ai/keyVault';
import { fromBase64, toBase64 } from './pack';

/** No I, L, O or U, which are easily misread. 25 of them are 125 random bits: too many to guess. */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const LENGTH = 25;

export const newCode = (): string => Array.from(crypto.getRandomValues(new Uint8Array(LENGTH)), (byte) => LETTERS[byte % 32]).join('');
export const showCode = (code: string): string => code.match(/.{5}/g)!.join('-');
/** A code as someone typed it, or null when it can't be one. */
export function cleanCode(text: string): string | null {
  const code = text.toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return code.length === LENGTH && [...code].every((letter) => LETTERS.includes(letter)) ? code : null;
}

const utf8 = (text: string) => new Uint8Array(new TextEncoder().encode(text));

async function derive(from: Uint8Array<ArrayBuffer>, purpose: string): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey('raw', from, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: utf8(`blanklearn:${purpose}`) }, key, 256));
}
const keyFrom = async (from: Uint8Array<ArrayBuffer>, purpose: string) =>
  crypto.subtle.importKey('raw', await derive(from, purpose), 'AES-GCM', false, ['encrypt', 'decrypt']);

async function seal(key: CryptoKey, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, utf8(text)));
  const both = new Uint8Array(iv.length + data.length);
  both.set(iv);
  both.set(data, iv.length);
  return toBase64(both);
}
async function open(key: CryptoKey, sealed: string): Promise<string> {
  const bytes = fromBase64(sealed);
  return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12)));
}

export type Lock = { id: string; seal(text: string): Promise<string>; open(sealed: string): Promise<string> };
/** `id` tells which code locked something, and says nothing about the code. */
export async function lockFor(code: string): Promise<Lock> {
  const [id, key] = await Promise.all([derive(utf8(code), 'ai-keys:id'), keyFrom(utf8(code), 'ai-keys')]);
  return { id: toBase64(id), seal: (text) => seal(key, text), open: (sealed) => open(key, sealed) };
}

/** A passkey's own secret, which it gives out only to this site and after Face ID, a fingerprint or a PIN. */
const PRF = { prf: { eval: { first: utf8('blanklearn:ai-keys') } } };
const secretOf = (credential: Credential | null): Uint8Array<ArrayBuffer> | null => {
  const first = (credential as PublicKeyCredential | null)?.getClientExtensionResults().prf?.results?.first;
  return first ? new Uint8Array(first as ArrayBuffer) : null;
};
const challenge = () => crypto.getRandomValues(new Uint8Array(32));

const ask = (ids: string[]) => navigator.credentials.get({
  publicKey: {
    challenge: challenge(),
    allowCredentials: ids.map((id) => ({ type: 'public-key', id: fromBase64(id) })),
    userVerification: 'required',
    extensions: PRF
  }
}) as Promise<PublicKeyCredential | null>;

/** Make a passkey and lock the code with it. Rejects when they cancel, or it can't keep a secret. */
export async function addPasskey(code: string, account: string, name: string): Promise<Passkey> {
  const made = (await navigator.credentials.create({
    publicKey: {
      challenge: challenge(),
      rp: { name: 'BlankLearn' },
      // The same for one account, so adding it again replaces it instead of piling up.
      user: { id: utf8(account), name, displayName: name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      extensions: PRF
    }
  })) as PublicKeyCredential | null;
  if (!made) throw new Error('No passkey');
  const id = toBase64(new Uint8Array(made.rawId));
  // Some browsers only give the secret when the passkey is used.
  const secret = secretOf(made) ?? (made.getClientExtensionResults().prf?.enabled ? secretOf(await ask([id])) : null);
  if (!secret) throw new Error('This passkey keeps no secret');
  return { id, code: await seal(await keyFrom(secret, 'passkey'), code) };
}

/** The code, from whichever of these passkeys they use. */
export async function openPasskey(passkeys: readonly Passkey[]): Promise<string> {
  const used = await ask(passkeys.map((one) => one.id));
  const secret = secretOf(used);
  const mine = used && passkeys.find((one) => one.id === toBase64(new Uint8Array(used.rawId)));
  if (!secret || !mine) throw new Error('Not one of these passkeys');
  return open(await keyFrom(secret, 'passkey'), mine.code);
}

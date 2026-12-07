/**
 * Deterministic hashing utilities for the cloze engine.
 *
 * Everything here is synchronous, dependency-free, and environment
 * independent (Node and browsers): no `node:crypto`, no wall clock, no
 * randomness. Identical input always yields identical output, which is
 * what makes exercise IDs and candidate IDs stable across the generate
 * and grade replays.
 *
 * `stableHash` is a pure-TypeScript SHA-256 over the UTF-8 encoding of
 * the input string. `canonicalJson` renders JSON-like values with
 * recursively sorted object keys so that key order in a caller's object
 * literal never changes the resulting hash.
 */

/** Lowercase hex SHA-256 digest (64 chars) of the UTF-8 bytes of `input`. */
export function sha256Hex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  return sha256HexOfBytes(bytes);
}

/** Alias for {@link sha256Hex}: stable hash of a raw string. */
export function stableHash(input: string): string {
  return sha256Hex(input);
}

/** Alias for {@link sha256Hex}: stable hash of a raw string. */
export function hashString(input: string): string {
  return sha256Hex(input);
}

/**
 * Render a JSON-like value deterministically:
 * - object keys sorted recursively (code-unit order), at every depth;
 * - array order preserved (it is semantically significant);
 * - `undefined`/function/symbol values omitted from objects and rendered
 *   as `null` in arrays / at the top level, mirroring `JSON.stringify`;
 * - non-finite numbers rendered as `null`, bigints as their decimal digits;
 * - circular structures throw a `TypeError` instead of looping forever.
 *
 * Expects plain JSON-shaped data (plain objects/arrays/primitives). Class
 * instances are treated as their enumerable own properties.
 */
export function canonicalJson(value: unknown): string {
  return writeCanonical(value, new Set<object>());
}

/** Alias for {@link canonicalJson}. */
export function stableStringify(value: unknown): string {
  return canonicalJson(value);
}

/** SHA-256 hex digest of the canonical JSON rendering of `value`. */
export function hashCanonical(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

/**
 * Deterministic prefixed identifier for a payload:
 * `<prefix>_` followed by the first 20 hex chars (80 bits) of the canonical
 * hash. Canonical JSON makes object key order irrelevant; array order stays
 * significant because callers use arrays for ordered content.
 */
export function computePrefixedId(prefix: string, input: unknown): string {
  return `${prefix}_${hashCanonical(input).slice(0, 20)}`;
}

/**
 * Deterministic exercise identifier for a generation payload.
 * Callers should hash a payload that includes the algorithm version plus
 * every input field that can influence generation.
 */
export function computeExerciseId(input: unknown): string {
  return computePrefixedId('ex', input);
}

/** Alias for {@link computeExerciseId}. */
export function exerciseIdFor(input: unknown): string {
  return computeExerciseId(input);
}

/**
 * Deterministic candidate identifier for a descriptor object, e.g.
 * `{ surface, range, blockId, kind, occurrence }`:
 * `cand_` followed by the first 20 hex chars of the canonical hash.
 */
export function candidateIdFor(descriptor: unknown): string {
  return `cand_${fastHashHex(canonicalJson(descriptor), 20)}`;
}

/**
 * Deterministic 96-bit FNV/Murmur mix over UTF-16 code units, as hex.
 * Candidate ids are identifiers, not a security boundary; a dense 100 KiB
 * document can produce >100,000 candidates, where pure-TS SHA-256 dominated
 * generation time. Exercise ids stay on SHA-256.
 */
export function fastHashHex(input: string, hexChars = 20): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ (code + i), 0x85ebca6b);
    h3 ^= code;
    h3 = Math.imul((h3 << 13) | (h3 >>> 19), 0x9e3779b1);
  }
  h1 ^= input.length;
  h1 = Math.imul(h1 ^ (h1 >>> 16), 0x85ebca6b);
  h1 ^= h1 >>> 13;
  h2 ^= input.length;
  h2 = Math.imul(h2 ^ (h2 >>> 15), 0xc2b2ae35);
  h2 ^= h2 >>> 16;
  h3 ^= input.length;
  h3 = Math.imul(h3 ^ (h3 >>> 16), 0x27d4eb2f);
  h3 ^= h3 >>> 15;
  const hex =
    (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0') +
    (h3 >>> 0).toString(16).padStart(8, '0');
  return hex.slice(0, Math.max(1, Math.min(24, hexChars)));
}

function writeCanonical(value: unknown, seen: Set<object>): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'undefined':
    case 'function':
    case 'symbol':
      return 'null';
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      return Number.isFinite(value) ? JSON.stringify(value) : 'null';
    case 'bigint':
      return value.toString();
    case 'string':
      return JSON.stringify(value);
    case 'object': {
      if (seen.has(value)) {
        throw new TypeError('canonicalJson: circular structure cannot be hashed deterministically');
      }
      seen.add(value);
      try {
        if (Array.isArray(value)) {
          return `[${value.map((entry) => writeCanonical(entry, seen)).join(',')}]`;
        }
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record)
          .filter((key) => {
            const entry = record[key];
            return entry !== undefined && typeof entry !== 'function' && typeof entry !== 'symbol';
          })
          .sort(compareStrings);
        const parts = keys.map(
          (key) => `${JSON.stringify(key)}:${writeCanonical(record[key], seen)}`
        );
        return `{${parts.join(',')}}`;
      } finally {
        seen.delete(value);
      }
    }
    default:
      return 'null';
  }
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/* ------------------------------------------------------------------ */
/* SHA-256 (FIPS 180-4), pure TypeScript over encoded bytes.           */
/* ------------------------------------------------------------------ */

const SHA256_K: readonly number[] = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function sha256HexOfBytes(message: Uint8Array): string {
  const bitLengthHi = Math.floor(message.length / 0x20000000);
  const bitLengthLo = (message.length << 3) >>> 0;
  // Padding: 0x80, zeros until length ≡ 56 (mod 64), then 64-bit BE bit length.
  const paddedLength = (((message.length + 8) >> 6) + 1) << 6;
  const padded = new Uint8Array(paddedLength);
  padded.set(message);
  padded[message.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLength - 8, bitLengthHi, false);
  view.setUint32(paddedLength - 4, bitLengthLo, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;

  const w = new Array<number>(64);
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => (word >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

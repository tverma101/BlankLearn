import { describe, expect, it } from 'vitest';
import {
  candidateIdFor,
  canonicalJson,
  computeExerciseId,
  computePrefixedId,
  hashCanonical,
  sha256Hex,
  stableHash,
  stableStringify,
} from '../../src/core/hash.js';

describe('sha256Hex / stableHash', () => {
  it('matches published SHA-256 test vectors', () => {
    expect(sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
    // 56-byte FIPS vector: exercises the padding boundary.
    expect(
      sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq')
    ).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });

  it('is deterministic and produces 64 lowercase hex chars', () => {
    const first = stableHash('blanklearn');
    expect(first).toBe(stableHash('blanklearn'));
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toBe(stableHash('blanklearn '));
  });

  it('hashes unicode input over UTF-8 deterministically', () => {
    const unicode = stableHash('café ⟦BL000001⟧ 😀');
    expect(unicode).toBe(stableHash('café ⟦BL000001⟧ 😀'));
    expect(unicode).toMatch(/^[0-9a-f]{64}$/);
    expect(unicode).not.toBe(stableHash('cafe [BL000001]'));
  });
});

describe('canonicalJson', () => {
  it('sorts object keys recursively regardless of insertion order', () => {
    expect(canonicalJson({ b: 1, a: { d: 4, c: 3 } })).toBe('{"a":{"c":3,"d":4},"b":1}');
    expect(canonicalJson({ a: { c: 3, d: 4 }, b: 1 })).toBe('{"a":{"c":3,"d":4},"b":1}');
    expect(canonicalJson([{ y: 2, x: 1 }])).toBe('[{"x":1,"y":2}]');
  });

  it('preserves array order and primitive rendering', () => {
    expect(canonicalJson([3, 1, 2])).toBe('[3,1,2]');
    expect(canonicalJson('a"b\n')).toBe(JSON.stringify('a"b\n'));
    expect(canonicalJson(true)).toBe('true');
    expect(canonicalJson(null)).toBe('null');
    expect(canonicalJson(1.5)).toBe('1.5');
  });

  it('omits undefined object values and renders top-level undefined as null', () => {
    expect(canonicalJson({ a: undefined, b: 2 })).toBe('{"b":2}');
    expect(canonicalJson(undefined)).toBe('null');
    expect(canonicalJson([undefined, null])).toBe('[null,null]');
  });

  it('renders non-finite numbers as null like JSON.stringify', () => {
    expect(canonicalJson({ x: Number.NaN, y: Number.POSITIVE_INFINITY })).toBe(
      '{"x":null,"y":null}'
    );
  });

  it('throws on circular structures instead of looping', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    expect(() => canonicalJson(circular)).toThrow(TypeError);
  });

  it('stableStringify is an alias and hashCanonical is order-insensitive', () => {
    expect(stableStringify({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
    expect(hashCanonical({ b: 1, a: 2 })).toBe(hashCanonical({ a: 2, b: 1 }));
    expect(hashCanonical({ a: [1, 2] })).not.toBe(hashCanonical({ a: [2, 1] }));
  });
});

describe('computeExerciseId / candidateIdFor', () => {
  it('is stable for equal payloads regardless of key order', () => {
    const first = computeExerciseId({ sourceMarkdown: 'abc', difficulty: 50 });
    const second = computeExerciseId({ difficulty: 50, sourceMarkdown: 'abc' });
    expect(first).toBe(second);
    expect(first).toMatch(/^ex_[0-9a-f]{20}$/);
  });

  it('changes when any payload field changes', () => {
    const base = computeExerciseId({ sourceMarkdown: 'abc', difficulty: 50 });
    expect(computeExerciseId({ sourceMarkdown: 'abd', difficulty: 50 })).not.toBe(base);
    expect(computeExerciseId({ sourceMarkdown: 'abc', difficulty: 51 })).not.toBe(base);
    expect(
      computeExerciseId({ sourceMarkdown: 'abc', difficulty: 50, seed: 'x' })
    ).not.toBe(base);
  });

  it('uses one canonical prefixed-id rule for object order and array order', () => {
    expect(computePrefixedId('test', { b: 1, a: [1, 2] })).toBe(
      computePrefixedId('test', { a: [1, 2], b: 1 }),
    );
    expect(computePrefixedId('test', { a: [1, 2] })).not.toBe(
      computePrefixedId('test', { a: [2, 1] }),
    );
    expect(computePrefixedId('test', { a: 1 })).toMatch(/^test_[0-9a-f]{20}$/);
  });

  it('produces stable, distinct candidate ids', () => {
    const descriptor = { surface: 'glucose', range: { start: 4, end: 11 }, blockId: 'b1' };
    const id = candidateIdFor(descriptor);
    expect(id).toBe(
      candidateIdFor({ blockId: 'b1', range: { end: 11, start: 4 }, surface: 'glucose' })
    );
    expect(id).toMatch(/^cand_[0-9a-f]{20}$/);
    expect(candidateIdFor({ ...descriptor, surface: 'galactose' })).not.toBe(id);
  });
});

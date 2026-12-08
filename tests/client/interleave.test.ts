import { describe, expect, it } from 'vitest';
import { interleave } from '../../src/client/components/Review';

const item = (setId: string, n: number, due = 10, box: 1 | 2 | 3 | 4 | 5 = 1) => ({ setId, id: `${setId}${n}`, review: { due, box } });

describe('review order', () => {
  it('lets sets take turns among cards due alike', () => {
    const items = [item('a', 1), item('a', 2), item('a', 3), item('b', 1), item('b', 2), item('c', 1)];
    expect(interleave(items).map((i) => i.id)).toEqual(['a1', 'b1', 'c1', 'a2', 'b2', 'a3']);
  });

  it('still puts the oldest due and the lowest box first', () => {
    const items = [item('a', 1, 12), item('a', 2, 10, 2), item('b', 1, 10, 1), item('b', 2, 11)];
    expect(interleave(items).map((i) => i.id)).toEqual(['b1', 'a2', 'b2', 'a1']);
  });

  it('is deterministic and keeps every card', () => {
    const items = [item('b', 1), item('a', 1), item('b', 2), item('a', 2)];
    expect(interleave(items)).toEqual(interleave(items));
    expect(interleave(items).map((i) => i.id)).toEqual(['b1', 'a1', 'b2', 'a2']);
  });
});

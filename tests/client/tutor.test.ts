import { describe, expect, it } from 'vitest';
import { TUTOR_PROMPT, missedCardsContext, tutorStarter } from '../../src/client/ai/tutor';

describe('tutor mode prompt', () => {
  it('asks instead of telling, one question at a time', () => {
    expect(TUTOR_PROMPT).toContain('one focused question at a time');
    expect(TUTOR_PROMPT).toContain('do not answer your own question');
    expect(TUTOR_PROMPT).toContain('get_weak_spots');
    expect(tutorStarter(true)).toContain('one question at a time');
    expect(tutorStarter(false)).toContain('what I keep getting wrong');
  });
});

describe('missed cards context', () => {
  it('is null with nothing missed, so no empty chip is sent', () => {
    expect(missedCardsContext([])).toBeNull();
  });

  it('lists the missed cards with their miss counts, capped', () => {
    const ctx = missedCardsContext([
      { term: 'Mitochondria', definition: 'makes ATP', misses: 4 },
      { term: 'Ribosome', definition: 'makes proteins', misses: 1 }
    ]);
    expect(ctx?.label).toContain('2 missed cards');
    expect(ctx?.text).toContain('- Mitochondria (4 misses): makes ATP');
    expect(ctx?.text).toContain('- Ribosome (1 miss): makes proteins');
    expect(ctx?.text).toContain('do not read them back');

    const many = missedCardsContext(
      Array.from({ length: 20 }, (_, i) => ({ term: `T${i}`, definition: 'd', misses: 2 }))
    );
    expect(many?.text.split('\n')).toHaveLength(9); // heading + capped 8
  });
});

import { describe, expect, it } from 'vitest';
import { CLOZE_GAP } from '../../src/core/facts';
import { saysMore } from '../../src/client/saysMore';

describe('saysMore', () => {
  it('hides a sentence that only repeats the card', () => {
    expect(saysMore('**Glucose**: stores energy', 'stores energy', 'Glucose')).toBe(false);
    expect(saysMore('Plants use **chlorophyll** daily.', `Plants use ${CLOZE_GAP} daily.`, 'chlorophyll')).toBe(false);
  });

  it('keeps a sentence that adds something', () => {
    expect(saysMore('**Glucose** stores energy made in the chloroplast.', 'stores energy', 'Glucose')).toBe(true);
    expect(saysMore('Water costs $5 and tea $1.', `Water costs ${CLOZE_GAP}.`, '$5')).toBe(true);
  });
});

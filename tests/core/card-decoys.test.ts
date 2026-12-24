import { describe, expect, it } from 'vitest';
import { cleanDecoys, decoysOf, MAX_DECOY_CARDS, MAX_DECOYS, mergeDecoys } from '../../src/core/card-decoys';
import { applyCardEdits, extractCards } from '../../src/core/facts';
import { buildTest, checkLearnAnswer, distractorsFor, gradeTest, learnRound, seededRng } from '../../src/core/study';

const NOTES = [
  '# Metabolism',
  '',
  '- **Catabolism**: the breaking of large molecules into smaller ones, releasing energy',
  '- **Glycolysis**: splits glucose into two pyruvate molecules in the cytosol',
  '- **Fermentation**: regenerates NAD+ when no oxygen is present',
  '- **Krebs cycle**: oxidises acetyl groups inside the mitochondrial matrix',
  '- **Constructor**: a method that sets up a new object',
  ''
].join('\n');
const WRONG = ['Anabolism', 'Metabolism', 'Catalysis'];
const extracted = extractCards(NOTES);
const cards = applyCardEdits(extracted, { decoys: [{ term: 'catabolism', wrong: WRONG }] });
const catabolism = cards.find((card) => card.term === 'Catabolism')!;

describe('decoys on cards', () => {
  it('follow the term, and leave every other card exactly as it was', () => {
    expect(catabolism.decoys).toEqual(WRONG);
    expect(cards.filter((card) => card !== catabolism)).toEqual(extracted.filter((card) => card.id !== catabolism.id));
    expect(applyCardEdits(extracted, {})).toEqual(extracted);
  });

  it('stop applying when the learner changes what the term is', () => {
    const edited = applyCardEdits(extracted, {
      decoys: [{ term: 'Catabolism', wrong: WRONG }],
      changed: { [catabolism.id]: { term: 'Anabolism', definition: 'the building of large molecules from smaller ones' } }
    });
    expect(edited.find((card) => card.term === 'Anabolism')?.decoys).toBeUndefined();
  });

  it('drop anything that is not a usable wrong answer', () => {
    expect(cleanDecoys(['  Ana\nbolism ', 'anabolism', '', 7, null, 'CATABOLISM.', 'x'.repeat(201)], ['Catabolism'])).toEqual(['Ana bolism', 'anabolism']);
    expect(cleanDecoys(Array.from({ length: 20 }, (_, i) => `Wrong ${i}`))).toHaveLength(MAX_DECOYS);
    expect(cleanDecoys('Anabolism')).toEqual([]);
    expect(decoysOf([null, 'x', { term: ' ', wrong: WRONG }, { term: 'ATP' }, { term: 'ATP', wrong: ['atp'] }, { term: 'ATP', wrong: ['ADP'] }])).toEqual([{ term: 'ATP', wrong: ['ADP'] }]);
    expect(decoysOf(Array.from({ length: 500 }, (_, i) => ({ term: `Term ${i}`, wrong: ['Wrong'] })))).toHaveLength(MAX_DECOY_CARDS);
  });

  it('merge by term, keeping the ones already there first', () => {
    expect(mergeDecoys([{ term: 'Catabolism', wrong: ['Anabolism'] }], [{ term: '**catabolism**', wrong: ['Catalysis', 'Anabolism'] }, { term: 'ATP', wrong: ['ADP'] }])).toEqual([
      { term: 'Catabolism', wrong: ['Anabolism', 'Catalysis'] },
      { term: 'ATP', wrong: ['ADP'] }
    ]);
  });
});

describe('decoys in Learn and tests', () => {
  it('are the wrong choices for their card, topped up from the other cards', () => {
    expect([...distractorsFor(catabolism, 'term', cards, seededRng('a'))].sort()).toEqual([...WRONG].sort());
    const one = distractorsFor({ ...catabolism, decoys: ['Anabolism'] }, 'term', cards, seededRng('a'));
    expect(one[0]).toBe('Anabolism');
    expect(one).toHaveLength(3);
    // They name terms, so they never stand in for a definition.
    for (const text of distractorsFor(catabolism, 'definition', cards, seededRng('a'))) expect(WRONG).not.toContain(text);
  });

  it('never offer another name of the right answer as a wrong one', () => {
    const atp = { ...catabolism, term: 'ATP or adenosine triphosphate', definition: 'the energy currency of the cell', decoys: ['Adenosine triphosphate', 'ADP'] };
    const wrong = distractorsFor(atp, 'term', cards, seededRng('a'));
    expect(wrong).toContain('ADP');
    expect(wrong).not.toContain('Adenosine triphosphate');
  });

  it('answer a question card, whose definition is what is asked for', () => {
    const question = { ...catabolism, term: 'Where does glycolysis happen?', definition: 'the cytosol', decoys: ['the nucleus', 'the matrix', 'the ribosome'] };
    expect([...distractorsFor(question, 'definition', cards, seededRng('a'))].sort()).toEqual(['the matrix', 'the nucleus', 'the ribosome']);
  });

  it('are asked and graded in a Learn round and a practice test', () => {
    const asked = learnRound(cards, { mastery: {} }, 'seed').questions.find((q) => q.cardId === catabolism.id);
    if (asked?.type !== 'choice') throw new Error('no choice question for the card');
    expect([...asked.options].sort()).toEqual([...WRONG, 'Catabolism'].sort());
    expect(checkLearnAnswer(cards, { mastery: {} }, catabolism.id, 'choice', 'Anabolism')?.correct).toBe(false);
    expect(checkLearnAnswer(cards, { mastery: {} }, catabolism.id, 'choice', 'Catabolism')?.correct).toBe(true);

    const config = { count: 5, types: ['choice' as const], answerWith: 'term' as const };
    const paper = buildTest(cards, config, 'seed');
    const question = paper.questions.find((q) => q.type === 'choice' && q.prompt === catabolism.definition);
    if (question?.type !== 'choice') throw new Error('no choice question for the card');
    expect([...question.options].sort()).toEqual([...WRONG, 'Catabolism'].sort());
    const grade = (pick: string) => gradeTest(cards, config, 'seed', { [question.id]: question.options.indexOf(pick) }).results.find((r) => r.id === question.id)?.correct;
    expect(grade('Catabolism')).toBe(true);
    expect(grade('Metabolism')).toBe(false);
    // A paper with other choices is another paper.
    expect(buildTest(extracted, config, 'seed').testId).not.toBe(paper.testId);
  });
});

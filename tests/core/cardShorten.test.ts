import { describe, expect, it } from 'vitest';
import { shortenGluedCards } from '../../src/core/card-shorten';
import { applyCardEdits, extractCards, withFullText, type CardEdits } from '../../src/core/facts';
import { buildTest, gradeTest, type TestConfig } from '../../src/core/study';

const NOTES = 'Osmosis is the movement of water. 2 ATP molecules are used in the process.';
const FULL = 'the movement of water. 2 ATP molecules are used in the process';
const shown = (notes: string, edits?: CardEdits) => shortenGluedCards(applyCardEdits(extractCards(notes), edits), edits);

describe('shortenGluedCards', () => {
  it('leaves out a glued sentence that starts with a number, and keeps the card', () => {
    const [card] = extractCards(NOTES);
    expect(card?.definition).toBe(FULL);
    const [short] = shown(NOTES);
    expect(short).toEqual({ ...card, definition: 'the movement of water', context: 'Osmosis is the movement of water.', fullDefinition: FULL });
    expect(withFullText(short!).definition).toBe(FULL);
    expect(shown('GDP is the value of goods made in a country. 1929 was the start of the Great Depression.')[0]?.definition).toBe('the value of goods made in a country');
  });

  it('never cuts where a sentence may not end', () => {
    for (const notes of [
      'Homeostasis is the steady state of a body at approx. 37 degrees that cells can keep.',
      'Fever is a body state above normal temp. 37 degrees is normal for adults.',
      'The love chapter is the theme of 1 Cor. 13 in the Bible.',
      'Hastings is a battle won by William on Oct. 14 and was fought in 1066.',
      'Moonlight Sonata is a piano work known as Op. 27 and was written by Beethoven.',
      'Symphony No. 9 is the last symphony Beethoven completed.',
      'Osmosis is the movement of **water. 2 ATP molecules are** used here.',
      'Osmosis is the movement of water (it is passive. 2 steps are needed) across a membrane.',
      'Osmosis is described as "movement of water. 2 steps are needed" by Smith.',
      'The classic is the book "Who Moved My Cheese?" (1998) by Spencer Johnson.',
      'Osmosis is the movement of water. 2 steps across a membrane.',
      'Natural selection is a process based on four facts: 1. organisms vary. 2. traits are inherited. 3. the fittest survive.',
      "Newton's laws are 1. objects stay in motion. 2. force is mass times acceleration. 3. every action has a reaction.",
      'Photosynthesis is a process with two stages. 1. light reactions are in the thylakoid. 2. dark reactions are in the stroma.',
      'Water is a molecule made of three atoms. 2 atoms are hydrogen and the other is oxygen.',
      "Newton's third law is as follows. 2 bodies will exert equal and opposite forces on each other.",
      'The Bill of Rights is the name for these. 10 amendments were added in 1791.',
      'The speed of light is a constant. 299,792,458 metres per second is its value.',
      'A dozen is a group of small items. 12 are in it.',
      'Tritium is an isotope of hydrogen. 2 neutrons are in the nucleus.',
      'A quartet is a group of musicians. 4 players are usual.',
      'The foot is the imperial unit of length. 12 inches are equal to one.',
      'The octet rule is the rule for outer shells. 8 electrons are needed.',
      'Paracetamol is a painkiller given by mouth. 4 g is the maximum daily dose.',
      'The voting age is the same in every state. 18 is the minimum.',
      'A triangle is a type of polygon. 3 sides are joined at three corners.',
      'The Black Death was the plague in which an estim. 25 million people were killed.',
      'The Sermon is the speech for which matthew. 5 is known today.',
      '**Marketing mix**: 1. _Product_ 2. _Price_ 3. _Place_',
      '**Meiosis**: cell division producing four cells. 2 divisions are needed for it.',
      '- **Cell**: the basic unit of life; it divides. 2 types are known today.',
    ]) {
      expect(shown(notes), notes).toEqual(extractCards(notes));
    }
  });

  it('never repeats another card, one the learner wrote included, or changes their words', () => {
    const added = { added: [{ term: 'Water flow', definition: 'The movement of water' }] };
    expect(shown(NOTES, added)).toEqual(applyCardEdits(extractCards(NOTES), added));
    const [card] = extractCards(NOTES);
    const changed = { changed: { [card!.id]: { term: 'Osmotic flow', definition: FULL } } };
    expect(shown(NOTES, changed)[0]).toMatchObject({ id: card!.id, term: 'Osmotic flow', definition: FULL });
    const twins = `${NOTES}\n\nDiffusion is the movement of water. 3 kinds are known.`;
    expect(shown(twins)).toEqual(extractCards(twins));
    for (const meiosis of ['a cell nucleus. 4 different cells are made.', 'a cell nucleus. It makes gametes.', 'the cell nucleus. 4 different cells are made.', 'cell nuclei. 4 different cells are made.']) {
      const pair = `Mitosis is the division of a cell nucleus. 2 identical cells are made.\n\nMeiosis is the division of ${meiosis}`;
      expect(shown(pair), meiosis).toEqual(extractCards(pair));
    }
    expect(shown(`${NOTES}\n\nGlycolysis is the splitting of glucose.`)[0]?.definition).toBe('the movement of water');
  });

  it('accepts both the shown and the whole definition when it is typed', () => {
    const cards = shown(NOTES);
    const config: TestConfig = { count: 1, types: ['written'], answerWith: 'definition' };
    const question = buildTest(cards, config, 'whole').questions[0]!;
    const correct = (answer: string) => gradeTest(cards, config, 'whole', { [question.id]: answer }).correct;
    expect([correct('the movement of water'), correct(FULL), correct('the splitting of glucose')]).toEqual([1, 1, 0]);
  });

  it('still rejects the whole definition of another card', () => {
    const notes =
      'The Fourth Amendment is the protection from unreasonable searches. 1791 was the year of ratification.\n\n' +
      'The Fifth Amendment is the protection from self-incrimination. 1791 was the year of ratification.';
    const cards = shown(notes);
    expect(cards[0]?.definition).toBe('the protection from unreasonable searches');
    const config: TestConfig = { count: 2, types: ['written'], answerWith: 'definition' };
    const paper = buildTest(cards, config, 'amendments');
    const fifth = paper.questions.find((q) => q.type === 'written' && q.prompt === cards[1]?.term);
    expect(fifth).toBeDefined();
    expect(gradeTest(cards, config, 'amendments', { [fifth!.id]: withFullText(cards[0]!).definition }).correct).toBe(0);
  });
});

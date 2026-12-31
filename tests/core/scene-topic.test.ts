import { describe, expect, it } from 'vitest';
import { sceneTopicOf } from '../../src/core/scene-topic';

describe('sceneTopicOf', () => {
  it.each([
    ['Volcanoes', ['What is melted rock underground?', 'Magma', 'Where do most volcanoes form?'], 'geography'],
    ['Botany quiz', ['Which gas do plants release?', 'What powers photosynthesis?'], 'biology'],
    ['Acids and bases', ['Which ion do acids give?', 'What turns blue litmus red?'], 'chemistry'],
    ['Solar system', ['Which planet has the widest rings?', 'What keeps planets in orbit?'], 'space'],
    ['Ancient Greece', ['Where was the Parthenon built?', 'Athens', 'Sparta'], 'history'],
    ['Solid shapes', ['How many faces has a cube?', 'How many faces has an icosahedron?', 'How many corners has a triangle?'], 'maths'],
    ['Macbeth', ['Which metaphor describes sleep?', 'Who is the narrator?'], 'books'],
    ['How computers work', ['What does the CPU do?', 'What forgets when power is off?', 'RAM'], 'computing']
  ] as const)('%s', (title, texts, topic) => {
    expect(sceneTopicOf(title, texts)).toBe(topic);
  });

  it('says nothing when the words are few, or point to two subjects', () => {
    expect(sceneTopicOf('Chapter 4', ['What did we do on Tuesday?'])).toBeNull();
    expect(sceneTopicOf('', [])).toBeNull();
    expect(sceneTopicOf('Interview practice', ['Describe your character.', 'What is your star quality?', 'Which country?'])).toBeNull();
    expect(sceneTopicOf('Mixed revision', ['photosynthesis', 'enzyme', 'protein', 'volcano', 'glacier', 'erosion'])).toBeNull();
  });
});

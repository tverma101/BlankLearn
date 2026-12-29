import { describe, expect, it } from 'vitest';
import { applyCardEdits, extractCards } from '../../src/core/facts';
import { mergeTopics, setTopic, topicsOf } from '../../src/core/card-topics';
import { addCards, addExtras, editCard, hasCardEdits, mergedEdits } from '../../src/client/cardNotes';
import { buildBackup, parseBackup } from '../../src/client/cardIO';
import { mergeSetProgress } from '../../src/client/sync/merge';
import { mergeBackupEdits } from '../../src/client/useLibrary';

const topics = [{ term: 'field', topic: 'Parts of a class' }, { term: 'new', topic: 'Creating objects' }];
const cards = [{ term: 'field', definition: 'a variable in a class' }, { term: 'new', definition: 'the word that makes an object' }];

describe('card topics', () => {
  it('are read back safely, one for each term', () => {
    expect(topicsOf([...topics, { term: '', topic: 'x' }, { term: 'a', topic: '  ' }, { term: 'b', topic: 'x'.repeat(61) }, null, { term: ' Field ', topic: 'Members' }])).toEqual([
      { term: ' Field ', topic: 'Members' },
      topics[1]
    ]);
    expect(topicsOf('no')).toEqual([]);
  });

  it('join another list without replacing a topic the card has', () => {
    expect(mergeTopics([topics[0]!], [{ term: 'field', topic: 'Other' }, topics[1]!])).toEqual(expect.arrayContaining(topics));
    expect(setTopic(topics, 'field', '')).toEqual([topics[1]]);
  });

  it('reach the cards, leave their ids alone, and follow a reworded term', () => {
    const added = addCards({}, cards);
    const edits = addExtras(added, cards.map((card, i) => ({ ...card, topic: topics[i]!.topic })));
    const before = applyCardEdits([], added);
    const after = applyCardEdits([], edits);
    expect(after.map((card) => card.topic)).toEqual(topics.map((row) => row.topic));
    expect(after.map((card) => card.id)).toEqual(before.map((card) => card.id));
    const renamed = editCard(edits, after[0]!, { term: 'instance field', definition: cards[0]!.definition });
    expect(applyCardEdits([], renamed).map((card) => [card.term, card.topic])).toEqual([['instance field', 'Parts of a class'], ['new', 'Creating objects']]);
    expect(hasCardEdits({ topics })).toBe(true);
    // Edits without topics gain no empty list.
    expect(editCard(added, before[0]!, { term: 'member', definition: 'x' })).not.toHaveProperty('topics');
  });

  it('survive a backup, a restore, a merge of sets and a sync', () => {
    const text = buildBackup({ title: 'T', sourceMarkdown: '# T\n', difficulty: 60, edits: { topics }, cards: [] });
    expect(parseBackup(text)?.edits).toEqual({ topics });
    expect(mergeBackupEdits({ topics: [topics[0]!] }, { topics: [topics[1]!] })?.topics).toEqual(expect.arrayContaining(topics));
    const extracted = extractCards('- **field**: a variable in a class\n- **new**: the word that makes an object\n');
    expect(mergedEdits([{ extracted, effective: applyCardEdits(extracted, { topics }) }])).toEqual({ topics });
    const synced = mergeSetProgress({}, { edits: { topics: [topics[0]!] } }, { edits: { topics: [topics[1]!] } }) as { edits: { topics: unknown[] } };
    expect(synced.edits.topics).toEqual(expect.arrayContaining(topics));
  });
});

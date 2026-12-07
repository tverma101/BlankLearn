import { describe, expect, it } from 'vitest';
import {
  applyCardEdits,
  extractCards,
  type StudyCard,
} from '../../src/core/facts';
import { buildTest, learnRound } from '../../src/core/study';

const DUPLICATE_DEFINITION = [
  '- **System** is the part of the universe under study.',
  '- **Surroundings** is the part of the universe under study.',
  '- **Enthalpy** is total heat content at constant pressure.',
  '- **Entropy** measures the number of accessible microstates.',
].join('\n');

const promptOf = (question: { prompt?: string; prompts?: string[] }): string[] =>
  question.prompts ?? (question.prompt === undefined ? [] : [question.prompt]);

describe('card uniqueness', () => {
  it('keeps one card when two terms share a normalized definition', () => {
    const cards = extractCards(DUPLICATE_DEFINITION);
    expect(cards.map((card) => card.term)).toEqual(['System', 'Enthalpy', 'Entropy']);
    expect(new Set(cards.map((card) => card.definition)).size).toBe(cards.length);
  });

  it('drops generic inferred sentence subjects but keeps explicitly marked terms', () => {
    expect(extractCards('A process is spontaneous when Gibbs energy falls.')).toEqual([]);
    expect(extractCards('A system is a collection of parts.')).toEqual([]);
    expect(extractCards('A result is the outcome of an experiment.')).toEqual([]);
    expect(extractCards('- **Process** is a sequence of steps.').map((card) => card.term)).toEqual([
      'Process',
    ]);
  });

  it('deduplicates after a caller edit collides with an existing definition', () => {
    const cards = extractCards(DUPLICATE_DEFINITION);
    const [system, enthalpy] = cards as [StudyCard, StudyCard];
    const edited = applyCardEdits(cards, {
      changed: {
        [system.id]: { term: system.term, definition: enthalpy.definition },
      },
    });
    expect(edited.map((card) => card.term)).toEqual(['System', 'Entropy']);
  });

  it('deduplicates after a caller edit collides with an existing term', () => {
    const cards = extractCards(DUPLICATE_DEFINITION);
    const entropy = cards[2] as StudyCard;
    const edited = applyCardEdits(cards, {
      changed: {
        [entropy.id]: { term: 'system', definition: entropy.definition },
      },
    });
    expect(edited.map((card) => card.term)).toEqual(['System', 'Enthalpy']);
  });

  it('skips an added card whose definition already exists', () => {
    const cards = extractCards(DUPLICATE_DEFINITION);
    const edited = applyCardEdits(cards, {
      added: [{ term: 'Copy', definition: (cards[0] as StudyCard).definition }],
    });
    expect(edited).toHaveLength(cards.length);
  });

  it('deduplicates direct card input even without an edit object', () => {
    const cards = extractCards(DUPLICATE_DEFINITION);
    const forced = [
      ...cards,
      { ...(cards[0] as StudyCard), id: 'card_0000000000000001', term: 'Copy' },
    ];
    expect(applyCardEdits(forced, undefined).map((card) => card.term)).toEqual([
      'System',
      'Enthalpy',
      'Entropy',
    ]);
  });

  it('never builds two test questions with the same prompt from direct card input', () => {
    const cards = extractCards(DUPLICATE_DEFINITION);
    const forced = [
      ...cards,
      { ...(cards[0] as StudyCard), id: 'card_0000000000000001', term: 'Copy' },
    ];
    const paper = buildTest(forced, { count: 10, types: ['choice'], answerWith: 'term' }, 'dup');
    const prompts = paper.questions.flatMap(promptOf);
    expect(new Set(prompts).size).toBe(prompts.length);
    expect(paper.questions).toHaveLength(3);
    expect(paper.questions.every((question) => question.type === 'choice')).toBe(true);
  });

  it('never builds two learn questions with the same prompt from direct card input', () => {
    const cards = extractCards(DUPLICATE_DEFINITION);
    const forced = [
      ...cards,
      { ...(cards[0] as StudyCard), id: 'card_0000000000000001', term: 'Copy' },
    ];
    const round = learnRound(forced, { mastery: {} }, 'dup');
    const prompts = round.questions.map((question) => question.prompt);
    expect(new Set(prompts).size).toBe(prompts.length);
    expect(round.questions).toHaveLength(3);
  });
});

import { describe, expect, it } from 'vitest';
import { extractCards, MAX_CARDS, type StudyCard } from '../../src/core/facts';
import {
  buildTest,
  checkLearnAnswer,
  gradeTest,
  learnRound,
  matchTypedAnswer,
  MAX_MATCHING_CUES,
  MAX_TEST_QUESTIONS,
  type TestAnswer,
  type TestConfig
} from '../../src/core/study';
import { SAMPLE_MARKDOWN } from '../../src/client/sample';

const cards = extractCards(SAMPLE_MARKDOWN);
const ALL_TYPES: TestConfig = { count: 20, types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'term' };

/** A deck large enough to prove matching-only papers honor their question count. */
function matchingDeck(count: number): StudyCard[] {
  return Array.from({ length: count }, (_value, index) => ({
    id: `card_${index.toString(16).padStart(16, '0')}`,
    kind: 'definition' as const,
    term: `Term ${index}`,
    definition: `Definition ${index} for matching.`,
    context: `Term ${index} — Definition ${index} for matching.`,
    line: index + 1,
  }));
}

/** Answer every question correctly by looking the card up (the test's own answer key). */
function perfectAnswers(paper: ReturnType<typeof buildTest>, pool: readonly StudyCard[]): Record<string, TestAnswer> {
  const byPrompt = new Map(pool.map((c) => [c.definition, c] as const));
  const byTerm = new Map(pool.map((c) => [c.term, c] as const));
  const answers: Record<string, TestAnswer> = {};
  for (const q of paper.questions) {
    if (q.type === 'written') answers[q.id] = (q.answerSide === 'term' ? byPrompt.get(q.prompt)?.term : byTerm.get(q.prompt)?.definition) ?? '';
    if (q.type === 'choice') {
      const want = q.answerSide === 'term' ? byPrompt.get(q.prompt)?.term : byTerm.get(q.prompt)?.definition;
      answers[q.id] = q.options.indexOf(want ?? '');
    }
    if (q.type === 'true-false') {
      const want = q.answerSide === 'term' ? byPrompt.get(q.prompt)?.term : byTerm.get(q.prompt)?.definition;
      answers[q.id] = want === q.shown;
    }
    if (q.type === 'matching') {
      answers[q.id] = q.prompts.map((p) => {
        const card = q.answerSide === 'term' ? byPrompt.get(p) : byTerm.get(p);
        const want = q.answerSide === 'term' ? card?.term : card?.definition;
        return q.options.indexOf(want ?? '');
      });
    }
  }
  return answers;
}

describe('practice tests', () => {
  it('keeps pooled distractor choices and order unchanged', () => {
    const deck: StudyCard[] = [
      { id: 'card_0000000000000001', kind: 'definition', term: 'ATP', definition: 'Energy currency of the cell', context: 'ATP — Energy currency of the cell', line: 1 },
      { id: 'card_0000000000000002', kind: 'definition', term: 'NADH', definition: 'Electron carrier', context: 'NADH — Electron carrier', line: 2 },
      { id: 'card_0000000000000003', kind: 'definition', term: 'FADH2', definition: 'Carries two electrons', context: 'FADH2 — Carries two electrons', line: 3 },
      { id: 'card_0000000000000004', kind: 'definition', term: 'Glycolysis', definition: 'Splits glucose into pyruvate', context: 'Glycolysis — Splits glucose into pyruvate', line: 4 },
      { id: 'card_0000000000000005', kind: 'definition', term: 'Krebs cycle', definition: 'Makes 2 ATP and 6 NADH', context: 'Krebs cycle — Makes 2 ATP and 6 NADH', line: 5 },
      { id: 'card_0000000000000006', kind: 'definition', term: 'Oxidative phosphorylation', definition: 'Produces ATP in the mitochondria', context: 'Oxidative phosphorylation — Produces ATP in the mitochondria', line: 6 }
    ];
    const config = (answerWith: TestConfig['answerWith']): TestConfig => ({ count: 8, types: ['choice', 'true-false'], answerWith });
    type Row = { prompt: string; options?: string[]; shown?: string };
    const asRows = (paper: ReturnType<typeof buildTest>): Row[] =>
      paper.questions.flatMap((q): Row[] => {
        if (q.type === 'choice') return [{ prompt: q.prompt, options: q.options }];
        if (q.type === 'true-false') return [{ prompt: q.prompt, shown: q.shown }];
        return [];
      });
    expect(asRows(buildTest(deck, config('term'), 'pool-parity'))).toEqual([
      { prompt: 'Makes 2 ATP and 6 NADH', options: ['Glycolysis', 'Oxidative phosphorylation', 'Krebs cycle', 'FADH2'] },
      { prompt: 'Produces ATP in the mitochondria', options: ['ATP', 'Krebs cycle', 'Oxidative phosphorylation', 'FADH2'] },
      { prompt: 'Energy currency of the cell', options: ['Krebs cycle', 'NADH', 'ATP', 'Glycolysis'] },
      { prompt: 'Splits glucose into pyruvate', shown: 'Krebs cycle' },
      { prompt: 'Carries two electrons', shown: 'NADH' },
      { prompt: 'Electron carrier', shown: 'NADH' }
    ]);
    expect(asRows(buildTest(deck, config('definition'), 'pool-parity'))).toEqual([
      { prompt: 'Krebs cycle', options: ['Carries two electrons', 'Makes 2 ATP and 6 NADH', 'Produces ATP in the mitochondria', 'Energy currency of the cell'] },
      { prompt: 'Glycolysis', options: ['Carries two electrons', 'Splits glucose into pyruvate', 'Makes 2 ATP and 6 NADH', 'Energy currency of the cell'] },
      { prompt: 'NADH', options: ['Carries two electrons', 'Splits glucose into pyruvate', 'Energy currency of the cell', 'Electron carrier'] },
      { prompt: 'ATP', shown: 'Energy currency of the cell' },
      { prompt: 'Oxidative phosphorylation', shown: 'Produces ATP in the mitochondria' },
      { prompt: 'FADH2', shown: 'Carries two electrons' }
    ]);
    const round = learnRound(deck, { mastery: {} }, 'pool-parity');
    expect(round.questions.map((q) => (q.type === 'choice' ? [q.prompt, q.options] : [q.prompt]))).toEqual([
      ['Produces ATP in the mitochondria', ['Oxidative phosphorylation', 'NADH', 'FADH2', 'Glycolysis']],
      ['Splits glucose into pyruvate', ['NADH', 'ATP', 'Glycolysis', 'Krebs cycle']],
      ['Makes 2 ATP and 6 NADH', ['ATP', 'Oxidative phosphorylation', 'Krebs cycle', 'NADH']],
      ['Electron carrier', ['ATP', 'Oxidative phosphorylation', 'NADH', 'Krebs cycle']],
      ['Energy currency of the cell', ['ATP', 'FADH2', 'Krebs cycle', 'Oxidative phosphorylation']],
      ['Carries two electrons', ['NADH', 'ATP', 'Oxidative phosphorylation', 'FADH2']]
    ]);
  });

  it('builds the same paper for the same seed and a different one for another seed', () => {
    expect(buildTest(cards, ALL_TYPES, 's1')).toEqual(buildTest(cards, ALL_TYPES, 's1'));
    expect(buildTest(cards, ALL_TYPES, 's1').testId).not.toBe(buildTest(cards, ALL_TYPES, 's2').testId);
  });

  it('changes the paper id when graded card content changes but the card id does not', () => {
    const first = cards[0] as StudyCard;
    const edited = cards.map((card) =>
      card.id === first.id ? { ...card, definition: 'Edited definition' } : card,
    );
    const before = buildTest(cards, ALL_TYPES, 'content');
    const after = buildTest(edited, ALL_TYPES, 'content');
    expect(edited[0]?.id).toBe(first.id);
    expect(after.testId).not.toBe(before.testId);
  });

  it('is insensitive to input object key order but preserves card order', () => {
    const a: TestConfig = { count: 5, types: ['written'], answerWith: 'term' };
    const b: TestConfig = { answerWith: 'term', types: ['written'], count: 5 };
    expect(buildTest(cards, a, 'order').testId).toBe(buildTest(cards, b, 'order').testId);
    expect(buildTest([...cards].reverse(), a, 'order').testId).not.toBe(
      buildTest(cards, a, 'order').testId,
    );
  });

  it('does not reuse cards when the deck is large enough for matching and singles', () => {
    const paper = buildTest(cards, { ...ALL_TYPES, count: 10 }, 'mix');
    // SAMPLE_MARKDOWN has enough cards to keep matching and singles disjoint.
    const types = new Set(paper.questions.map((q) => q.type));
    expect(types.has('written')).toBe(true);
    expect(types.has('choice')).toBe(true);
    expect(types.has('matching')).toBe(true);
    const asked = paper.questions.reduce((n, q) => n + (q.type === 'matching' ? q.prompts.length : 1), 0);
    expect(asked).toBe(cards.length);
    paper.questions.forEach((q, i) => expect(q.id).toBe(`q${i + 1}`));
  });

  it('keeps a requested matching section and still fills the question target', () => {
    const config: TestConfig = { count: 8, types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'term' };
    const paper = buildTest(cards, config, 'matching-target');
    const matching = paper.questions.filter((q) => q.type === 'matching');
    expect(paper.questions).toHaveLength(8);
    expect(matching).toHaveLength(1);
    const question = matching[0] as Extract<(typeof paper.questions)[number], { type: 'matching' }>;
    expect(question.prompts.length).toBeGreaterThanOrEqual(3);
    expect(question.prompts.length).toBeLessThanOrEqual(MAX_MATCHING_CUES);
    expect(new Set(question.options).size).toBe(question.options.length);
    expect(new Set(paper.questions.map((q) => q.type))).toEqual(
      new Set(['written', 'choice', 'true-false', 'matching']),
    );
    const graded = gradeTest(cards, config, 'matching-target', perfectAnswers(paper, cards));
    expect(graded.correct).toBe(graded.total);
  });

  it('grades matching pairs per card while keeping the group outcome', () => {
    const config: TestConfig = { count: 8, types: ['written', 'choice', 'true-false', 'matching'], answerWith: 'term' };
    const paper = buildTest(cards, config, 'matching-target');
    const question = paper.questions.find((q) => q.type === 'matching');
    expect(question).toBeDefined();
    const perfect = perfectAnswers(paper, cards)[question!.id] as number[];

    // Swapping the first two pairs fails the group but not the other cards.
    const swapped = [...perfect];
    const first = swapped[0] as number;
    swapped[0] = swapped[1] as number;
    swapped[1] = first;
    const graded = gradeTest(cards, config, 'matching-target', { [question!.id]: swapped });
    const result = graded.results.find((r) => r.id === question!.id);
    expect(result?.correct).toBe(false);
    expect(result?.cardResults.map((r) => r.cardId)).toEqual(result?.cardIds);
    expect(result?.cardResults.map((r) => r.correct)).toEqual(perfect.map((_, i) => i > 1));

    // An unanswered pair (-1) counts as missed for that card only.
    const partial = [...perfect];
    partial[0] = -1;
    const gradedPartial = gradeTest(cards, config, 'matching-target', { [question!.id]: partial });
    const partialResult = gradedPartial.results.find((r) => r.id === question!.id);
    expect(partialResult?.correct).toBe(false);
    expect(partialResult?.cardResults.map((r) => r.correct)).toEqual(perfect.map((_, i) => i > 0));

    // Non-matching questions repeat the question outcome for their one card.
    const perfectGraded = gradeTest(cards, config, 'matching-target', perfectAnswers(paper, cards));
    const choiceResult = perfectGraded.results.find((r) => r.correct);
    expect(choiceResult?.cardIds).toHaveLength(1);
    expect(choiceResult?.cardResults).toEqual([{ cardId: choiceResult?.cardIds[0], correct: true }]);
  });

  it('keeps a matching group and fills the target when the deck has exactly the count', () => {
    // The old rule dropped matching when the deck could not supply a group
    // and every single question from distinct cards. The requested type wins:
    // matching cards are reused as singles instead of dropping matching.
    const eight = cards.slice(0, 8);
    const paper = buildTest(
      eight,
      { count: 8, types: ['written', 'matching'], answerWith: 'term' },
      'short-deck',
    );
    expect(paper.questions).toHaveLength(8);
    const matching = paper.questions.filter((q) => q.type === 'matching');
    expect(matching).toHaveLength(1);
    const matchingPrompts = matching[0]?.type === 'matching' ? matching[0].prompts : [];
    expect(matchingPrompts).toHaveLength(3);
    const written = paper.questions.filter(
      (q): q is Extract<(typeof paper.questions)[number], { type: 'written' }> => q.type === 'written',
    );
    expect(written).toHaveLength(7);
    expect(new Set(written.map((q) => q.prompt)).size).toBe(written.length);
    // The deck has five cards outside the group; two matching cards are reused
    // as singles to reach eight questions. The overlap is cross-mode only.
    expect(written.filter((q) => matchingPrompts.includes(q.prompt))).toHaveLength(2);
    expect(paper.warnings).toEqual([]);
  });

  it('keeps matching in a two-single-type paper on an eight-card deck', () => {
    const eight = cards.slice(0, 8);
    const paper = buildTest(
      eight,
      { count: 8, types: ['written', 'choice', 'matching'], answerWith: 'term' },
      'short-deck-two-types',
    );
    expect(paper.questions).toHaveLength(8);
    expect(paper.questions.filter((q) => q.type === 'matching')).toHaveLength(1);
    expect(paper.questions.filter((q) => q.type === 'written')).toHaveLength(4);
    expect(paper.questions.filter((q) => q.type === 'choice')).toHaveLength(3);
    expect(paper.warnings).toEqual([]);
  });

  it('uses a possible matching group even when it is the only question slot', () => {
    const three = cards.slice(0, 3);
    const paper = buildTest(
      three,
      { count: 1, types: ['written', 'matching'], answerWith: 'term' },
      'one-slot',
    );
    expect(paper.questions).toHaveLength(1);
    expect(paper.questions[0]?.type).toBe('matching');
    expect(paper.warnings).toEqual([]);
  });

  it('shortens matching to three cues when that preserves the target', () => {
    const ten = cards.slice(0, 10);
    const paper = buildTest(
      ten,
      { count: 8, types: ['written', 'matching'], answerWith: 'term' },
      'short-match',
    );
    expect(paper.questions).toHaveLength(8);
    const matching = paper.questions.filter((q) => q.type === 'matching');
    expect(matching).toHaveLength(1);
    expect(matching[0]?.type === 'matching' ? matching[0].prompts : []).toHaveLength(3);
    expect(paper.questions.filter((q) => q.type === 'written')).toHaveLength(7);
  });

  it('honors a matching-only question count with disjoint groups', () => {
    const deck = matchingDeck(20);
    const config: TestConfig = { count: 4, types: ['matching'], answerWith: 'term' };
    const paper = buildTest(deck, config, 'match-only-count');

    expect(paper.questions).toHaveLength(4);
    const groups = paper.questions.filter(
      (q): q is Extract<(typeof paper.questions)[number], { type: 'matching' }> => q.type === 'matching',
    );
    expect(groups).toHaveLength(4);
    for (const group of groups) {
      expect(group.prompts.length).toBeGreaterThanOrEqual(3);
      expect(group.prompts.length).toBeLessThanOrEqual(MAX_MATCHING_CUES);
      expect(new Set(group.options).size).toBe(group.options.length);
    }

    // Groups take disjoint cards; no cue is asked twice in one paper.
    const prompts = groups.flatMap((group) => group.prompts);
    expect(new Set(prompts).size).toBe(prompts.length);
    expect(gradeTest(deck, config, 'match-only-count', perfectAnswers(paper, deck)).correct).toBe(4);
  });

  it('states the matching-only shortfall when distinct cues run out', () => {
    const deck = matchingDeck(10);
    const config: TestConfig = { count: 5, types: ['matching'], answerWith: 'term' };
    const paper = buildTest(deck, config, 'match-only-short');

    // Three disjoint groups of three to four cues need ten cards; a fifth
    // matching question cannot be built without repeating a cue.
    expect(paper.questions).toHaveLength(3);
    expect(paper.questions.every((q) => q.type === 'matching')).toBe(true);
    const prompts = paper.questions.flatMap((q) => (q.type === 'matching' ? q.prompts : []));
    expect(prompts).toHaveLength(10);
    expect(new Set(prompts).size).toBe(10);
    expect(paper.warnings).toEqual([
      expect.objectContaining({ code: 'MATCHING_SHORTFALL' }),
    ]);
  });

  it('falls back to the other requested types and reports the dropped type when three cues cannot be formed', () => {
    const few = cards.slice(0, 2);
    const paper = buildTest(few, { count: 2, types: ['written', 'matching'], answerWith: 'term' }, 'few');
    expect(paper.questions).toHaveLength(2);
    expect(paper.questions.every((q) => q.type === 'written')).toBe(true);
    expect(paper.warnings).toEqual([
      expect.objectContaining({ code: 'MATCHING_UNAVAILABLE' }),
    ]);
  });

  it('never emits a matching question with duplicate answer options', () => {
    const duplicateDefinitions: StudyCard[] = Array.from({ length: 4 }, (_value, index) => ({
      id: `card_${String(index + 1).padStart(16, '0')}`,
      kind: 'definition' as const,
      term: `Term ${index + 1}`,
      definition: 'one shared definition',
      context: `Term ${index + 1} — one shared definition`,
      line: index + 1,
    }));
    const paper = buildTest(
      duplicateDefinitions,
      { count: 4, types: ['matching'], answerWith: 'definition' },
      'ambiguous',
    );
    expect(paper.questions.some((q) => q.type === 'matching')).toBe(false);
    expect(paper.questions.every((q) => q.type === 'written')).toBe(true);
  });

  it('never turns an edited card that states its answer into a question', () => {
    const leaky: StudyCard = {
      id: 'card_00000000000000aa',
      kind: 'definition',
      term: 'Osmosis',
      definition: 'Osmosis is water moving across a membrane',
      context: '',
      line: 0,
    };
    const paper = buildTest(
      [leaky, ...cards.slice(0, 3)],
      { count: 4, types: ['written'], answerWith: 'term' },
      'leak-edit',
    );
    expect(paper.questions).toHaveLength(3);
    expect(
      paper.questions.some((q) => q.type !== 'matching' && q.prompt.includes('Osmosis')),
    ).toBe(false);
  });

  it('never carries an answer key or a written answer (SEC-1)', () => {
    const paper = buildTest(cards, { ...ALL_TYPES, types: ['written'] }, 'leak');
    const json = JSON.stringify(paper);
    expect(json).not.toMatch(/"key"|"correct"|"expected"|"cards"/);
    for (const q of paper.questions) {
      if (q.type !== 'written') continue;
      const card = cards.find((c) => c.definition === q.prompt);
      expect(card).toBeTruthy();
      expect(json).not.toContain(JSON.stringify(card?.term));
    }
  });

  it('grades a perfect paper as all correct and an empty one as all wrong', () => {
    const paper = buildTest(cards, ALL_TYPES, 'grade');
    const perfect = gradeTest(cards, ALL_TYPES, 'grade', perfectAnswers(paper, cards));
    expect(perfect.testId).toBe(paper.testId);
    expect(perfect.correct).toBe(perfect.total);
    const empty = gradeTest(cards, ALL_TYPES, 'grade', {});
    expect(empty.correct).toBe(0);
    expect(empty.results.every((r) => r.expected.length > 0)).toBe(true);
  });

  it('caps the paper at the number of cards', () => {
    const few = cards.slice(0, 3);
    expect(buildTest(few, { ...ALL_TYPES, types: ['written'], count: 50 }, 'x').questions).toHaveLength(3);
  });

  it('builds and grades an all-deck paper past the old 50-question limit', () => {
    expect(MAX_TEST_QUESTIONS).toBe(MAX_CARDS);
    const deck = matchingDeck(60);
    const config: TestConfig = { ...ALL_TYPES, types: ['written', 'choice', 'true-false', 'matching'], count: 60 };
    const paper = buildTest(deck, config, 'all-60');
    expect(paper.questions).toHaveLength(60);
    const result = gradeTest(deck, config, 'all-60', perfectAnswers(paper, deck));
    expect(result.total).toBe(60);
    expect(result.correct).toBe(60);
    expect(result.results.every((r) => r.cardResults.length === r.cardIds.length)).toBe(true);
  });
});

describe('typed answers', () => {
  it('accepts case, articles, listed alternatives, parentheticals and small typos', () => {
    expect(matchTypedAnswer('Mitochondria', 'mitochondria')).toEqual({ correct: true, close: false });
    expect(matchTypedAnswer('the Krebs cycle', 'Krebs cycle').correct).toBe(true);
    expect(matchTypedAnswer('NAD+ / NADH', 'nadh').correct).toBe(true);
    expect(matchTypedAnswer('(aerobic) respiration', 'respiration').correct).toBe(true);
    expect(matchTypedAnswer('photosynthesis', 'photosynthesys')).toEqual({ correct: true, close: true });
    // An accent slip counts like a typo, even on a short word, but never as another card's answer.
    expect(matchTypedAnswer('Café', 'cafe')).toEqual({ correct: true, close: true });
    expect(matchTypedAnswer('sí', 'si', 'term', ['si'])).toEqual({ correct: false, close: false });
  });

  it.each([
    ['Ohm’s law', 'ohms law'],
    ["Graves' disease", 'graves disease'],
    ["L'Hôpital's rule", 'lhopitals rule'],
    ['Ohms law', "Ohm's law"]
  ])('counts a missing or extra apostrophe as a spelling slip: %s', (expected, typed) => {
    expect(matchTypedAnswer(expected, typed)).toEqual({ correct: true, close: true });
    expect(matchTypedAnswer(expected, typed, 'term', [typed]).correct).toBe(false);
  });

  it.each([
    ["it's", 'its'],
    ["can't", 'cant'],
    ["f'g + fg'", 'fg + fg'],
    ["A'B'", 'AB'],
    ["Ohm's law", 'ohm law']
  ])('keeps an apostrophe that changes the answer: %s', (expected, typed) => {
    expect(matchTypedAnswer(expected, typed).correct).toBe(false);
  });

  it('ignores Markdown image attachments when matching the typeable text', () => {
    expect(matchTypedAnswer('Mitochondria ![diagram](media:abcdef12)', 'mitochondria')).toEqual({ correct: true, close: false });
    expect(matchTypedAnswer('![diagram](https://example.com/x.png) respiration', 'respiration').correct).toBe(true);
    expect(matchTypedAnswer('![diagram](media:abcdef12)', 'anything').correct).toBe(false);
    expect(matchTypedAnswer('`![literal](media:abcdef12)`', '`![literal](media:abcdef12)`').correct).toBe(true);
    expect(matchTypedAnswer('\\![literal](media:abcdef12)', '\\![literal](media:abcdef12)').correct).toBe(true);
    expect(matchTypedAnswer('$x+![literal](media:abcdef12)$', '$x+![literal](media:abcdef12)$').correct).toBe(true);
    expect(matchTypedAnswer('$x `code` ![literal](media:abcdef12)$', '$x `code` ![literal](media:abcdef12)$').correct).toBe(true);
    expect(matchTypedAnswer('$5 ![diagram](media:abcdef12) to $10', '$5 to $10').correct).toBe(true);
    expect(matchTypedAnswer('cat![diagram](media:abcdef12)dog', 'cat dog').correct).toBe(true);
    expect(matchTypedAnswer('x![a](media:abcdef12)![b](media:abcdef12)y', 'x y').correct).toBe(true);
  });

  it('rejects wrong answers, blanks and typos on short or numeric words', () => {
    expect(matchTypedAnswer('glucose', 'fructose').correct).toBe(false);
    expect(matchTypedAnswer('glucose', '   ').correct).toBe(false);
    expect(matchTypedAnswer('ATP', 'ADP').correct).toBe(false);
    expect(matchTypedAnswer('2 ATP', '3 ATP').correct).toBe(false);
  });

  it('does not mark the opposite term as a typo (#370)', () => {
    expect(matchTypedAnswer('exergonic', 'endergonic')).toEqual({ correct: false, close: false });
    expect(matchTypedAnswer('endergonic', 'exergonic')).toEqual({ correct: false, close: false });
    expect(matchTypedAnswer('hyperglycemia', 'hypoglycemia')).toEqual({ correct: false, close: false });
    expect(matchTypedAnswer('hypertension', 'hypotension')).toEqual({ correct: false, close: false });
    // One edit in the same word, and a transposition in a long word, are still typos.
    expect(matchTypedAnswer('exergonic', 'exergonc')).toEqual({ correct: true, close: true });
    expect(matchTypedAnswer('photosynthesis', 'photosyntehsis')).toEqual({ correct: true, close: true });
  });

  it.each([
    ['diffusion', 'diffuison'],
    ['activation', 'activatoin'],
    ['respiration', 'respiratoin']
  ])('keeps adjacent swaps in Study terms of 9–11 letters: %s', (expected, typed) => {
    expect(matchTypedAnswer(expected, typed)).toEqual({ correct: true, close: true });
  });

  it('does not accept another card answer as a typo', () => {
    // Alpha and Alphb are both real cards in this deck; the one-letter edit is
    // a valid typo of the first only when it is not also the second's answer.
    expect(matchTypedAnswer('Alpha', 'Alphb', 'term', ['Alphb']).correct).toBe(false);
    expect(matchTypedAnswer('Alpha', 'Alpha', 'term', ['Alphb']).correct).toBe(true);
    expect(
      matchTypedAnswer('alpha beta gamma delta epsilon', 'alpha beta gamma delta zeta', 'definition', [
        'alpha beta gamma delta zeta',
      ]).correct,
    ).toBe(false);
  });

  it('does not discard the terminal charge of a typed chemistry term', () => {
    for (const [expected, wrong, right] of [
      ['Cl⁻', 'Cl', 'cl-'],
      ['Cl-', 'Cl', 'Cl⁻'],
      ['Cl⁻', 'Cl', 'Cl−'],
      ['Cl⁻ or chloride', 'Cl', 'cl-'],
      ['Cl', 'cl⁻', 'Cl'],
      ['$\\mathrm{OH}^{-}$', 'OH', 'OH-'],
      ['Fe²⁺', 'Fe²⁻', 'Fe2+'],
      ['Cl⁻ or chloride', 'Cl', 'chloride'],
      ['OH-', 'OH', 'oh-'],
      ['F-', 'F', 'F⁻'],
      ['CN-', 'CN', 'cn-'],
      ['`OH-`', 'OH', 'OH-'],
      ['`Cl-`', 'Cl', 'Cl-'],
    ] as const) {
      expect(matchTypedAnswer(expected, wrong).correct, expected + ' != ' + wrong).toBe(false);
      expect(matchTypedAnswer(expected, right).correct, expected + ' == ' + right).toBe(true);
    }
    // Ordinary acronym punctuation is still ignored. Short all-uppercase
    // element-like names need explicit charge notation to disambiguate them.
    for (const word of ['DNA', 'ATP', 'NASA', 'AI', 'A', 'CO', 'NO', 'No', 'As', 'In']) {
      expect(matchTypedAnswer(word, word + '-').correct, word).toBe(true);
      expect(matchTypedAnswer(word + '-', word).correct, word).toBe(true);
    }
    // Charge intent is directed by the target; a response-only ASCII
    // dash can still be ordinary punctuation, even for an element-like unit.
    expect(matchTypedAnswer('Pa', 'Pa-').correct).toBe(true);
    expect(matchTypedAnswer('Cl', 'cl-').correct).toBe(true);
    expect(matchTypedAnswer('Pa', 'Pa⁻').correct).toBe(false);
    expect(matchTypedAnswer('Cl', 'cl−').correct).toBe(false);
    expect(matchTypedAnswer('DNA', 'DNA⁻').correct).toBe(false);
    expect(matchTypedAnswer('OH⁻', 'OH').correct).toBe(false);
    expect(matchTypedAnswer('OH−', 'OH').correct).toBe(false);
    expect(matchTypedAnswer('OH⁻', 'OH-').correct).toBe(true);
    expect(matchTypedAnswer('Fe2-', 'Fe2').correct).toBe(false);
    expect(matchTypedAnswer('NaCl-', 'NaCl').correct).toBe(false);
    expect(matchTypedAnswer('photosynthesis', 'photosynthesis-').correct).toBe(true);
    expect(matchTypedAnswer('Cl⁻', 'Cl-.').correct).toBe(true);
  });

  it('keeps an exponent, C# and a factorial, and still folds formulas and variables', () => {
    for (const [expected, wrong, right] of [
      ['10³', '103', '10^3'],
      ['10⁻³', '10-3', '10^(-3)'],
      ['2¹⁰', '210', '2 ^ 10'],
      ['2ⁿ', '2n', '2^n'],
      ['10<sup>3</sup> m', '103 m', '10³m'],
      ['C#', 'C', 'c#.'],
      ['C', 'C#', 'c'],
      ['5!', '5', '5!'],
      ['(n-1)!', '(n-1)', '(n - 1)!'],
      ['6.02 × 10²³', '6.02 x 1023', '6.02 x 10^23'],
      ['$6.02 \\times 10^{23}$', '6.02 x 10^22', '6.02x10²³'],
      ['Intracellular', 'intercellular', 'intracelular'],
    ] as const) {
      expect(matchTypedAnswer(expected, wrong).correct, expected + ' != ' + wrong).toBe(false);
      expect(matchTypedAnswer(expected, right).correct, expected + ' == ' + right).toBe(true);
    }
    for (const [expected, typed] of [
      ['H₂O', 'H2O'],
      ['SO₄²⁻', 'SO42-'],
      ['x²', 'x2'],
      ['2x²', '2x2'],
      ['9.8 m/s²', '9.8 m/s^2'],
      ['1s² 2s² 2p⁶', '1s2 2s2 2p6'],
      ['¹⁴C', '14C'],
      ['1ˢᵗ', '1st'],
      ['photosynthesis', 'Photosynthesis!'],
      ['World War 2', 'world war 2!'],
      ['H₂O', 'H2O!'],
      ['C#', 'C #'],
      ['Cu(NH₃)₄²⁺ ion', 'Cu(NH3)42+ ion'],
    ] as const) {
      expect(matchTypedAnswer(expected, typed).correct, expected + ' == ' + typed).toBe(true);
    }
  });

  it('keeps definition leniency when the definition ends in a charge', () => {
    expect(matchTypedAnswer('A substance that donates H⁺', 'substance that donates H+', 'definition').correct).toBe(true);
    expect(matchTypedAnswer('A substance that donates H⁺', 'a substance which donates H+ ions to water', 'definition')).toEqual({ correct: true, close: true });
  });

  it('accepts element symbol and multiword slash aliases, and splits only on a spaced lowercase or', () => {
    for (const [expected, alias] of [
      ['Na / sodium', 'sodium'],
      ['K / potassium', 'potassium'],
      ['Fe/iron', 'iron'],
      ['H⁺ / proton', 'proton'],
      ['Krebs cycle/citric acid cycle', 'Krebs cycle'],
    ] as const) {
      expect(matchTypedAnswer(expected, alias).correct, expected).toBe(true);
    }
    for (const [expected, wrong] of [
      ['V / I', 'V'],
      ['Fight-or-flight response', 'fight'],
      ['All-or-none law', 'all'],
      ['Odds ratio (OR)', ')'],
      ['Logical OR (disjunction)', 'Logical'],
    ] as const) {
      expect(matchTypedAnswer(expected, wrong).correct, expected).toBe(false);
    }
  });

  it('does not grade an operand of a STEM fraction, quotient or unit as a complete term', () => {
    for (const [expected, wrong, right] of [
      ['1/2', '1', '1/2'],
      ['1 / 2', '2', '1/2'],
      ['3/4', '3', '3/4'],
      ['m/s', 'm', 'm/s'],
      ['m / s', 's', 'm/s'],
      ['kg / mol', 'mol', 'kg/mol'],
      ['mass / volume', 'mass', 'mass/volume'],
      ['distance / time', 'time', 'distance/time'],
      ['$x / y$', 'x', 'x/y'],
      ['$\\frac{1}{2}$', '1', '1/2'],
    ] as const) {
      expect(matchTypedAnswer(expected, wrong), expected + ' != ' + wrong).toEqual({ correct: false, close: false });
      expect(matchTypedAnswer(expected, right), expected + ' == ' + right).toEqual({ correct: true, close: false });
    }
    // Explicitly listed alternatives still work.
    expect(matchTypedAnswer('NAD+ / NADH', 'NADH').correct).toBe(true);
    expect(matchTypedAnswer('Glycolysis / glucose splitting', 'glucose splitting').correct).toBe(true);
    expect(matchTypedAnswer('ATP/adenosine triphosphate', 'ATP').correct).toBe(true);
    expect(matchTypedAnswer('H2O / water', 'water').correct).toBe(true);
    expect(matchTypedAnswer('H₂O / water', 'water').correct).toBe(true);
    expect(matchTypedAnswer('cat/feline', 'feline').correct).toBe(false);
    expect(matchTypedAnswer('cat or feline', 'feline').correct).toBe(true);
    expect(matchTypedAnswer('yes or no', 'yes').correct).toBe(true);
    expect(matchTypedAnswer('yes; no', 'no').correct).toBe(true);
  });

  it('does not accept one listed alternative of a definition as the whole definition', () => {
    // Terms may list alternatives ("NAD+ / NADH"), but a definition that
    // merely names one side of an "or" has not given the definition.
    expect(matchTypedAnswer('opens or closes the channel', 'closes the channel', 'definition').correct).toBe(false);
    expect(matchTypedAnswer('increases/decreases blood pressure', 'decreases blood pressure', 'definition').correct).toBe(false);
    expect(matchTypedAnswer('first does this; second does that', 'second does that', 'definition').correct).toBe(false);
    expect(matchTypedAnswer('NAD+ / NADH', 'nadh', 'term').correct).toBe(true);
  });

  it('does not treat one side of a definition as another card’s answer', () => {
    expect(matchTypedAnswer('Biological catalysts', 'biological catalyst', 'definition', ['Energy or biological catalyst'])).toEqual({ correct: true, close: true });
    expect(matchTypedAnswer('Biological catalysts', 'biological catalyst', 'definition', ['Energy; biological catalyst'])).toEqual({ correct: true, close: true });
    const deck: StudyCard[] = [
      { id: 'card_0000000000000001', kind: 'definition', term: 'Enzyme', definition: 'Biological catalysts', context: 'Enzyme — Biological catalysts', line: 1 },
      { id: 'card_0000000000000002', kind: 'definition', term: 'Protein', definition: 'Energy or biological catalyst', context: 'Protein — Energy or biological catalyst', line: 2 },
    ];
    const config: TestConfig = { count: 2, types: ['written'], answerWith: 'definition' };
    const paper = buildTest(deck, config, 'definitions');
    const question = paper.questions.find((entry) => entry.type !== 'matching' && entry.prompt === 'Enzyme');
    expect(question?.type).toBe('written');
    const result = gradeTest(deck, config, 'definitions', { [question!.id]: 'biological catalyst' });
    expect(result.results.find((entry) => entry.id === question!.id)).toMatchObject({ correct: true, close: true });
  });

  it('still rejects one side of a wrong quiz choice or of another diagram label', () => {
    const quiz: StudyCard = {
      id: 'card_0000000000000001', kind: 'definition', term: 'Which part of the bowel is last?', definition: 'Ileum', context: 'Ileum', line: 1,
      quiz: { choices: ['Ileum', 'Ilium or jejunum', 'Colon'], answer: 0, why: '' },
    };
    const label = (n: number, definition: string): StudyCard => ({
      id: `card_000000000000000${n}`, kind: 'definition', term: `![Hidden label](media:abcdef12#box=0.${n},0.1,0.1,0.1)`, definition, context: definition, line: n,
    });
    const config: TestConfig = { count: 2, types: ['written'], answerWith: 'definition' };
    for (const deck of [[quiz], [label(2, 'Ileum'), label(3, 'Ilium or hip bone')]]) {
      const target = deck[0] as StudyCard;
      expect(checkLearnAnswer(deck, { mastery: {} }, target.id, 'written', 'Ilium')?.correct).toBe(false);
      const question = buildTest(deck, config, 'labels').questions.find((entry) => entry.type === 'written' && entry.prompt === target.term);
      expect(question).toBeDefined();
      expect(gradeTest(deck, config, 'labels', { [question!.id]: 'Ilium' }).results.find((entry) => entry.id === question!.id)?.correct).toBe(false);
    }
  });

  it('accepts a definition that keeps most content words', () => {
    expect(matchTypedAnswer('water moving across a membrane', 'water moving across membrane', 'definition').correct).toBe(true);
    expect(matchTypedAnswer('water moving across a membrane', 'water', 'definition').correct).toBe(false);
  });

  it('rejects a definition whose directional word or negation is flipped', () => {
    const expected = 'Increases blood pressure by constricting blood vessels.';
    expect(
      matchTypedAnswer(expected, 'Decreases blood pressure by constricting blood vessels.', 'definition'),
    ).toEqual({ correct: false, close: false });
    expect(
      matchTypedAnswer('the catalyst lowers activation energy', 'the catalyst never lowers activation energy', 'definition').correct,
    ).toBe(false);
    // Exact, formatting-only and synonym paraphrases still pass.
    expect(matchTypedAnswer(expected, expected, 'definition')).toEqual({ correct: true, close: false });
    expect(matchTypedAnswer(expected, 'increases blood pressure by constricting blood vessels', 'definition').correct).toBe(true);
    expect(matchTypedAnswer(expected, 'Raises blood pressure by constricting blood vessels.', 'definition').correct).toBe(true);
  });

  it.each([
    ['has a high concentration of sodium ions', 'has a low concentration of sodium ions'],
    ['occurs before the cell starts dividing', 'occurs after the cell starts dividing'],
    ['water moves from high to low concentration across a membrane', 'water moves from low to high concentration across a membrane'],
    ['water moves from an area of high concentration to an area of low concentration', 'water moves from an area of low concentration to an area of high concentration'],
    ['converts glucose to pyruvate in the cytoplasm', 'converts pyruvate to glucose in the cytoplasm'],
    ['increases heart rate and decreases digestion', 'decreases heart rate and increases digestion'],
    ['supply decreases when the price falls sharply', 'supply increases when the price falls sharply'],
    ['a soluble protein found in blood plasma', 'an insoluble protein found in blood plasma'],
    ['resting potential of −70 mV inside the neuron', 'resting potential of 70 mV inside the neuron'],
    ['heart with 4 chambers and valves', 'heart with three chambers and valves'],
    ['about 10³ metres above sea level', 'about 103 metres above sea level'],
    ['converts chemical energy to electrical energy in a battery', 'converts electrical energy to chemical energy in a battery'],
    ['reaction where the products have more energy than the reactants', 'reaction where the reactants have more energy than the products'],
    ['solute concentration is higher outside the cell than inside the cell', 'solute concentration is higher inside the cell than outside the cell'],
    ['one carbon atom bonded to four hydrogen atoms', 'four carbon atoms bonded to one hydrogen atom'],
    ['a triangle whose sides measure 3, 4 and 5', 'a triangle whose sides measure 3, 4 and 6'],
    ['the phenotypic ratio of a monohybrid cross is 3:1', 'the phenotypic ratio of a monohybrid cross is 1:3'],
    ['electronegativity increases across a period of the table', 'across a period of the table electronegativity decreases'],
    ['hot air is less dense than cold air', 'cold air is less dense than hot air'],
    ['the fourth amendment protects against unreasonable searches', 'the fifth amendment protects against unreasonable searches'],
    ['pumps three sodium ions out and two potassium ions into the cell', 'pumps two sodium ions out and three potassium ions into the cell'],
  ])('rejects a definition that swaps its opposites, direction or numbers: %s', (expected, wrong) => {
    expect(matchTypedAnswer(expected, wrong, 'definition').correct).toBe(false);
    expect(matchTypedAnswer(wrong, expected, 'definition').correct).toBe(false);
  });

  it.each([
    ['water moves from an area of high concentration to an area of low concentration', 'water moves to an area of low concentration from an area of high concentration'],
    ['increases heart rate and decreases digestion', 'heart rate increases and digestion decreases'],
    ['speeds up a chemical reaction by lowering the activation energy barrier', 'speeds up a chemical reaction by reducing activation energy barrier'],
    ['contains 23 pairs of chromosomes', 'contains twenty-three pairs of chromosomes'],
    ['resting potential of −70 mV inside the neuron', 'resting potential of negative 70 mV inside neuron'],
    ['a mountain peak standing about 10³ metres above sea level', 'a mountain peak standing about 1000 metres above sea level'],
    ['document signed on July 4, 1776 in Philadelphia', 'document signed on July 4th, 1776 in Philadelphia'],
    ['strong tissue connecting muscles to bones', 'strong tissue connecting bones to muscles'],
    ['insulin lowers blood sugar and glucagon raises it', 'glucagon raises blood sugar and insulin lowers it'],
    ['a triangle whose sides measure 3, 4 and 5', 'a triangle whose sides measure 5, 4 and 3'],
    ['the probability of heads is 1/2 on every fair coin toss', 'the probability of heads is one half on every fair coin toss'],
    ['a plague that killed about one-third of the population of Europe', 'a plague that killed about a third of the population of Europe'],
    ['compromise that counted a slave as three-fifths of a person', 'compromise that counted a slave as 3/5 of a person'],
    ['the phenotypic ratio of a monohybrid cross is 3:1', 'the phenotypic ratio of a monohybrid cross is 3 to 1'],
    ['normal blood pressure for a healthy adult is 120/80', 'normal blood pressure for a healthy adult is 120 over 80'],
    ['blood vessels that carry blood away from the heart to the body', 'blood vessels that carry blood to the body from the heart'],
    ['budget deficit, when government spending is greater than tax revenue', 'budget deficit, when tax revenue is less than government spending'],
    ['one carbon atom bonded to four hydrogen atoms', 'four hydrogen atoms bonded to one carbon atom'],
    ['demand rises when the price falls in a normal market', 'when the price falls, demand rises in a normal market'],
    ['value of exports is greater than the value of imports for a country', 'value of imports is less than the value of exports for a country'],
    ['a molecule containing at least two atoms bonded together', 'a molecule containing two or more atoms bonded together'],
    ['the smallest structural and functional unit of living organisms', 'the most basic structural and functional unit of living organisms'],
    ['neuron that carries signals away from the central nervous system to muscles', 'neuron that carries signals from the central nervous system toward muscles'],
    ['protection from a disease through vaccination or previous exposure', 'immunity to a disease through vaccination or previous exposure'],
    ['the square root of −1 written as imaginary unit i', 'the square root of negative one written as imaginary unit i'],
    ['a factor that can affect the rate of a chemical reaction', 'a factor that can effect the rate of a chemical reaction'],
    ['a non-polar covalent bond where electrons are shared equally', 'non polar covalent bond where electrons are shared equally'],
  ])('still accepts a definition reordered or reworded without changing it: %s', (expected, right) => {
    expect(matchTypedAnswer(expected, right, 'definition').correct).toBe(true);
  });

  it('gives no marks for three definitions with an opposite or a wrong number', () => {
    const deck = (
      [
        ['Endothermic reaction', 'A reaction that absorbs heat energy from the surroundings.'],
        ['Exothermic reaction', 'A reaction that releases heat energy to the environment.'],
        ['Human karyotype', 'A set of 23 pairs of chromosomes in the nucleus.'],
      ] as const
    ).map(([term, definition], i): StudyCard => ({ id: `card_${String(i).padStart(16, '0')}`, kind: 'definition', term, definition, context: definition, line: i + 1 }));
    const config: TestConfig = { count: 3, types: ['written'], answerWith: 'definition' };
    const grade = (answers: Record<string, string>) =>
      gradeTest(deck, config, 'opposites', Object.fromEntries(buildTest(deck, config, 'opposites').questions.map((q) => [q.id, answers[(q as { prompt: string }).prompt] as string]))).correct;
    expect(grade({
      'Endothermic reaction': 'A reaction that releases heat energy from the surroundings.',
      'Exothermic reaction': 'A reaction that absorbs heat energy to the environment.',
      'Human karyotype': 'A set of 46 pairs of chromosomes in the nucleus.',
    })).toBe(0);
    expect(grade({
      'Endothermic reaction': 'reaction that absorbs heat energy from surroundings',
      'Exothermic reaction': 'a reaction that releases heat energy to the enviroment',
      'Human karyotype': 'set of 23 pairs of chromosomes in nucleus',
    })).toBe(3);
  });

  it('grades a contradictory written definition wrong through practice-test grading', () => {
    const deck: StudyCard[] = [
      {
        id: 'vaso000000000001',
        kind: 'definition',
        term: 'Vasoconstrictor',
        definition: 'Increases blood pressure by constricting blood vessels.',
        context: 'Vasoconstrictor — Increases blood pressure by constricting blood vessels.',
        line: 1,
      },
      {
        id: 'filler0000000001',
        kind: 'definition',
        term: 'Diuretic',
        definition: 'Increases urine production by acting on the kidneys.',
        context: 'Diuretic — Increases urine production by acting on the kidneys.',
        line: 2,
      },
    ];
    const config: TestConfig = { count: 2, types: ['written'], answerWith: 'definition' };
    const paper = buildTest(deck, config, 'polarity');
    const target = paper.questions.find((q) => q.type === 'written' && q.prompt === 'Vasoconstrictor');
    expect(target).toBeDefined();
    const wrong = gradeTest(deck, config, 'polarity', {
      [target!.id]: 'Decreases blood pressure by constricting blood vessels.',
    });
    expect(wrong.results.find((r) => r.id === target!.id)).toMatchObject({ correct: false, close: false });
    const right = gradeTest(deck, config, 'polarity', {
      [target!.id]: 'Increases blood pressure by constricting blood vessels.',
    });
    expect(right.results.find((r) => r.id === target!.id)).toMatchObject({ correct: true, close: false });
  });
});

describe('learn mode', () => {
  it('starts with multiple choice for new cards and is deterministic per seed', () => {
    const round = learnRound(cards, { mastery: {} }, 'r1');
    expect(round.done).toBe(false);
    expect(round.questions.length).toBeGreaterThan(0);
    expect(round.questions.length).toBeLessThanOrEqual(7);
    expect(round.questions.every((q) => q.type === 'choice')).toBe(true);
    expect(learnRound(cards, { mastery: {} }, 'r1')).toEqual(round);
    expect(JSON.stringify(round)).not.toMatch(/"term"|"answer"|"expected"/);
  });

  it('moves a card from new to mastered: choice, then two written recalls', () => {
    const card = cards[0] as StudyCard;
    let state = { mastery: {} as Record<string, 0 | 1 | 2 | 3> };
    const choice = checkLearnAnswer(cards, state, card.id, 'choice', card.term);
    expect(choice?.correct).toBe(true);
    state = choice!.state;
    expect(state.mastery[card.id]).toBe(1);
    state = checkLearnAnswer(cards, state, card.id, 'written', card.term)!.state;
    expect(state.mastery[card.id]).toBe(2);
    state = checkLearnAnswer(cards, state, card.id, 'written', card.term)!.state;
    expect(state.mastery[card.id]).toBe(3);
    // A miss drops one level, never below recognised.
    const miss = checkLearnAnswer(cards, state, card.id, 'written', 'nope')!;
    expect(miss.correct).toBe(false);
    expect(miss.expected).toBe(card.term);
    expect(miss.state.mastery[card.id]).toBe(2);
  });

  it('asks image occlusion cards for their label, so they can be mastered by typing (#286)', () => {
    const occluded = (n: number, label: string): StudyCard => ({
      id: `card_occ${n}`.padEnd(21, '0'),
      kind: 'definition',
      term: `![Hidden label](media:abcdef12#box=0.${n},0.1,0.1,0.1)`,
      definition: label,
      context: '',
      line: n
    });
    const deck = [occluded(1, 'Mitochondria'), occluded(2, 'Nucleus'), occluded(3, 'Ribosome')];
    const card = deck[0] as StudyCard;
    const round = learnRound(deck, { mastery: { [card.id]: 1 } }, 'occ');
    const written = round.questions.find((q) => q.cardId === card.id);
    expect(written).toMatchObject({ type: 'written', prompt: card.term });
    const check = checkLearnAnswer(deck, { mastery: { [card.id]: 1 } }, card.id, 'written', 'mitochondria')!;
    expect(check).toMatchObject({ correct: true, expected: 'Mitochondria' });
    expect(check.state.mastery[card.id]).toBe(2);
    const fresh = learnRound(deck, { mastery: {} }, 'occ').questions.find((q) => q.cardId === card.id);
    expect(fresh).toMatchObject({ type: 'choice', prompt: card.term });
    expect(fresh?.type === 'choice' && fresh.options).toContain('Mitochondria');

    const config: TestConfig = { count: 3, types: ['written'], answerWith: 'term' };
    const paper = buildTest(deck, config, 'occ');
    expect(paper.questions.every((q) => q.type === 'written' && q.answerSide === 'definition')).toBe(true);
    expect(gradeTest(deck, config, 'occ', perfectAnswers(paper, deck)).correct).toBe(3);
  });

  it('grades diagram labels strictly and keeps symbol terms asked as terms (#286)', () => {
    const label = (n: number, definition: string, term = `![Hidden label](media:abcdef12#box=0.${n},0.1,0.1,0.1)`): StudyCard => ({
      id: `card_lbl${n}`.padEnd(21, '0'),
      kind: 'definition',
      term,
      definition,
      context: '',
      line: n
    });
    const deck = [label(1, 'Cervical vertebra C1'), label(2, 'Cervical vertebra C7'), label(3, 'Sacrum')];
    const c1 = deck[0] as StudyCard;
    expect(checkLearnAnswer(deck, { mastery: { [c1.id]: 1 } }, c1.id, 'written', 'Cervical vertebra C2')?.correct).toBe(false);
    expect(checkLearnAnswer(deck, { mastery: { [c1.id]: 1 } }, c1.id, 'written', 'cervical vertebra c1')?.correct).toBe(true);
    const config: TestConfig = { count: 3, types: ['written'], answerWith: 'term' };
    const paper = buildTest(deck, config, 'lbl');
    const q = paper.questions.find((question) => question.type === 'written' && question.prompt === c1.term)!;
    expect(gradeTest(deck, config, 'lbl', { [q.id]: 'Cervical vertebra C2' }).results.find((r) => r.id === q.id)?.correct).toBe(false);

    // A symbol has no letters but is typeable; it is not an image card.
    const symbols = [label(4, 'Addition', '+'), label(5, 'Subtraction', '-'), label(6, 'Product', '×')];
    const round = learnRound(symbols, { mastery: Object.fromEntries(symbols.map((c) => [c.id, 1 as const])) }, 'sym');
    expect(round.questions.find((question) => question.cardId === symbols[0]!.id)).toMatchObject({ type: 'written', prompt: 'Addition' });
  });

  it('records "I was right" as correct and finishes when every card is mastered', () => {
    const card = cards[0] as StudyCard;
    const override = checkLearnAnswer(cards, { mastery: { [card.id]: 1 } }, card.id, 'written', 'my wording', true);
    expect(override?.correct).toBe(true);
    const all = Object.fromEntries(cards.map((c) => [c.id, 3 as const]));
    expect(learnRound(cards, { mastery: all }, 'done')).toMatchObject({ done: true, questions: [] });
    expect(checkLearnAnswer(cards, { mastery: {} }, 'card_0000000000000000', 'written', 'x')).toBeNull();
  });

  it('does not credit a near-identical term from another card', () => {
    const near = [
      { id: 'card_0000000000000011', kind: 'definition' as const, term: 'Alpha', definition: 'First.', context: '', line: 1 },
      { id: 'card_0000000000000012', kind: 'definition' as const, term: 'Alphb', definition: 'Second.', context: '', line: 2 },
    ];
    const miss = checkLearnAnswer(near, { mastery: {} }, near[0]!.id, 'written', 'Alphb');
    expect(miss?.correct).toBe(false);
    expect(miss?.state.mastery[near[0]!.id]).toBe(0);
  });
});

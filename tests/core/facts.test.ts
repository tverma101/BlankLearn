import { describe, expect, it } from 'vitest';
import { addedCardId, applyCardEdits, CLOZE_GAP, droppedEditCounts, extractCardFacts, extractCards, MAX_CARDS } from '../../src/core/facts';
import { cardId } from '../../src/core/card-id';
import { FEEDBACK_MARKDOWN as SAMPLE_MARKDOWN } from '../fixtures/feedbackNotes';

describe('extractCards', () => {
  it('is deterministic: same notes, same cards, same order and ids', () => {
    const a = extractCards(SAMPLE_MARKDOWN);
    const b = extractCards(SAMPLE_MARKDOWN);
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(5);
    expect(new Set(a.map((c) => c.id)).size).toBe(a.length);
    for (const card of a) expect(card.id).toMatch(/^card_[0-9a-f]{16}$/);
  });

  it('counts cards past MAX_CARDS without keeping them, and never counts a duplicate twice', () => {
    const lines = Array.from({ length: MAX_CARDS + 25 }, (_v, i) => `- **Topic${i}**: explanation number ${i} for lesson ${i}.`);
    lines.push(lines[0]!);
    const facts = extractCardFacts(lines.join('\n'));
    expect(facts.cards).toHaveLength(MAX_CARDS);
    expect(facts.totalCards).toBe(MAX_CARDS + 25);
    expect(extractCardFacts(SAMPLE_MARKDOWN).totalCards).toBe(extractCards(SAMPLE_MARKDOWN).length);
  });

  it('counts a glossary block past MAX_CARDS the same as before the cap', () => {
    // Past the cap a glossary block keeps no records; it must still not fall
    // through to sentence cards the uncapped notes never produce.
    const glossaryBlock = [
      'Alpha: the first letter of the greek alphabet',
      'Beta: the second letter of the greek alphabet',
      'Plants use **sunlight** to make food in their leaves every day.'
    ].join('\n');
    const own = extractCards(glossaryBlock).length;
    const pad = Array.from({ length: MAX_CARDS }, (_v, i) => `- **Topic${i}**: explanation number ${i} for lesson ${i}.`);
    expect(extractCardFacts([...pad, '', glossaryBlock].join('\n')).totalCards).toBe(MAX_CARDS + own);
  });

  it('turns "**Term** means X" into a definition card', () => {
    const cards = extractCards('- **Exergonic** means energy is released.\n- **Endergonic** means energy enters the process.');
    expect(cards.map((c) => [c.kind, c.term, c.definition])).toEqual([
      ['definition', 'Exergonic', 'energy is released'],
      ['definition', 'Endergonic', 'energy enters the process']
    ]);
    expect(cards[0]?.line).toBe(1);
    expect(cards[1]?.line).toBe(2);
  });

  it('reads "Term: definition" list items and two-column tables', () => {
    const cards = extractCards(
      ['- Mitosis: division into two identical cells', '', '| Term | Meaning |', '|---|---|', '| Osmosis | water moving across a membrane |'].join('\n')
    );
    expect(cards.map((c) => [c.term, c.definition])).toEqual([
      ['Mitosis', 'division into two identical cells'],
      ['Osmosis', 'water moving across a membrane']
    ]);
  });

  it('reads plain "Term: definition" lines, together or a blank line apart', () => {
    const expected = [
      ['Mitochondria', 'makes ATP', 1],
      ['Ribosome', 'builds proteins', 2],
    ];
    const cardsOf = (notes: string) => extractCards(notes).map((c) => [c.term, c.definition, c.line]);
    expect(cardsOf('Mitochondria: makes ATP\nRibosome: builds proteins')).toEqual(expected);
    expect(cardsOf('Mitochondria: makes ATP\r\nRibosome: builds proteins')).toEqual(expected);
    expect(cardsOf('Mitochondria: makes ATP\n\nRibosome: builds proteins')).toEqual([expected[0], ['Ribosome', 'builds proteins', 3]]);
  });

  it('reads "Term - definition" and tab-separated lines, the way Quizlet exports them', () => {
    const expected = [
      ['Mitochondria', 'makes ATP', 1],
      ['Ribosome', 'builds proteins', 2],
    ];
    const cardsOf = (notes: string) => extractCards(notes).map((c) => [c.term, c.definition, c.line]);
    expect(cardsOf('Mitochondria - makes ATP\nRibosome - builds proteins')).toEqual(expected);
    expect(cardsOf('Mitochondria – makes ATP\nRibosome — builds proteins')).toEqual(expected);
    expect(cardsOf('Mitochondria\tmakes ATP\nRibosome\tbuilds proteins')).toEqual(expected);
    // A colon still needs a space after it: clock times are not cards.
    expect(cardsOf('- Lecture 10:30 in hall B\n- Lab 14:00 in room 2')).toEqual([]);
    expect(cardsOf('- Ratio 3:4 of parts\n- Scale 1:50 drawing')).toEqual([]);
  });

  it('keeps colons in ordinary writing, scripts and labels out of cards', () => {
    for (const notes of [
      'Mitochondria: makes ATP',
      'There is one rule: never mix acids.\n\nThen we left.',
      'We packed two things, as the list says: gloves.\nThen we left.',
      'Romeo: thy word\nJuliet: what man\nRomeo: by a name',
      'Date: Monday\nPlace: room four',
    ]) {
      expect(extractCards(notes), notes).toEqual([]);
    }
  });

  it('keeps a singular -s noun inside a multi-word subject', () => {
    const notes = [
      'The Golgi apparatus modifies and packages proteins for secretion.',
      'The apparatus regulates temperature.',
      'The nucleus stores genetic material.',
      'The analysis reveals a pattern.',
      'The glass refracts light.',
      'Neurons transmit electrical signals.',
      'The sodium pump moves ions.',
    ].join('\n\n');
    expect(extractCards(notes).map((c) => [c.term, c.definition])).toEqual([
      ['Golgi apparatus', 'modifies and packages proteins for secretion'],
      ['apparatus', 'regulates temperature'],
      ['nucleus', 'stores genetic material'],
      ['analysis', 'reveals a pattern'],
      ['glass', 'refracts light'],
      ['Neurons', 'transmit electrical signals'],
      ['sodium pump', 'moves ions'],
    ]);
  });

  it('turns a noun phrase and its predicate into a fact card', () => {
    const cards = extractCards(
      [
        'Glycolysis splits glucose into two pyruvate molecules.',
        'A buffer resists pH change when small amounts of acid or base are added.',
        'The derivative of a function measures its instantaneous rate of change.',
        'Regular -ar verbs take a set of endings in the preterite.',
        'Neurotransmitters cross the synaptic cleft and bind receptors.',
      ].join('\n\n'),
    );
    expect(cards.map((c) => [c.term, c.definition])).toEqual([
      ['Glycolysis', 'splits glucose into two pyruvate molecules'],
      ['buffer', 'resists pH change when small amounts of acid or base are added'],
      ['derivative of a function', 'measures its instantaneous rate of change'],
      ['Regular -ar verbs', 'take a set of endings in the preterite'],
      ['Neurotransmitters', 'cross the synaptic cleft and bind receptors'],
    ]);
  });

  it('splits a linking verb inside a dependant clause at the real subject', () => {
    const notes = [
      'Fermentation regenerates NAD+ when oxygen is unavailable, allowing glycolysis to continue.',
      'Respiration releases energy when oxygen is available, allowing cells to divide.',
      'Enzymes lower activation energy when a substrate is present, allowing reactions to proceed.',
    ].join('\n\n');
    expect(extractCards(notes).map((c) => [c.term, c.definition])).toEqual([
      ['Fermentation', 'regenerates NAD+ when oxygen is unavailable, allowing glycolysis to continue'],
      ['Respiration', 'releases energy when oxygen is available, allowing cells to divide'],
      ['Enzymes', 'lower activation energy when a substrate is present, allowing reactions to proceed'],
    ]);
    // A relative clause before the cue is a clause-shaped term too; no card is
    // better than a card whose "term" is half a sentence.
    expect(extractCards('The enzyme that is encoded by this gene catalyzes the reaction.')).toEqual([]);
  });

  it('keeps narrative prose and examples out of sentence-form facts', () => {
    const notes = [
      'The Third Estate declared itself the National Assembly in 1789.',
      'The class worked through the examples slowly.',
      'The sample was left overnight before the reading was recorded.',
      'The diagram showed three cells and two arrows.',
      'For example, a muscle cell converts glycogen to lactate during sprinting.',
    ].join('\n\n');
    expect(extractCards(notes).map((card) => card.term)).toEqual(['Third Estate']);
  });

  it('ends a definition before a sentence that starts with a number, and keeps the card id', () => {
    const notes = 'Osmosis is the movement of water. 2 ATP molecules are used in the process.';
    const cards = extractCards(notes);
    expect(cards.map((card) => [card.term, card.definition])).toEqual([['Osmosis', 'the movement of water']]);
    // The id of the full text, which saved stars, reviews and edits point at.
    expect(cards[0]?.id).toBe(cardId('definition', 'Osmosis', 'the movement of water. 2 ATP molecules are used in the process'));
    expect(applyCardEdits(cards, { deleted: [cards[0]!.id] })).toEqual([]);
  });

  it('keeps the full text when a shorter one would repeat another card', () => {
    const glued = 'the movement of water. 2 ATP molecules are used in the process';
    const notes = 'Osmosis is the movement of water. 2 ATP molecules are used in the process.';
    expect(extractCards(`${notes}\n\n**Water flow**: the movement of water`).map((card) => card.definition)).toEqual([glued, 'the movement of water']);
    expect(extractCardFacts(notes, undefined, ['The movement of water']).cards.map((card) => card.definition)).toEqual([glued]);
  });

  it('keeps a sentence whole after an abbreviation before a number', () => {
    for (const [term, definition] of [
      ['Homeostasis', 'the steady state of a body at approx. 37 degrees Celsius.'],
      ['Magna Carta', 'charter signed by King John, c. 1215 at Runnymede.'],
      ['Hastings', 'battle won by William on Oct. 14, 1066.'],
      ['Moonlight Sonata', 'piano work, Op. 27 No. 2, by Beethoven.'],
      ['Enzyme', 'protein catalyst, see ch. 3 for details.']
    ]) {
      const [card, ...rest] = extractCards(`**${term}**: ${definition}`);
      expect([card?.term, card?.definition.replace(/\.$/, ''), rest]).toEqual([term, definition?.replace(/\.$/, ''), []]);
    }
    expect(extractCards('Symphony No. 9 is the last symphony Beethoven completed.')[0]?.term).toBe('Symphony No. 9');
    expect(extractCards('Photosynthesis is the process (Fig. 3) that turns light into sugar.')[0]?.definition).toContain('turns light into sugar');
  });

  it('keeps a term that opens with a bracket', () => {
    expect(extractCards('(R)-ibuprofen is the inactive form of the drug.')[0]?.term).toBe('(R)-ibuprofen');
  });

  it('hides a bold key term in its sentence for cloze cards', () => {
    const [card] = extractCards('Glycolysis splits glucose in half and makes about **2 ATP** in the cytoplasm.');
    expect(card?.kind).toBe('cloze');
    expect(card?.term).toBe('2 ATP');
    expect(card?.definition).toContain(CLOZE_GAP);
    expect(card?.definition).not.toContain('2 ATP');
  });

  it('never takes cards from code, math blocks, headings or front matter', () => {
    const notes = [
      '---',
      'title: **Secret** means hidden value',
      '---',
      '# **Heading** means nothing here',
      '```',
      '**Code** means this is code',
      '```',
      '$$',
      '**Math** means x',
      '$$',
      '**Real** means a card from prose.'
    ].join('\n');
    expect(extractCards(notes).map((c) => c.term)).toEqual(['Real']);
  });

  it('keeps the inferred-term cap but accepts an explicit card term of any importable length', () => {
    const term =
      'Sodium-potassium adenosine triphosphatase membrane transport pump';
    const definition = 'Moves sodium out; moves potassium in, and uses ATP.';
    expect(extractCards(`- **${term}**: ${definition}`)).toMatchObject([
      { kind: 'definition', term, definition },
    ]);
    // The same shape inferred from prose is still outside the confidence cap.
    expect(extractCards(`The ${term} moves ions.`)).toEqual([]);
    // A linking-verb sentence is prose, not an explicit card-list entry.
    expect(extractCards(`- **${term}** means ions move.`)).toEqual([]);
    expect(extractCards(`- **${'x'.repeat(1_001)}**: definition`)).toEqual([]);
    const huge = 'L'.repeat(800);
    expect(extractCards(`- **${huge}**: ${'D'.repeat(900)}`)).toMatchObject([
      { kind: 'definition', term: huge, definition: 'D'.repeat(900) },
    ]);
  });

  it('round-trips an explicit card whose term or definition contains protected Markdown', () => {
    const pairs = [
      { term: '$x^2$', definition: 'The square of x.' },
      { term: 'xⁿ', definition: 'x raised to the power n.' },
      { term: '`ATP`', definition: 'The energy currency of the cell.' },
      { term: 'Chemiosmosis', definition: 'Uses the molecule `ATP` to carry energy.' },
      { term: '[mitochondria](https://example.com)', definition: 'The powerhouse of the cell.' },
      { term: 'Mitochondrion', definition: 'See [the cell](https://example.com) for its role.' },
      { term: 'LinkOnly', definition: '[cell](https://example.com)' },
      { term: 'LinkAtEnd', definition: 'See [the cell](https://example.com)' },
      { term: 'CodeOnly', definition: '`ATP`' },
      { term: 'MathOnly', definition: '$x$' },
      {
        term: 'Quadratic formula',
        definition: 'The roots are given by $x = (-b \\pm \\sqrt{b^2-4ac})/2a$.',
      },
      { term: 'A and B', definition: 'This card uses &amp; in its definition.' },
      { term: 'Identity', definition: '$x = x$' },
    ];

    for (const pair of pairs) {
      expect(extractCards(`- **${pair.term}**: ${pair.definition}`)).toMatchObject([
        { kind: 'definition', term: pair.term, definition: pair.definition },
      ]);
    }
  });

  it('uses one explicit-card rule for paragraphs, flat lists and nested lists', () => {
    expect(extractCards('**ParaCode**: uses `ATP` to carry energy.')).toMatchObject([
      { term: 'ParaCode', definition: 'uses `ATP` to carry energy.' },
    ]);
    expect(extractCards('**ParaMath**: $x$')).toMatchObject([
      { term: 'ParaMath', definition: '$x$' },
    ]);
    expect(extractCards('**ParaLink**: [cell](https://example.com)')).toMatchObject([
      { term: 'ParaLink', definition: '[cell](https://example.com)' },
    ]);
    expect(
      extractCards('**ParaCode**: uses `ATP` to carry energy. Glycolysis splits glucose in half.'),
    ).toMatchObject([
      { term: 'ParaCode', definition: 'uses `ATP` to carry energy.' },
      { term: 'Glycolysis', definition: 'splits glucose in half' },
    ]);
    expect(extractCards('- **FlatLink**: see [the cell](https://example.com) for its role.')).toMatchObject([
      { term: 'FlatLink', definition: 'see [the cell](https://example.com) for its role.' },
    ]);
    expect(
      extractCards(
        ['- **OuterMath**: $x$', '  - **InnerCode**: uses `ATP` to carry energy.'].join('\n'),
      ),
    ).toMatchObject([
      { term: 'OuterMath', definition: '$x$' },
      { term: 'InnerCode', definition: 'uses `ATP` to carry energy.' },
    ]);
    expect(
      extractCards(
        ['- **OuterLink**: [cell](https://example.com)', '  - **InnerMath**: $x$'].join('\n'),
      ),
    ).toMatchObject([
      { term: 'OuterLink', definition: '[cell](https://example.com)' },
      { term: 'InnerMath', definition: '$x$' },
    ]);
  });

  it('still refuses inferred cards whose prose contains protected Markdown', () => {
    expect(extractCards('- Photosynthesis: converts $CO_2$ and water into glucose.')).toEqual([]);
    expect(extractCards('Photosynthesis converts $CO_2$ and water into glucose.')).toEqual([]);
    expect(
      extractCards('- **Photosynthesis** means converting $CO_2$ and water into glucose.'),
    ).toEqual([]);
    expect(extractCards('- **Chemiosmosis** is using `ATP` to carry energy.')).toEqual([]);
    expect(extractCards('- Chemiosmosis: uses `ATP` to carry energy.')).toEqual([]);
    expect(
      extractCards('Photosynthesis converts [light energy](https://example.com) into glucose.'),
    ).toEqual([]);
  });

  it('keeps an explicit card inside an example section while inferred content stays protected', () => {
    const notes = [
      '# Worked example: chemiosmosis',
      '',
      '- **Chemiosmosis**: Uses the molecule `ATP` to carry energy.',
      '- Photosynthesis: converts light into glucose.',
    ].join('\n');
    expect(extractCards(notes)).toMatchObject([
      { term: 'Chemiosmosis', definition: 'Uses the molecule `ATP` to carry energy.' },
    ]);
  });

  it('keeps one card per term and caps the total', () => {
    const repeated = extractCards('- **Atom** means a small unit.\n- **Atom** means something else.');
    expect(repeated).toHaveLength(1);
    const many = Array.from({ length: MAX_CARDS + 20 }, (_v, i) => `- **Term${i}x** means definition number ${i}.`).join('\n');
    expect(extractCards(many)).toHaveLength(MAX_CARDS);
  });

  it('returns no cards for notes without facts', () => {
    expect(extractCards('just some words without any structure at all')).toEqual([]);
  });

  it('never takes cards from worked examples or example sentences', () => {
    const notes = [
      '# Study guide',
      '',
      '- **Osmosis** is the diffusion of water.',
      '',
      'For example, **sodium ions** move outward while **potassium ions** move inward.',
      '',
      'For instance, glycolysis is the first step of respiration.',
      '',
      'Active transport uses carriers such as **channel proteins**.',
      '',
      '## Worked example: the pump',
      '',
      'The pump hydrolyses **ATP** to move ions.',
      '',
      '## Key terms',
      '',
      '- **Entropy** is total disorder.',
    ].join('\n');

    expect(extractCards(notes).map((card) => card.term)).toEqual(['Osmosis', 'Entropy']);
    expect(extractCards('For example, **mitochondria** make **ATP** in cells.')).toEqual([]);
  });

  it('keeps the non-example sentence of a paragraph that also contains an example', () => {
    const notes =
      '- **Osmosis** is water movement. For example, **cells** swell in pure water.';
    expect(extractCards(notes).map((card) => card.term)).toEqual(['Osmosis']);
  });

  it('never takes cards from front matter, code, math, links, entities or raw HTML', () => {
    const notes = [
      '---',
      'title: **Secret** means hidden value',
      '---',
      '# **Heading** means nothing here',
      '```',
      '**Code** means this is code',
      '```',
      '$$',
      '**Math** means x',
      '$$',
      '- **Entry** is about &amp; symbols.',
      '- **LinkTerm** is explained at [the site](https://example.com).',
      '- <span>**HtmlTerm** is raw HTML.</span>',
      '',
      '**Real** means a card from prose.',
    ].join('\n');

    expect(extractCards(notes).map((card) => card.term)).toEqual(['Real']);
  });

  it('does not mistake a leading horizontal rule for front matter and lose a section', () => {
    const notes = [
      '---',
      '',
      '## Terms',
      '',
      '- **Entropy** is total disorder.',
      '',
      '---',
      '',
      '## More terms',
      '',
      '- **Enthalpy** is total heat content.',
    ].join('\n');

    expect(extractCards(notes).map((card) => card.term)).toEqual(['Entropy', 'Enthalpy']);
  });

  it('keeps a prose prompt with a formula but never takes a formula definition', () => {
    expect(
      extractCards('Oxygen forms **water** ($\\text{H}_2\\text{O}$) at the end of the chain.').map(
        (card) => card.term,
      ),
    ).toEqual(['water']);
    expect(extractCards('- **Enthalpy** is the total heat content $H$.')).toEqual([]);
  });

  it('drops a card when the answer remains in another inflection in its prompt', () => {
    expect(
      extractCards('The **enzyme** binds substrates, and enzymes are reusable.'),
    ).toEqual([]);
    expect(
      extractCards('- **Enzyme** is a catalyst and enzymes speed reactions.'),
    ).toEqual([]);
    // A merely related word is not the answer. `cellular` must not hide the
    // `cell` card, just as it does not hide a cloze blank.
    expect(
      extractCards('The **cell** contains cellular machinery.').map((card) => card.term),
    ).toEqual(['cell']);
    expect(
      extractCards('- **Cell** is the basic unit and cellular organization follows.').map(
        (card) => card.term,
      ),
    ).toEqual(['Cell']);
  });

  it('splits a plural subject before a bare-object predicate', () => {
    expect(
      extractCards('Neurons transmit electrical signals along axons.').map((card) => [
        card.term,
        card.definition,
      ]),
    ).toEqual([['Neurons', 'transmit electrical signals along axons']]);
  });

  it('keeps the first clause only and never leaves a coordinator in the term', () => {
    expect(
      extractCards('The vacuole stores water, and the chloroplast captures light.').map((card) => [
        card.term,
        card.definition,
      ]),
    ).toEqual([['vacuole', 'stores water']]);
    expect(
      extractCards('The cell membrane exports sodium ions, and the pump imports potassium.').map(
        (card) => [card.term, card.definition],
      ),
    ).toEqual([['cell membrane', 'exports sodium ions']]);
    expect(
      extractCards('Enzymes lower activation energy, so reactions proceed faster.').map((card) => [
        card.term,
        card.definition,
      ]),
    ).toEqual([['Enzymes', 'lower activation energy']]);
    // A split at the second clause's plural head would create the fragment
    // term `Mitochondria produce ATP, and`; no card is better than that.
    expect(extractCards('Mitochondria produce ATP, and chloroplasts capture sunlight.')).toEqual([]);
  });

  it('does not split a foreign sentence at an apostrophe token', () => {
    expect(extractCards('L’entropie mesure le nombre d’états accessibles.')).toEqual([]);
  });

  it('rejects pointer predicates instead of turning them into definitions', () => {
    const pointers = [
      'Anaerobic regeneration is discussed in a footnote.',
      'The citric acid cycle is mentioned in the summary.',
      'This enzyme is described in Chapter 4.',
      'The pathway is covered in the next section.',
      'The reaction is shown in Figure 2.',
      'The term is defined in the glossary.',
      'When light is available, photosynthesis is discussed in Chapter 2.',
      'After the reaction is complete, photosynthesis is discussed in Section 3.',
      'Because light is available, the pathway is covered in the next section.',
    ];
    for (const sentence of pointers) {
      expect(extractCards(sentence), sentence).toEqual([]);
    }
    // An author-supplied explicit card is not an inferred definition and keeps
    // its text even when it points elsewhere.
    expect(
      extractCards('- **Anaerobic regeneration**: discussed in a footnote.').map((card) => [
        card.term,
        card.definition,
      ]),
    ).toEqual([['Anaerobic regeneration', 'discussed in a footnote.']]);
    // "Covered in" and "described by" are ordinary descriptive predicates here,
    // not pointers to another part of the document.
    expect(extractCards('The membrane is covered in proteins.').map((card) => card.term)).toEqual([
      'membrane',
    ]);
    expect(
      extractCards('The enzyme is described by a two-step mechanism.').map((card) => card.term),
    ).toEqual(['enzyme']);
    // A genuine definition that also points elsewhere keeps its card; the
    // pointer clause does not turn the whole sentence into navigation.
    expect(
      extractCards(
        'Photosynthesis is defined as the conversion of light, and is discussed in Chapter 2.',
      ).map((card) => [card.term, card.definition]),
    ).toEqual([['Photosynthesis', 'the conversion of light']]);
  });

  it('does not infer a card whose text contains placeholder-shaped literals (#372)', () => {
    const cards = extractCards('The sentence contains ⟦BL000001⟧ as literal text. Cells use **energy** to live.');
    expect(cards.map((card) => [card.term, card.definition])).toEqual([
      ['energy', 'Cells use \\_\\_\\_\\_ to live.'],
    ]);
  });

  it('splits a proved finite verb before its prepositional complement', () => {
    expect(extractCards('The reaction depends on temperature.').map((card) => [card.term, card.definition])).toEqual([
      ['reaction', 'depends on temperature'],
    ]);
    expect(extractCards('The buffer resists at high pH.').map((card) => [card.term, card.definition])).toEqual([
      ['buffer', 'resists at high pH'],
    ]);
  });

  it('keeps a verb-like compound noun head with its linking-verb predicate', () => {
    const cases = [
      ['The pressure increase is gradual.', 'pressure increase', 'is gradual'],
      ['The membrane transport is active.', 'membrane transport', 'is active'],
      ['The energy release is rapid.', 'energy release', 'is rapid'],
      ['The end result is clear.', 'end result', 'is clear'],
      ['The net change is small.', 'net change', 'is small'],
      ['The test result is negative.', 'test result', 'is negative'],
      ['The cell form is stable.', 'cell form', 'is stable'],
      ['The blood flow increase is normal.', 'blood flow increase', 'is normal'],
    ] as const;
    for (const [sentence, term, definition] of cases) {
      expect(extractCards(sentence).map((card) => [card.term, card.definition]), sentence).toEqual([[term, definition]]);
    }
  });

  it('does not treat a relative or subordinate boundary as predicate evidence', () => {
    for (const sentence of [
      'The energy release that occurs in cells is rapid.',
      'The energy release the cells produce is rapid.',
      'The energy release cells produce is rapid.',
      'The pressure increase, when exercising, is normal.',
      'The proteins in biological membranes that regulate transport are important.',
    ]) {
      expect(extractCards(sentence), sentence).toEqual([]);
    }
  });

  it('keeps a subject prepositional phrase with its real predicate', () => {
    const cases = [
      ['The membranes of cells regulate transport.', 'membranes of cells', 'regulate transport'],
      ['The membranes of muscle cells regulate transport.', 'membranes of muscle cells', 'regulate transport'],
      ['The proteins in membranes transmit signals.', 'proteins in membranes', 'transmit signals'],
      ['The proteins in the membranes transmit signals.', 'proteins in the membranes', 'transmit signals'],
      ['The proteins in biological membranes transmit signals.', 'proteins in biological membranes', 'transmit signals'],
      ['The membrane of cells stores energy.', 'membrane of cells', 'stores energy'],
    ] as const;
    for (const [sentence, term, definition] of cases) {
      const extracted = extractCards(sentence).map((card) => [card.term, card.definition]);
      expect(extracted, sentence).toEqual([[term, definition]]);
      expect(extracted[0]?.[0]).not.toMatch(/\s(?:of|in)$/u);
    }
    expect(extractCards('The protein in membranes transmit signals.')).toEqual([]);
    expect(extractCards('The protein in the membranes transmit signals.')).toEqual([]);
  });

  it('keeps a coordinated compound subject complete before its predicate', () => {
    expect(
      extractCards('The membrane transport and storage system moves ions.').map((card) => [
        card.term,
        card.definition,
      ]),
    ).toEqual([['membrane transport and storage system', 'moves ions']]);
  });

  it('keeps complete multiword law names as terms (#371)', () => {
    const notes = [
      'The second law of thermodynamics states that entropy increases in an isolated system.',
      "Newton's laws of motion describe how forces change objects.",
      'The first law of thermodynamics states that energy is conserved.',
      "Le Chatelier's principle predicts how equilibrium responds to stress.",
    ].join('\n');
    expect(extractCards(notes).map((card) => card.term)).toEqual([
      'second law of thermodynamics',
      "Newton's laws of motion",
      'first law of thermodynamics',
      "Le Chatelier's principle",
    ]);
  });

  it('strips bold markers from table terms so they study and pair cleanly (#374)', () => {
    const notes = [
      '| Term | Meaning |',
      '| --- | --- |',
      '| **Chlorophyll** | Green pigment |',
      '| **Glucose** | Sugar energy |',
      '| **Stomata** | Leaf pores |',
    ].join('\n');
    expect(extractCards(notes).map((card) => card.term)).toEqual(['Chlorophyll', 'Glucose', 'Stomata']);

    const literal = [
      '| Term | Meaning |',
      '| --- | --- |',
      '| x ** y | Multiplication written with asterisks |',
      '| \\*\\*escaped\\*\\* | Escaped marker text |',
    ].join('\n');
    expect(extractCards(literal).map((card) => card.term)).toEqual(['x ** y', '\\*\\*escaped\\*\\*']);
  });

  it('skips an Example table column but keeps an ordinary two-column table', () => {
    const notes = [
      '| Process | Example |',
      '| --- | --- |',
      '| Osmosis | Water crosses a membrane. |',
      '| Diffusion | Dye spreads through water. |',
      '',
      '| Term | Meaning |',
      '| --- | --- |',
      '| ATP | cellular energy currency |',
    ].join('\n');

    expect(extractCards(notes).map((card) => [card.term, card.definition])).toEqual([
      ['ATP', 'cellular energy currency'],
    ]);
  });
});

describe('applyCardEdits', () => {
  const cards = extractCards(SAMPLE_MARKDOWN);
  const [a, b] = cards as [(typeof cards)[0], (typeof cards)[0]];

  it('returns the cards unchanged without edits', () => {
    expect(applyCardEdits(cards, undefined)).toEqual(cards);
    expect(applyCardEdits(cards, {})).toEqual(cards);
  });

  it('changes text but keeps the id, so progress follows the card', () => {
    const out = applyCardEdits(cards, { changed: { [a.id]: { term: 'New term', definition: 'New definition' } } });
    expect(out[0]).toMatchObject({ id: a.id, term: 'New term', definition: 'New definition', line: a.line });
    expect(out).toHaveLength(cards.length);
  });

  it('drops deleted cards and appends added ones with stable ids', () => {
    const out = applyCardEdits(cards, { deleted: [b.id], added: [{ term: 'Glycolysis', definition: 'Splits glucose into pyruvate.' }] });
    expect(out.find((c) => c.id === b.id)).toBeUndefined();
    const added = out[out.length - 1]!;
    expect(added).toEqual({
      id: addedCardId('Glycolysis', 'Splits glucose into pyruvate.'),
      kind: 'definition',
      term: 'Glycolysis',
      definition: 'Splits glucose into pyruvate.',
      context: '',
      line: 0
    });
    expect(added.id).toMatch(/^card_[0-9a-f]{16}$/);
  });

  it('drops edited cards whose prompt states the answer', () => {
    const changed = applyCardEdits(cards, {
      changed: {
        [a.id]: { term: 'Osmosis', definition: 'Osmosis is water moving across a membrane' }
      }
    });
    expect(changed.find((c) => c.id === a.id)).toBeUndefined();
    expect(changed).toHaveLength(cards.length - 1);
    expect(
      applyCardEdits([], {
        added: [{ term: 'Osmosis', definition: 'Osmosis is water moving across a membrane' }]
      })
    ).toEqual([]);
  });

  it('skips an added card whose term already exists, and blank text', () => {
    const out = applyCardEdits(cards, {
      added: [
        { term: a.term.replace(/\*\*/g, '').toUpperCase(), definition: 'dup' },
        { term: '  ', definition: 'x' }
      ]
    });
    expect(out).toHaveLength(cards.length);
  });

  it('never goes past MAX_CARDS', () => {
    const added = Array.from({ length: MAX_CARDS + 5 }, (_v, i) => ({ term: `Term ${i}`, definition: `Def ${i}` }));
    expect(applyCardEdits([], { added })).toHaveLength(MAX_CARDS);
  });
});

describe('droppedEditCounts', () => {
  const cards = extractCards(SAMPLE_MARKDOWN);
  const [a, b] = cards as [(typeof cards)[0], (typeof cards)[0]];

  it('counts nothing when every edit applies, including an unchanged edit', () => {
    expect(droppedEditCounts(cards, undefined)).toEqual({ changed: 0, added: 0 });
    expect(
      droppedEditCounts(cards, {
        changed: {
          [a.id]: { term: 'New term', definition: 'New definition' },
          [b.id]: { term: b.term, definition: b.definition }
        },
        added: [{ term: 'Glycolysis', definition: 'Splits glucose into pyruvate.' }]
      })
    ).toEqual({ changed: 0, added: 0 });
  });

  it('counts a change whose prompt states its answer, and a duplicate added card', () => {
    expect(
      droppedEditCounts(cards, {
        changed: { [a.id]: { term: 'Osmosis', definition: 'Osmosis is water moving across a membrane' } },
        added: [{ term: b.term, definition: b.definition }]
      })
    ).toEqual({ changed: 1, added: 1 });
  });

  it('counts additions over the cap and a stale change to a deleted card, but not deleting an edited extracted card', () => {
    expect(
      droppedEditCounts(cards, {
        deleted: [a.id],
        changed: { [a.id]: { term: 'Ghost term', definition: 'Ghost definition' } }
      })
    ).toEqual({ changed: 0, added: 0 });
    expect(
      droppedEditCounts(cards, {
        deleted: ['card_0000000000000000'],
        changed: { card_0000000000000000: { term: 'Ghost term', definition: 'Ghost definition' } }
      })
    ).toEqual({ changed: 1, added: 0 });
    const added = Array.from({ length: MAX_CARDS + 2 }, (_v, i) => ({ term: `Term ${i}`, definition: `Def ${i}` }));
    expect(droppedEditCounts([], { added })).toEqual({ changed: 0, added: 2 });
  });
});

import { describe, expect, it } from 'vitest';
import { notesFromCards } from '../../src/client/cardIO';
import { quizToCards } from '../../src/client/studyNav';
import type { Quiz, QuizQuestion } from '../../src/client/quizzes';
import { asksQuestion, recallsDefinition } from '../../src/core/card-text';
import { applyCardEdits, extractCards, type StudyCard } from '../../src/core/facts';
import { needsChoices, withQuizAnswers } from '../../src/core/quiz-cards';
import { checkRecall } from '../../src/core/recall';
import { buildTest, checkLearnAnswer, gradeTest, learnRound, type LearnState } from '../../src/core/study';

const q = (prompt: string, choices: string[], why = '', answer = 0): QuizQuestion => ({ prompt, choices, answer, why });
const COMMENT = q('What symbol starts a single-line comment in Java?', ['//', '/*', '#', '--'], 'Double forward slashes // start a single-line comment in Java.');
const DECLARE = q('Which of the following is the correct way to declare a variable in Java?', ['int number = 10;', 'number = 10;', 'var: number = 10'], 'The type comes before the name.');
const ENTRY = q('What is the entry point of a Java application?', ['The `main` method', 'The constructor', 'The class name'], 'The JVM looks for main first.');
const KEYWORD = q('The keyword that defines a class in Java is', ['class', 'object', 'struct'], 'Every type starts with it.');
const PACKS = q('What does a package hold?', ['Classes', 'Interfaces', 'All of the above'], 'Both live in packages.', 2);
const QUESTIONS = [COMMENT, DECLARE, ENTRY, KEYWORD, PACKS];

/** The set the app saves from a quiz, read back as cards, as `/api/cards` does. */
const saved = (questions: QuizQuestion[]): StudyCard[] =>
  applyCardEdits(extractCards(notesFromCards('Java', quizToCards({ title: 'Java', questions } as Quiz))), undefined);
const plainCards = saved(QUESTIONS);
const cards = withQuizAnswers(plainCards, QUESTIONS);
const cardFor = (question: QuizQuestion, from = cards) => from.find((c) => c.term === question.prompt) as StudyCard;
const right = (question: QuizQuestion) => question.choices[question.answer] as string;
const PROMPTS = QUESTIONS.map((question) => question.prompt);

describe('cards made from a quiz', () => {
  it('get their answer, choices and why back without a change to their text or id', () => {
    expect(cards).toHaveLength(QUESTIONS.length);
    for (const question of QUESTIONS) {
      const { quiz, ...card } = cardFor(question);
      expect(quiz).toEqual({ choices: question.choices, answer: question.answer, why: question.why });
      expect(card).toEqual(cardFor(question, plainCards));
    }
  });

  it('stay the learner’s own once edited to answer something else', () => {
    const own = applyCardEdits(plainCards, { changed: { [cardFor(COMMENT).id]: { term: COMMENT.prompt, definition: 'Two slashes' } } });
    expect(cardFor(COMMENT, withQuizAnswers(own, QUESTIONS)).quiz).toBeUndefined();
  });

  it('Learn asks the question and offers the quiz’s own choices, never other questions', () => {
    for (const seed of ['a', 'b', 'c']) {
      const { questions } = learnRound(cards, { mastery: {} }, seed);
      expect(questions).toHaveLength(QUESTIONS.length);
      for (const asked of questions) {
        const from = QUESTIONS.find((question) => question.prompt === asked.prompt) as QuizQuestion;
        expect(asked.type === 'choice' && [...asked.options].sort()).toEqual([...from.choices].sort());
        if (from === PACKS) expect(asked.type === 'choice' && asked.options.at(-1)).toBe('All of the above');
      }
    }
  });

  it('Learn tells symbols apart, picked or typed', () => {
    const { id } = cardFor(COMMENT);
    const check = (type: 'choice' | 'written', response: string) => checkLearnAnswer(cards, { mastery: { [id]: 1 } }, id, type, response);
    expect(check('choice', '//')).toMatchObject({ correct: true, expected: '//', context: COMMENT.why });
    expect(check('choice', '/*')?.correct).toBe(false);
    expect(check('written', '//')).toMatchObject({ correct: true, state: { mastery: { [id]: 2 } } });
    for (const wrong of ['/*', '/', '#', '']) expect(check('written', wrong)?.correct).toBe(false);
  });

  it('Learn accepts the typed answer without its why, and never a wrong choice', () => {
    const { id } = cardFor(ENTRY);
    const check = (response: string) => checkLearnAnswer(cards, { mastery: {} }, id, 'written', response)?.correct;
    expect(check('main method')).toBe(true);
    expect(check('The constructor')).toBe(false);
    expect(check(ENTRY.prompt)).toBe(false);
  });

  it('Learn keeps the choices for a question that means nothing without them, up to mastered', () => {
    expect(QUESTIONS.filter((question) => needsChoices(cardFor(question)))).toEqual([DECLARE, PACKS]);
    const { id } = cardFor(DECLARE);
    let state: LearnState = { mastery: {} };
    for (const level of [1, 2, 3]) {
      const asked = learnRound([cardFor(DECLARE)], state, 's').questions[0];
      expect(asked?.type).toBe('choice');
      state = checkLearnAnswer(cards, state, id, 'choice', right(DECLARE))?.state ?? state;
      expect(state.mastery[id]).toBe(level);
    }
  });

  it('a test asks every question the right way round, whatever side was picked', () => {
    for (const answerWith of ['term', 'definition', 'both'] as const)
      for (const types of [['written'], ['choice'], ['true-false'], ['matching'], ['written', 'choice', 'true-false', 'matching']] as const) {
        const config = { count: 5, types: [...types], answerWith };
        const paper = buildTest(cards, config, 'seed');
        const answers: Record<string, string | number | boolean | number[]> = {};
        for (const asked of paper.questions) {
          for (const prompt of asked.type === 'matching' ? asked.prompts : [asked.prompt]) expect(PROMPTS).toContain(prompt);
          const shown = asked.type === 'choice' || asked.type === 'matching' ? asked.options : asked.type === 'true-false' ? [asked.shown] : [];
          for (const text of shown) expect(QUESTIONS.flatMap((question) => question.choices)).toContain(text);
          const want = (prompt: string) => right(QUESTIONS.find((question) => question.prompt === prompt) as QuizQuestion);
          if (asked.type === 'matching') {
            expect(asked.options).not.toContain('All of the above');
            answers[asked.id] = asked.prompts.map((prompt) => asked.options.indexOf(want(prompt)));
          } else if (asked.type === 'choice') answers[asked.id] = asked.options.indexOf(want(asked.prompt));
          else if (asked.type === 'true-false') answers[asked.id] = asked.shown === want(asked.prompt);
          else {
            expect([DECLARE.prompt, PACKS.prompt]).not.toContain(asked.prompt);
            answers[asked.id] = want(asked.prompt);
          }
        }
        const result = gradeTest(cards, config, 'seed', answers);
        expect(result.testId).toBe(paper.testId);
        expect(result.correct).toBe(result.total);
      }
  });

  it('recall counts the answer, not the question', () => {
    expect(checkRecall([cardFor(ENTRY)], 'It starts in the main method.').recalled).toHaveLength(1);
    expect(checkRecall([cardFor(ENTRY)], ENTRY.prompt).recalled).toHaveLength(0);
  });
});

describe('question cards without their quiz', () => {
  const card = (term: string, definition: string, kind: StudyCard['kind'] = 'definition'): StudyCard => ({ id: `card_${term}`, kind, term, definition, context: '', line: 1 });

  it('are still asked question first, and answered from other answers', () => {
    const { questions } = learnRound(plainCards, { mastery: {} }, 'seed');
    const asked = questions.find((question) => question.prompt === COMMENT.prompt);
    expect(asked?.type === 'choice' && asked.options.some((option) => PROMPTS.includes(option))).toBe(false);
  });

  it('are told from terms, phrases and cloze sentences', () => {
    expect(asksQuestion(card('What is ATP?', 'The energy currency of the cell'))).toBe(true);
    expect(asksQuestion(card('光合作用是什么？', '植物制造养分的过程'))).toBe(true);
    expect(asksQuestion(card('¿Qué hora es?', 'What time is it?'))).toBe(false);
    expect(asksQuestion(card('ATP', 'The energy currency of the cell'))).toBe(false);
    expect(asksQuestion(card('?', 'The question mark'))).toBe(false);
    expect(recallsDefinition(card('Who was he really?', 'Ask \\_\\_\\_\\_', 'cloze'))).toBe(false);
  });

  it('never put a whole question among the terms of a mixed set', () => {
    const terms = ['Osmosis', 'Diffusion', 'Mitosis', 'Meiosis'].map((term, i) => card(term, `Process number ${i} of the cell`));
    for (const seed of ['a', 'b', 'c'])
      for (const asked of learnRound([...terms, ...cards], { mastery: {} }, seed).questions)
        if (asked.type === 'choice') for (const option of asked.options) expect(PROMPTS).not.toContain(option);
  });
});

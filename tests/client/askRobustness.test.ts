/**
 * Ask AI robustness (spec: lenient provider argument shapes, per-field error
 * wording, friendly work-log rows). The browser spec
 * tests/e2e/browser/ask-ai-robustness.spec.ts drives the same behaviours
 * through the real UI; these unit tests cover the breadth across tools
 * cheaply, where the e2e covers the headline trigger end to end.
 */
import { describe, expect, it } from 'vitest';
import { TOOLS_PROMPT } from '../../src/client/ai/chat';
import { coerceToolArguments, describeIssues, findTool, prepareCall } from '../../src/client/ai/tools';
import { failureText, jobKey, toolLabel, type ActionRecord } from '../../src/client/ai/actions';
import { summarizeWork, wasRetriedLater } from '../../src/client/components/WorkLog';

const SET_ID = 'abc123d4';
const CARD_ID = 'card_0123456789abcdef';
const question = { prompt: 'Which is spelt right?', choices: ['separate', 'seperate'], answer: 0 };

describe('lenient argument shapes at every tool (prepareCall)', () => {
  const cases: Array<[string, { name: string; args: unknown }]> = [
    ['create_set cards as a JSON string', { name: 'create_set', args: { title: 'T', cards: JSON.stringify([{ term: 'a', definition: 'b' }]) } }],
    ['add_cards cards as a JSON string', { name: 'add_cards', args: { setId: SET_ID, cards: JSON.stringify([{ term: 'a', definition: 'b' }]) } }],
    [
      'create_study_packs packs string with nested quiz questions, choices and answers as strings',
      {
        name: 'create_study_packs',
        args: {
          packs: JSON.stringify([
            {
              quiz: { title: 'Q', questions: JSON.stringify([{ prompt: 'p?', choices: JSON.stringify(['a', 'b']), answer: '1' }]) },
              set: { title: 'S', cards: JSON.stringify([{ term: 'a', definition: 'b' }]) }
            }
          ])
        }
      }
    ],
    ['create_presentation slides as a JSON string', { name: 'create_presentation', args: { title: 'D', slides: JSON.stringify([{ title: 'One', points: ['x'] }]) } }],
    ['star_cards cardIds string and starred as "false"', { name: 'star_cards', args: { setId: SET_ID, cardIds: JSON.stringify([CARD_ID]), starred: 'false' } }],
    ['offer_choices choices as a JSON string', { name: 'offer_choices', args: { choices: JSON.stringify([{ label: 'A' }, { label: 'B' }]) } }],
    ['merge_sets setIds as a JSON string', { name: 'merge_sets', args: { setIds: JSON.stringify(['aaaaaaaa', 'bbbbbbbb']) } }],
    ['get_weak_spots limit as a numeric string', { name: 'get_weak_spots', args: { limit: '5' } }],
    ['set_exam_plan examCapacity as a numeric string', { name: 'set_exam_plan', args: { kind: 'set', id: SET_ID, examCapacity: '10' } }],
    ['add_quiz_questions nested choices and answer strings', { name: 'add_quiz_questions', args: { quizId: 'quize2e0001', questions: JSON.stringify([{ prompt: 'p?', choices: '["a","b"]', answer: '0' }]) } }],
    ['memory with the whole arguments as one JSON string', { name: 'memory', args: JSON.stringify({ action: 'add', target: 'user', content: 'hi' }) }],
    ['get_set notes as "false"', { name: 'get_set', args: { setId: SET_ID, notes: 'false' } }]
  ];

  for (const [label, { name, args }] of cases) {
    it(`accepts ${label}`, () => {
      expect(prepareCall(name, args).ok, name).toBe(true);
    });
  }

  it('coerces nothing else and invents no fields', () => {
    expect(prepareCall('set_daily_goal', { goal: '12x' })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/goal must be a number, not a string/)
    });
    expect(prepareCall('star_cards', { setId: SET_ID, cardIds: [CARD_ID], starred: 'yes' })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/starred must be true or false, not a string/)
    });
    // A JSON-looking string stays a string where the schema says string.
    const note = prepareCall('create_note', { title: 'N', markdown: '{"a":1}' });
    expect(note.ok).toBe(true);
    if (note.ok) expect((note.input as { markdown: string }).markdown).toBe('{"a":1}');
    // A JSON object string where an array belongs is not coerced into one.
    expect(prepareCall('create_quiz', { title: 'T', questions: '{"prompt":"p?"}' })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/questions must be a JSON array of objects, not a string/)
    });
    // Missing fields are not invented, and the caller's object is not mutated.
    const schema = findTool('create_quiz')!.schema;
    const input = { title: 'Only a title', questions: JSON.stringify([question]) };
    coerceToolArguments(input, schema);
    expect(input.questions).toBe(JSON.stringify([question]));
    expect(coerceToolArguments({ title: 'Only a title' }, schema)).toEqual({ title: 'Only a title' });
  });
});

/** The model-facing wording prepareCall produces for one bad call. */
const issuesText = (name: string, args: unknown): string => {
  const tool = findTool(name)!;
  const coerced = coerceToolArguments(args, tool.schema);
  const parsed = tool.validate.safeParse(coerced);
  return parsed.success ? '' : describeIssues(parsed.error, tool.schema, coerced);
};

describe('describeIssues wording', () => {
  it('reports each field once, naming the shape to send', () => {
    expect(issuesText('create_quiz', { title: '', questions: 'nope' })).toBe(
      'title: must not be empty; questions must be a JSON array of objects, not a string'
    );
    expect(issuesText('create_quiz', {})).toBe('title: is required — send a string; questions: is required — send a JSON array of objects');
  });

  it('describes size problems plainly, without telling the model to shrink', () => {
    expect(issuesText('create_quiz', { title: 'T', questions: [] })).toBe('questions: must have at least 1 item');
    expect(
      issuesText('create_quiz', {
        title: 'T',
        questions: Array.from({ length: 101 }, (_, i) => ({ prompt: `p${i}?`, choices: ['a', 'b'], answer: 0 }))
      })
    ).toBe('questions: has too many items — at most 100');
    expect(issuesText('create_quiz', { title: 'x'.repeat(121), questions: [question] })).toBe('title: is too long — at most 120 characters');
    expect(issuesText('set_daily_goal', { goal: 9999 })).toBe('goal: must be at most 500');
  });

  it('names the allowed values for a bad enum', () => {
    expect(issuesText('move_to_folder', { kind: 'banana', id: 'notee2e0001', folderId: null })).toContain('expected one of');
  });

  // Bug (tools.ts shapePhrase): the schema node says "number" while the
  // validator wants an integer, so a float reads "must be a number, not a
  // number" instead of naming a whole number. Expected to fail until fixed:
  // prefer the validator's expected "integer" wording over the schema type.
  it('names a whole number for a float sent to an integer field', () => {
    const text = issuesText('set_daily_goal', { goal: 12.5 });
    expect(text).toContain('whole number');
    expect(text).not.toContain('not a number');
    expect(issuesText('create_quiz', { title: 'T', questions: [{ ...question, answer: 1.5 }] })).toContain('copied word for word from choices');
  });
});

const record = (patch: Partial<ActionRecord>): ActionRecord => ({
  id: 'a1',
  tool: 'create_quiz',
  summary: 'Make a quiz',
  write: false,
  state: 'failed',
  ...patch
});

describe('work log failure wording helpers', () => {
  it('labels tools in learner words', () => {
    expect(toolLabel('create_quiz')).toBe('Make a quiz');
    expect(toolLabel('some_new_tool')).toBe('Some new tool');
  });

  it('turns legacy raw validation detail into a plain sentence plus tech', () => {
    const raw = 'Invalid arguments for create_quiz: questions: Too big.';
    expect(failureText(record({ detail: raw }))).toEqual({
      message: 'The AI sent this in the wrong shape, so it did not run.',
      tech: raw
    });
    expect(failureText(record({ detail: 'The AI sent this in the wrong shape, so it was not saved.', techDetail: raw }))).toEqual({
      message: 'The AI sent this in the wrong shape, so it was not saved.',
      tech: raw
    });
    // A handler's own sentence is shown as written, with nothing collapsed.
    expect(failureText(record({ detail: 'That quiz already has 90 of 100 questions.' }))).toEqual({
      message: 'That quiz already has 90 of 100 questions.'
    });
  });

  it('reads a failure as retried only when the same tool later succeeds', () => {
    const failed = record({ id: 'a1' });
    const doneSame = record({ id: 'a2', state: 'done' });
    const doneOther = record({ id: 'a2', tool: 'create_set', state: 'done' });
    expect(wasRetriedLater([failed, doneSame], 0)).toBe(true);
    expect(wasRetriedLater([failed, doneOther], 0)).toBe(false);
    expect(wasRetriedLater([failed, record({ id: 'a3', state: 'done', undone: true })], 0)).toBe(false);
    expect(wasRetriedLater([doneSame, failed], 1)).toBe(false);
    expect(summarizeWork({ ms: 8000, actions: [failed, doneOther] })).toContain('1 failed');
    expect(summarizeWork({ ms: 8000, actions: [failed, doneSame] })).not.toContain('failed');
  });

  it('a failed call counts as retried only when a later success did the same job', () => {
    const failedCells = record({ id: 'b1', tool: 'create_set', state: 'failed', job: jobKey('{"title":"Cells","cards":"oops"}') });
    const donePlants = record({ id: 'b2', tool: 'create_set', state: 'done', job: jobKey({ title: 'Plants', cards: [] }) });
    const doneCells = record({ id: 'b3', tool: 'create_set', state: 'done', job: jobKey({ title: '  cells ', cards: [] }) });
    expect(failedCells.job).toBe('cells');
    expect(wasRetriedLater([failedCells, donePlants], 0)).toBe(false);
    expect(summarizeWork({ ms: 8000, actions: [failedCells, donePlants] })).toContain('1 failed');
    expect(wasRetriedLater([failedCells, donePlants, doneCells], 0)).toBe(true);
    // A failed call that named no job keeps the same-tool rule.
    expect(wasRetriedLater([record({ id: 'b4', tool: 'create_set', state: 'failed' }), donePlants], 0)).toBe(true);
    expect(jobKey('not json')).toBeUndefined();
  });

  it('the system prompt tells the model to resend the same content, never shrink it', () => {
    expect(TOOLS_PROMPT).toContain('resend the same content');
    expect(TOOLS_PROMPT).toContain('never shrink or drop items');
  });
});

import { describe, expect, it } from 'vitest';
import {
  createdFromMessages,
  explainerState,
  imagesFromMessages,
  mergeLedger,
  parseLedger,
  parseSummary,
  summaryBlock,
  summaryInput
} from '../../src/client/ai/compaction';
import { createdItems, parseActions } from '../../src/client/ai/actions';
import type { ChatMessage } from '../../src/client/ai/chat';

const msg = (over: Partial<ChatMessage> & Pick<ChatMessage, 'role' | 'content' | 'at'>): ChatMessage => over;

const savedSet = (at: number): ChatMessage =>
  msg({
    role: 'assistant',
    content: 'Saved.',
    at,
    actions: [
      {
        id: `a${at}`,
        tool: 'create_set',
        summary: 'Create set “Cells” with 3 cards',
        write: true,
        state: 'done',
        href: '#/set/cell123',
        created: [{ kind: 'set', id: 'cell123', title: 'Cells' }]
      }
    ]
  });

describe('the compaction ledger keeps created items exactly', () => {
  it('takes kind, id, title and link from the action record', () => {
    expect(createdFromMessages([savedSet(2)])).toEqual([{ kind: 'set', id: 'cell123', title: 'Cells', href: '#/set/cell123' }]);
  });

  it('reads older records that only carry a link and a quoted title', () => {
    const older = msg({
      role: 'assistant',
      content: 'Saved.',
      at: 2,
      actions: [{ id: 'a1', tool: 'create_note', summary: 'Create note “Mitosis notes”', write: true, state: 'done', href: '#/note/mito77' }]
    });
    expect(createdFromMessages([older])).toEqual([{ kind: 'note', id: 'mito77', title: 'Mitosis notes', href: '#/note/mito77' }]);
  });

  it('leaves out failed, cancelled and undone saves', () => {
    const mk = (state: 'failed' | 'cancelled' | 'done', undone?: boolean): ChatMessage =>
      msg({
        role: 'assistant',
        content: 'x',
        at: 2,
        actions: [{ id: 'a', tool: 'create_set', summary: 'Create set “Nope”', write: true, state, ...(undone ? { undone: true } : {}), created: [{ kind: 'set', id: 'nope1', title: 'Nope' }] }]
      });
    expect(createdFromMessages([mk('failed'), mk('cancelled'), mk('done', true)])).toEqual([]);
  });

  it('survives repeated compaction merges without drift or duplicates', () => {
    const first = mergeLedger(undefined, [msg({ role: 'user', content: 'make cells', at: 1 }), savedSet(2)]);
    expect(first?.created).toHaveLength(1);
    const second = mergeLedger(first, [msg({ role: 'assistant', content: 'more', at: 3 }), savedSet(2)]);
    expect(second?.created).toEqual(first?.created);
    const third = mergeLedger(second, [
      msg({
        role: 'assistant',
        content: 'Saved a quiz.',
        at: 4,
        actions: [{ id: 'b', tool: 'create_quiz', summary: 'Create quiz', write: true, state: 'done', created: [{ kind: 'quiz', id: 'quiz9', title: 'Cells quiz' }] }]
      })
    ]);
    expect(third?.created).toEqual([
      { kind: 'set', id: 'cell123', title: 'Cells', href: '#/set/cell123' },
      { kind: 'quiz', id: 'quiz9', title: 'Cells quiz', href: '#/quiz/quiz9' }
    ]);
    expect(summaryBlock({ text: 's', through: 4, ledger: third })).toContain('- Cells quiz (#/quiz/quiz9)');
  });

  it('fills an empty title from a later merge and checks saved ledgers', () => {
    const merged = mergeLedger({ created: [{ kind: 'set', id: 'cell123', title: '', href: '#/set/cell123' }] }, [savedSet(9)]);
    expect(merged?.created?.[0]?.title).toBe('Cells');
    expect(parseSummary({ text: 's', through: 3, ledger: { created: [{ kind: 'bogus', id: 'x', title: 't' }, { kind: 'set', id: 'ok123', title: 'OK' }], explainer: 'maybe' } })).toEqual({
      text: 's',
      through: 3,
      ledger: { created: [{ kind: 'set', id: 'ok123', title: 'OK', href: '#/set/ok123' }] }
    });
    expect(parseLedger({ explainer: 'off' })).toEqual({ explainer: 'off' });
    expect(parseLedger('no')).toBeUndefined();
  });

  it('records what a study pack created, one entry per made item', () => {
    const made = createdItems(
      'create_study_packs',
      { packs: [{ pack: 1, title: 'Unit 1', folderId: 'fold1', folderName: 'Unit 1', noteId: 'note1', setId: 'set1x', quizId: 'quiz1' }], created: { folders: 1, notes: 1, sets: 1, quizzes: 1 } },
      { packs: [{ folder: { name: 'Unit 1' }, note: { title: 'Unit 1 notes' }, set: { title: 'Unit 1 cards' }, quiz: { title: 'Unit 1 quiz' } }] }
    );
    expect(made).toEqual([
      { kind: 'folder', id: 'fold1', title: 'Unit 1' },
      { kind: 'note', id: 'note1', title: 'Unit 1 notes' },
      { kind: 'set', id: 'set1x', title: 'Unit 1 cards' },
      { kind: 'quiz', id: 'quiz1', title: 'Unit 1 quiz' }
    ]);
    const kept = parseActions([{ id: 'a', tool: 'create_study_packs', summary: 'Packs', write: true, state: 'done', created: made }]);
    expect(kept?.[0]?.created).toEqual(made);
  });
});

describe('the ledger keeps pictures and the Explainer state', () => {
  const pictured = msg({
    role: 'user',
    content: 'What is in this diagram?',
    at: 5,
    images: [{ id: 'imgabc12', name: 'cell diagram.png', mime: 'image/png', bytes: 100, width: 800, height: 600 }]
  });

  it('keeps each picture by id and name across merges', () => {
    expect(imagesFromMessages([pictured])).toEqual([{ id: 'imgabc12', name: 'cell diagram.png', mime: 'image/png' }]);
    const once = mergeLedger(undefined, [pictured]);
    const twice = mergeLedger(once, [msg({ role: 'assistant', content: 'It shows a cell.', at: 6 })]);
    expect(twice?.images).toEqual(once?.images);
    expect(summaryInput([pictured], null, 1000)).toContain('image “cell diagram.png” (id imgabc12)');
    expect(summaryBlock({ text: 's', through: 5, ledger: twice })).toContain('Image “cell diagram.png” (id imgabc12)');
  });

  it('settles the Explainer state from the learner’s most recent phrase', () => {
    const say = (content: string, at: number): ChatMessage => msg({ role: 'user', content, at });
    expect(explainerState([say('explainer on please', 1)])).toBe('on');
    expect(explainerState([say('explainer on please', 1), say('stop explainer', 2)])).toBe('off');
    expect(explainerState([say('stop explainer, normal answers please', 1)])).toBe('off');
    expect(explainerState([say('explainer on', 1), say('normal answers', 2)])).toBe('off');
    expect(explainerState([say('just explain it', 1)], 'on')).toBe('on');
    const merged = mergeLedger({ explainer: 'on' }, [say('stop explainer', 3)]);
    expect(merged?.explainer).toBe('off');
    expect(summaryBlock({ text: 's', through: 3, ledger: merged })).toContain('The Explainer is off');
  });

  it('keeps corrections and unanswered questions in the summary input', () => {
    const input = summaryInput(
      [
        say2('Actually the mitochondria is the powerhouse, not the nucleus.', 1),
        msg({ role: 'assistant', content: 'Noted, corrected.', at: 2 }),
        say2('Why does ATP matter?', 3)
      ],
      { text: 'Earlier: studying cells.', through: 0 },
      4000
    );
    expect(input).toContain('Summary of what came before:\nEarlier: studying cells.');
    expect(input).toContain('Actually the mitochondria is the powerhouse');
    expect(input).toContain('Why does ATP matter?');
  });

  it('uses none of the banned wording in prompt-facing text', () => {
    const banned = ['AD', 'HD'].join('');
    const block = summaryBlock({ text: 's', through: 1, ledger: { explainer: 'on', created: [{ kind: 'set', id: 'ab12', title: 'T', href: '#/set/ab12' }] } });
    expect(block).not.toContain(banned);
    expect(block).toContain('Explainer is on');
  });
});

function say2(content: string, at: number): ChatMessage {
  return { role: 'user', content, at };
}

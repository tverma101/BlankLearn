// @vitest-environment jsdom
import { history, undo, undoDepth } from '@codemirror/commands';
import { EditorState, type TransactionSpec } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { bringIn } from '../../src/client/richNote';

/** A note with undo, without the page around it. */
const open = (doc: string) => {
  let state = EditorState.create({ doc, extensions: [history()] });
  const dispatch = (spec: TransactionSpec) => { state = state.update(spec).state; };
  return {
    text: () => state.doc.toString(),
    type: (at: number, insert: string) => dispatch({ changes: { from: at, insert }, userEvent: 'input.type' }),
    arrive: (text: string) => dispatch(bringIn(state, text)),
    undo: () => undo({ state, dispatch: (tr) => { state = tr.state; } }),
    depth: () => undoDepth(state)
  };
};

describe('undo and words from another device', () => {
  it('takes back only what was typed here', () => {
    const note = open('One\nTwo');
    note.type(3, ' mine');
    note.arrive('One mine\nTwo theirs');
    expect(note.undo()).toBe(true);
    expect(note.text()).toBe('One\nTwo theirs');
    expect(note.undo()).toBe(false);
    expect(note.text()).toBe('One\nTwo theirs');
  });

  it('has nothing to undo when nothing was typed here', () => {
    const note = open('One');
    note.arrive('One and theirs');
    expect(note.depth()).toBe(0);
  });
});

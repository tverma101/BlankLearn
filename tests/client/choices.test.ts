import { describe, expect, it } from 'vitest';
import { choicesFromReply, isChoiceHref, parseChoices, splitAtChoices } from '../../src/client/ai/choices';
import { parseReplyExtras, replyMarkdown } from '../../src/client/ai/chat';

describe('choices parsing', () => {
  it('reads plain strings and labelled objects from a choices block', () => {
    const text = 'Here you go.\n\n```choices\n["Make 10 flashcards", {"label": "Quiz me", "send": "Quiz me with 5 questions"}, {"label": "Start quiz", "open": "#/quiz/abc123"}]\n```';
    expect(choicesFromReply(text)).toEqual([
      { label: 'Make 10 flashcards' },
      { label: 'Quiz me', send: 'Quiz me with 5 questions' },
      { label: 'Start quiz', href: '#/quiz/abc123' }
    ]);
  });

  it('caps at five, de-duplicates and drops empties', () => {
    const out = parseChoices([' One ', 'one', '', 'Two', 'Three', 'Four', 'Five', 'Six']);
    expect(out.map((c) => c.label)).toEqual(['One', 'Two', 'Three', 'Four', 'Five']);
  });

  it('accepts only in-app addresses for launch choices', () => {
    expect(isChoiceHref('#/quiz/abc123')).toBe(true);
    expect(isChoiceHref('#/set/abc123/learn')).toBe(true);
    expect(isChoiceHref('#/review')).toBe(true);
    expect(isChoiceHref('https://evil.example')).toBe(false);
    expect(isChoiceHref('#/quiz/../x')).toBe(false);
    expect(parseChoices([{ label: 'Go', href: 'https://evil.example' }])).toEqual([{ label: 'Go' }]);
  });

  it('splits the block out of the reply and drops later blocks', () => {
    const text = 'Before.\n\n```choices\n["A", "B"]\n```\n\nAfter.\n\n```choices\n["C"]\n```';
    const { before, after } = splitAtChoices(text);
    expect(before).toBe('Before.');
    expect(after).toBe('After.');
  });

  it('leaves the reply untouched when there is no block', () => {
    expect(splitAtChoices('Just text.')).toEqual({ before: 'Just text.', after: '' });
    expect(choicesFromReply('Just text.')).toEqual([]);
  });

  it('keeps a still-streaming block unparsed until its JSON closes the fence', () => {
    expect(choicesFromReply('```choices\n["A", "B"]\n')).toEqual([
      { label: 'A' },
      { label: 'B' }
    ]);
    expect(choicesFromReply('```choices\n["A",')).toEqual([]);
  });

  it('strips choices when a reply is saved as a note', () => {
    const md = replyMarkdown('Text.\n\n```choices\n["A"]\n```\n\nMore.');
    expect(md).toBe('Text.\n\nMore.');
  });

  it('validates saved choices and workMs on a stored message', () => {
    const extras = parseReplyExtras({ choices: [{ label: 'Quiz me' }, 'Cards', { bad: 1 }], workMs: 42000 });
    expect(extras.choices).toEqual([{ label: 'Quiz me' }, { label: 'Cards' }]);
    expect(extras.workMs).toBe(42000);
    expect(parseReplyExtras({ choices: 'nope', workMs: -5 })).toEqual({});
  });
});

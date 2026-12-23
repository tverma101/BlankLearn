// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { createNote } from '../../src/client/notes';

describe('note title from a leading Markdown heading', () => {
  it('keeps a heading-ending # that has no space before it', () => {
    const note = createNote({ body: '# C#\n\nC# basics' });
    expect(note.title).toBe('C#');
    expect(note.body).toBe('C# basics');
    expect(createNote({ body: '# F#\n\nFunctions' }).title).toBe('F#');
    expect(createNote({ body: '# Issue#\n\nBody' }).title).toBe('Issue#');
  });

  it('still strips a closing # sequence separated by whitespace', () => {
    expect(createNote({ body: '# Title ###\n\nBody' }).title).toBe('Title');
    expect(createNote({ body: '# Title # \n\nBody' }).title).toBe('Title');
  });

  it('removes the heading line when the explicit title matches it', () => {
    const note = createNote({ title: 'C#', body: '# C#\n\nBody' });
    expect(note.title).toBe('C#');
    expect(note.body).toBe('Body');
  });
});

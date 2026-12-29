// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { extractCards } from '../../src/core/facts';
import type { Folder } from '../../src/client/folders';
import type { Note } from '../../src/client/notes';
import { sortGroups } from '../../src/client/sort';
import { byteLength, MAX_SOURCE_BYTES } from '../../src/client/readNotes';
import type { RecentQuiz } from '../../src/client/recent';
import { folderAndBelow, loadMixes, mixItems, mixKey, mixLeftText, mixMarkdown, mixTitle, rememberMix } from '../../src/client/studyMix';

const folder = (id: string, name: string, parentId: string | null = null): Folder => ({ id, name, color: 'cobalt', parentId, createdAt: 1, updatedAt: 1 });
const note = (id: string, title: string, body: string, folderId: string | null = null, setId: string | null = null): Note => ({
  id,
  title,
  body,
  folderId,
  createdAt: 1,
  updatedAt: 1,
  setId
});
const set = (id: string, title: string, sourceMarkdown: string, folderId: string | null = null): RecentQuiz => ({
  id,
  title,
  sourceMarkdown,
  difficulty: 45,
  blankCount: 0,
  updatedAt: 1,
  score: null,
  folderId
});

const FOLDERS = [folder('bio', 'Biology'), folder('cells', 'Cells', 'bio'), folder('chem', 'Chemistry')];
const NOTES = [
  note('n1', 'Photosynthesis', '- **Chlorophyll** is the green pigment.', 'bio', 's1'),
  note('n2', 'Organelles', '- **Nucleus** holds the DNA.', 'cells'),
  note('n3', 'Acids', '- **Acid** gives up protons.', 'chem'),
  note('n4', '', '   ', 'bio')
];
const SETS = [
  set('s1', 'Photosynthesis', '# Photosynthesis\n\n- **Chlorophyll** is the green pigment.', 'bio'),
  set('s2', 'Respiration', '# Respiration\n\n- **ATP** carries energy.', 'bio'),
  set('s3', 'Bases', '# Bases\n\n- **Base** takes protons.', 'chem')
];

beforeEach(() => localStorage.clear());

describe('study mixes', () => {
  it('keys a pick by what is in it, whatever order it was ticked in', () => {
    const a = mixKey({ kind: 'picks', picks: [{ kind: 'note', id: 'n1' }, { kind: 'set', id: 's2' }] });
    const b = mixKey({ kind: 'picks', picks: [{ kind: 'set', id: 's2' }, { kind: 'note', id: 'n1' }] });
    expect(a).toBe(b);
    expect(mixKey({ kind: 'folder', folderId: 'bio' })).toBe('folder:bio');
  });

  it('takes a folder with its subfolders, skipping empty notes and the set already made from a note in it', () => {
    expect([...folderAndBelow(FOLDERS, 'bio')].sort()).toEqual(['bio', 'cells']);
    const items = mixItems({ kind: 'folder', folderId: 'bio' }, NOTES, SETS, FOLDERS);
    expect(items.notes.map((n) => n.id)).toEqual(['n1', 'n2']);
    // s1 was made from n1, so its notes are already in.
    expect(items.sets.map((s) => s.id)).toEqual(['s2']);
    expect(mixTitle({ kind: 'folder', folderId: 'bio' }, items, FOLDERS)).toBe('Biology (whole folder)');
  });

  it('keeps a linked set when its empty note contributes nothing to the folder', () => {
    const items = mixItems({ kind: 'folder', folderId: 'bio' },
      [note('empty', 'Empty', '   ', 'bio', 's1'),
        note('scan', 'Scan', '![Scan](media:abcdef123456)', 'bio', 's2')], SETS, FOLDERS);
    expect(items.notes).toEqual([]);
    expect(items.sets.map((set) => set.id)).toEqual(['s1', 's2']);
  });

  it('leaves sets made by earlier mixes out of a folder, so a mix never studies itself', () => {
    rememberMix({ kind: 'folder', folderId: 'chem' }, 's3');
    expect(loadMixes()).toEqual({ 'folder:chem': 's3' });
    const items = mixItems({ kind: 'folder', folderId: 'chem' }, NOTES, SETS, FOLDERS);
    expect(items.sets).toEqual([]);
    expect(items.notes.map((n) => n.id)).toEqual(['n3']);
  });

  it('names a hand pick by its titles and joins the notes under one heading', () => {
    const source = { kind: 'picks' as const, picks: [{ kind: 'note' as const, id: 'n3' }, { kind: 'set' as const, id: 's2' }] };
    const items = mixItems(source, NOTES, SETS, FOLDERS);
    const title = mixTitle(source, items, FOLDERS);
    expect(title).toBe('Acids + Respiration');
    const result = mixMarkdown(title, items);
    expect('markdown' in result && result.markdown).toBe('# Acids + Respiration\n\n# Acids\n\n- **Acid** gives up protons.\n\n# Respiration\n\n- **ATP** carries energy.');
    const three = { kind: 'picks' as const, picks: ['n1', 'n2', 'n3'].map((id) => ({ kind: 'note' as const, id })) };
    expect(mixTitle(three, mixItems(three, NOTES, SETS, FOLDERS), FOLDERS)).toBe('Photosynthesis, Organelles + 1 more');
  });

  it('keeps each item apart, so no term lands under a heading from another one', () => {
    const items = {
      notes: [note('a', '', '- **Meander**: a bend in a river\n- **Delta**: land built where a river meets the sea')],
      sets: [
        set('b', 'Rocks', '## Rocks\n\n- **Basalt**: cooled lava\n- **Granite**: cooled magma\n\n## Fossils\n\n- **Amber**: hardened tree resin\n- **Cast**: a mould filled with rock'),
        set('c', 'Cells list', '- **Mitosis**: a cell splitting in two\n- **Ribosome**: where proteins are made')
      ]
    };
    const result = mixMarkdown('Mix', items);
    if (!('markdown' in result)) throw new Error(result.error);
    const groups = sortGroups(extractCards(result.markdown), result.markdown).map((group) => [group.title, group.cards.map((card) => card.term).sort()]);
    // The untitled note's terms are under no topic, so they are in no group.
    expect(groups).toEqual([['Rocks', ['Amber', 'Basalt', 'Cast', 'Granite']], ['Cells list', ['Mitosis', 'Ribosome']]]);
    // Plain lists need no headings of their own.
    expect(mixMarkdown('Mix', { notes: [], sets: [set('d', 'D', 'One.'), set('e', 'E', 'Two.')] })).toMatchObject({ markdown: '# Mix\n\nOne.\n\nTwo.' });
  });

  it('keeps the cards of an item whose title reads like an example, and is not fooled by an empty heading', () => {
    const rocks = set('a', 'Rocks', '# Rocks\n\n## Fossils\n\n- **Amber**: hardened tree resin');
    const cells = set('b', 'Sample cells', 'Osmosis is the movement of water across a membrane.');
    const bare = set('c', 'Rivers', '#\n- **Delta**: land built where a river meets the sea');
    const result = mixMarkdown('Mix', { notes: [], sets: [rocks, cells, bare] });
    if (!('markdown' in result)) throw new Error(result.error);
    expect(extractCards(result.markdown).map((card) => card.term)).toContain('Osmosis');
    expect(result.markdown).toContain('# Rivers\n\n#\n');
  });

  it('says why a pick cannot be studied instead of making an empty or oversized set', () => {
    const empty = mixItems({ kind: 'picks', picks: [{ kind: 'note', id: 'n4' }] }, NOTES, SETS, FOLDERS);
    expect(mixMarkdown('Mix', empty)).toEqual({ error: expect.stringMatching(/no notes or sets with text/) });
    const huge = { notes: [note('big', 'Big', 'x'.repeat(MAX_SOURCE_BYTES))], sets: [] };
    expect(mixMarkdown('Big', huge)).toEqual({ error: expect.stringMatching(/too long to study as one set/) });
  });

  it('studies as much of a big pick as one set holds and counts the rest', () => {
    const half = 'x'.repeat(MAX_SOURCE_BYTES / 2 - 200);
    const items = { notes: [note('a', 'Aa', half), note('b', 'Bb', half), note('c', 'Cc', half), note('d', 'Dd', 'Short.')], sets: [] };
    const result = mixMarkdown('Course', items);
    if (!('markdown' in result)) throw new Error(result.error);
    expect(byteLength(result.markdown)).toBeLessThanOrEqual(MAX_SOURCE_BYTES);
    // The long third note is left out whole (never cut mid-sentence); the short one after it still fits.
    expect(result.markdown).toContain('# Aa');
    expect(result.markdown).toContain('# Bb');
    expect(result.markdown).not.toContain('# Cc');
    expect(result.markdown).toContain('# Dd');
    expect(result.left).toBe(1);
    expect(mixLeftText(4, result.left)).toBe('Studying 3 of 4: one set holds 100 KB of notes. Choose the other 1 next.');
    expect(mixLeftText(4, 0)).toBeNull();
  });
});

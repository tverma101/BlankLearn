// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPptx } from '../../src/client/exportPptx';
import { readPptxText } from '../../src/client/fileText';
import { byteLength, MAX_SOURCE_BYTES } from '../../src/client/readNotes';
import { droppedFiles, isSourceName, MAX_PART_BYTES, notesFromText, pickedFiles, readSource, splitLongText, titleFromFileName, type SourceResult } from '../../src/client/sourceFiles';
import type { Slide } from '../../src/client/visuals/artifacts/design';

const enc = new TextEncoder();
const slide = (part: Partial<Slide>): Slide => ({ layout: 'points', title: '', subtitle: '', points: [], body: '', quote: '', by: '', big: '', visual: '', notes: '', ...part });
const file = (name: string, content: string | Uint8Array) => new File([content as BlobPart], name);
const read = (name: string, content: string | Uint8Array, path: string[] = []) => readSource({ file: file(name, content), path });
const ok = (result: SourceResult) => {
  if ('error' in result) throw new Error(result.error);
  return result;
};

// jsdom has no image decoding or canvas encoder: paint the same bytes back as JPEG like Safari does.
let encoded = new Uint8Array();
const realCanvas = {
  create: globalThis.createImageBitmap,
  getContext: HTMLCanvasElement.prototype.getContext,
  toBlob: HTMLCanvasElement.prototype.toBlob
};
beforeEach(() => {
  globalThis.createImageBitmap = (async (blob: Blob) => {
    encoded = new Uint8Array(await blob.arrayBuffer());
    return { width: 100, height: 100, close: () => undefined } as ImageBitmap;
  }) as typeof createImageBitmap;
  HTMLCanvasElement.prototype.getContext = (() => ({ drawImage() {}, fillRect() {}, globalCompositeOperation: 'source-over', fillStyle: '#fff' })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback) {
    callback(new Blob([encoded], { type: 'image/jpeg' }));
  };
});
afterEach(() => {
  if (realCanvas.create) globalThis.createImageBitmap = realCanvas.create;
  else delete (globalThis as { createImageBitmap?: unknown }).createImageBitmap;
  HTMLCanvasElement.prototype.getContext = realCanvas.getContext;
  HTMLCanvasElement.prototype.toBlob = realCanvas.toBlob;
});

describe('splitting a document too long for one set', () => {
  const section = (n: number) => `## Section ${n}\n\n${`Sentence about topic ${n}. `.repeat(1200).trim()}`;

  it('cuts at headings, keeps every word and keeps each part within one set', () => {
    const text = Array.from({ length: 12 }, (_, i) => section(i + 1)).join('\n\n');
    expect(byteLength(text)).toBeGreaterThan(MAX_SOURCE_BYTES * 2);
    const parts = splitLongText(text);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(byteLength(part)).toBeLessThanOrEqual(MAX_PART_BYTES);
      expect(part.startsWith('## Section')).toBe(true);
    }
    expect(parts.join('\n\n')).toBe(text);
  });

  it('never cuts inside a code fence or a math block that fits in a part', () => {
    const code = `\`\`\`js\n${'const a = 1;\n\n'.repeat(400)}\`\`\``;
    const math = `$$\n${'x + y\n\n'.repeat(400)}$$`;
    const filler = 'Plain words here. '.repeat(1500).trim();
    const parts = splitLongText([filler, code, filler, math, filler, code, filler, math].join('\n\n'), 40 * 1024);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect((part.match(/```/g) ?? []).length % 2).toBe(0);
      expect((part.match(/\$\$/g) ?? []).length % 2).toBe(0);
    }
  });

  it('splits one endless paragraph at spaces and loses no words', () => {
    const text = Array.from({ length: 40_000 }, (_, i) => `word${i}`).join(' ');
    const parts = splitLongText(text);
    for (const part of parts) expect(byteLength(part)).toBeLessThanOrEqual(MAX_PART_BYTES);
    expect(parts.join(' ').split(/\s+/)).toEqual(text.split(' '));
  });

  it('numbers the parts and leaves a short document alone', () => {
    const long = `# Biology\n\n${Array.from({ length: 8 }, (_, i) => section(i + 1)).join('\n\n')}`;
    const notes = notesFromText('ch1.md', long, ['Course', 'Week 1']);
    expect(notes[0]!.title).toBe(`Biology (part 1 of ${notes.length})`);
    expect(notes.every((note) => note.folderPath.join('/') === 'Course/Week 1')).toBe(true);
    expect(notesFromText('Lecture_3.txt', 'ATP carries energy.', [])).toEqual([{ title: 'Lecture 3', body: 'ATP carries energy.', folderPath: [] }]);
    expect(notesFromText('empty.txt', ' \n ', [])).toEqual([]);
    expect(titleFromFileName('Cells 0123456789abcdef0123456789abcdef.md')).toBe('Cells');
    expect(titleFromFileName('Costs $5 **bold** [x].md')).toBe('Costs 5 bold x');
    expect(notesFromText('x.md', '# A `code` $x$\n\nBody', [])[0]?.title).toBe('A code x');
  });

  it('keeps a # that belongs to the title, and drops one that is only a mark', () => {
    const titleOf = (text: string) => notesFromText('x.md', text, [])[0]?.title;
    expect(notesFromText('x.md', '# C#\n\nTyped language.', [])).toEqual([{ title: 'C#', body: 'Typed language.', folderPath: [] }]);
    expect(titleOf('# F# basics\n\nBody')).toBe('F# basics');
    expect(titleOf('# **C\\#** #\n\nBody')).toBe('C#');
    expect(titleOf('# Title ##\n\nBody')).toBe('Title');
    // A pasted title typed as a heading.
    expect(titleOf('# # C#\n\nBody')).toBe('C#');
    expect(titleFromFileName('C#.md')).toBe('C#');
    expect(titleFromFileName('# Homework #3 #.md')).toBe('Homework #3');
  });

  it('wraps each piece of an oversized code fence and math block in its own delimiters', () => {
    const code = '```js\n' + 'const a = 1;\n'.repeat(500) + '```';
    const math = '$$\n' + 'x + y\n'.repeat(500) + '$$';
    const parts = splitLongText([code, math].join('\n\n'), 300);
    expect(parts.length).toBeGreaterThan(2);
    for (const part of parts) {
      expect(byteLength(part)).toBeLessThanOrEqual(300);
      expect((part.match(/```/g) ?? []).length % 2).toBe(0);
      expect((part.match(/\$\$/g) ?? []).length % 2).toBe(0);
    }
    expect(parts.filter((part) => part.includes('const a = 1;')).every((part) => part.startsWith('```js\n') && part.endsWith('\n```'))).toBe(true);
    expect(parts.filter((part) => part.includes('x + y')).every((part) => part.startsWith('$$\n') && part.endsWith('\n$$'))).toBe(true);
  });

  it('caps a part title, suffix included, at the note title limit', () => {
    const long = `# ${'Very long title '.repeat(20)}\n\n${Array.from({ length: 10 }, (_, i) => section(i + 1)).join('\n\n')}`;
    const notes = notesFromText('ch1.md', long, []);
    expect(notes.length).toBeGreaterThan(1);
    for (const note of notes) expect(note.title.length).toBeLessThanOrEqual(120);
  });
});

describe('PowerPoint files', () => {
  const deck = buildPptx({
    title: 'Cells',
    theme: 'auto',
    slides: [
      slide({ title: 'Photosynthesis', points: ['Chlorophyll absorbs light', 'Water is split'], notes: 'Mention the thylakoid.' }),
      slide({ title: 'Respiration', points: ['ATP is made'] })
    ]
  }).bytes;

  it('become notes: a heading per slide, its bullets and the speaker notes, in order', async () => {
    const text = await readPptxText(deck);
    expect(text).toMatch(/## Photosynthesis[\s\S]*Chlorophyll absorbs light[\s\S]*Water is split[\s\S]*Mention the thylakoid\.[\s\S]*## Respiration[\s\S]*ATP is made/);
    const { notes } = ok(await read('Cells.pptx', deck));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.title).toBe('Cells');
    expect(notes[0]!.body).toContain('Chlorophyll absorbs light');
  });

  it('a file that only claims to be one is refused by name', async () => {
    expect(await read('slides.pptx', 'hello')).toEqual({ error: "slides.pptx isn't a PowerPoint .pptx file." });
  });
});

describe('reading sources', () => {
  it('turns a card list into sets and skips rows without both sides', async () => {
    const { groups, notes } = ok(await read('Key terms.csv', 'ATP,energy carrier\nNADH,electron carrier\nlonely\n', ['Bio']));
    expect(notes).toEqual([]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ title: 'Key terms', folderPath: ['Bio'] });
    expect(groups[0]!.cards.map((card) => card.term)).toEqual(['ATP', 'NADH']);
  });

  it('opens a zip of a course: folders kept, hidden files ignored, the rest counted as skipped', async () => {
    const zip = zipSync({
      'Course/Week 1/Cells.md': enc.encode('# Cells\n\nATP carries energy.'),
      'Course/Week 2/terms.csv': enc.encode('Osmosis,water moving'),
      'Course/photo.png': enc.encode('x'),
      'Course/lecture.mp3': enc.encode('x'),
      '__MACOSX/Course/._Cells.md': enc.encode('x'),
      'Course/.DS_Store': enc.encode('x')
    });
    const { notes, groups, skipped } = ok(await read('course.zip', zip));
    expect(notes).toEqual([
      { title: 'Cells', body: 'ATP carries energy.', folderPath: ['Course', 'Week 1'] },
      { title: 'photo', body: '', folderPath: ['Course'], pictures: [expect.any(Blob)] }
    ]);
    expect(groups.map((g) => [g.title, g.folderPath])).toEqual([['terms', ['Course', 'Week 2']]]);
    expect(skipped).toBe(1);
  });

  it('turns an Anki deck into card sets, under the folder it came from', async () => {
    const { groups, notes } = ok(await read('anki-bio.apkg', new Uint8Array(readFileSync('tests/fixtures/import/anki-bio.apkg')), ['Bio']));
    expect(notes).toEqual([]);
    expect(groups.length).toBeGreaterThan(0);
    for (const group of groups) {
      expect(group.folderPath[0]).toBe('Bio');
      expect(group.cards.length).toBeGreaterThan(0);
    }
  });

  it('keeps a photo as a picture, under the name it was saved with', async () => {
    const { notes } = ok(await read('IMG_2041.jpg', 'x', ['Bio', 'Week 1']));
    expect(notes).toEqual([{ title: 'IMG 2041', body: '', folderPath: ['Bio', 'Week 1'], pictures: [expect.any(Blob)] }]);
    expect(notes[0]!.pictures![0]!.type).toBe('image/jpeg');
  });

  it('reads a text file saved on Windows: no byte order mark, plain line endings', async () => {
    const { notes } = ok(await read('cells.md', '\uFEFF# Cells\r\n\r\nATP carries energy.\r\nNADH carries electrons.\r\n'));
    expect(notes).toEqual([{ title: 'Cells', body: 'ATP carries energy.\nNADH carries electrons.', folderPath: [] }]);
  });

  it('says what to do with a file it cannot read, and never throws', async () => {
    const said = async (name: string, content = 'x') => ((await read(name, content)) as { error: string }).error;
    expect(await said('diagram.svg')).toContain('Save it as PNG or JPEG first');
    expect(await said('old.ppt')).toContain('Save it as .docx, .pptx or .pdf');
    expect(await said('backup.json')).toContain('looks like a backup');
    expect(await said('program.exe')).toContain("isn't a file BlankLearn can read");
    expect(await said('empty.md', ' ')).toContain('is empty');
    expect(await said('binary.txt', 'a\u0000b')).toContain("doesn't look like a text file");
    expect(await said('broken.zip', 'not a zip')).toMatch(/^broken\.zip /);
    expect(await said('broken.apkg', 'not a deck')).toMatch(/^broken\.apkg /);
  });
});

describe('folders', () => {
  const inFolder = (path: string) => Object.defineProperty(file(path.split('/').at(-1)!, 'text'), 'webkitRelativePath', { value: path });

  it('a picked folder keeps its subfolders and photos, and leaves out what is not study material', () => {
    const picked = pickedFiles([inFolder('Bio/Week 1/a.md'), inFolder('Bio/pic.png'), inFolder('Bio/app.exe'), inFolder('Bio/.git/x.md'), inFolder('Bio/node_modules/r.md'), file('loose.mp3', 'x')]);
    expect(picked.map((source) => [source.file.name, source.path.join('/')])).toEqual([
      ['a.md', 'Bio/Week 1'],
      ['pic.png', 'Bio'],
      // Picked by hand, so it is listed with the reason it can't be used.
      ['loose.mp3', '']
    ]);
    expect(isSourceName('Notes.PDF')).toBe(true);
    expect(isSourceName('IMG_2041.HEIC')).toBe(true);
    expect(isSourceName('Notes.pages')).toBe(false);
  });

  it('a dropped folder is walked in batches, the way browsers hand its entries over', async () => {
    const leaf = (name: string) => ({ name, isFile: true, isDirectory: false, file: (done: (f: File) => void) => done(file(name, 'text')) }) as unknown as FileSystemEntry;
    const dir = (name: string, children: FileSystemEntry[]) =>
      ({
        name,
        isFile: false,
        isDirectory: true,
        createReader: () => {
          const left = [...children];
          return { readEntries: (done: (batch: FileSystemEntry[]) => void) => done(left.splice(0, 2)) };
        }
      }) as unknown as FileSystemEntry;
    const tree = dir('Bio', [leaf('1.md'), leaf('2.md'), leaf('3.md'), leaf('.DS_Store'), leaf('pic.png'), dir('Week 2', [leaf('4.pdf')])]);
    const found = await droppedFiles({ files: [], entries: [tree] });
    expect(found.map((source) => [...source.path, source.file.name].join('/'))).toEqual(['Bio/1.md', 'Bio/2.md', 'Bio/3.md', 'Bio/pic.png', 'Bio/Week 2/4.pdf']);
  });
});

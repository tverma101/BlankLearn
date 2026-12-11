// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { examDay, examSettingsForSet, validExamDate } from '../../src/client/exam';
import { parseFolder } from '../../src/client/folders';
import { parseRecent, upsertRecent } from '../../src/client/recent';

const setRow = {
  id: 'abc123',
  title: 'Biology',
  sourceMarkdown: '# Biology\nCell: smallest unit',
  difficulty: 50,
  blankCount: 3,
  updatedAt: 10,
  score: null,
};

describe('exam settings', () => {
  it('validates real local calendar dates', () => {
    expect(validExamDate('2026-02-28')).toBe('2026-02-28');
    expect(validExamDate('2026-02-29')).toBeUndefined();
    expect(validExamDate('not-a-date')).toBeUndefined();
    expect(examDay('2026-03-01')).toBe(Math.floor((new Date(2026, 2, 1).getTime() - new Date(2026, 2, 1).getTimezoneOffset() * 60_000) / 86_400_000));
  });

  it('keeps valid set exam settings through storage parsing and regeneration', () => {
    const row = { ...setRow, examDate: '2026-03-01', examCapacity: 12 };
    expect(parseRecent(JSON.stringify([row]))[0]).toMatchObject({ examDate: '2026-03-01', examCapacity: 12 });
    const regenerated = upsertRecent([row], { id: row.id, sourceMarkdown: row.sourceMarkdown, difficulty: 60, blankCount: 4 }, 20);
    expect(regenerated[0]).toMatchObject({ examDate: '2026-03-01', examCapacity: 12 });
  });

  it('drops malformed set exam settings without dropping the set', () => {
    const row = { ...setRow, examDate: '2026-02-29', examCapacity: 0 };
    const parsed = parseRecent(JSON.stringify([row]))[0]!;
    expect(parsed.examDate).toBeUndefined();
    expect(parsed.examCapacity).toBeUndefined();
  });

  it('keeps valid folder exam settings and inherits the nearest folder values', () => {
    const folder = parseFolder({
      id: 'folder1',
      name: 'Biology',
      color: 'mint',
      parentId: null,
      createdAt: 1,
      examDate: '2026-03-01',
      examCapacity: 12,
    })!;
    expect(folder).toMatchObject({ examDate: '2026-03-01', examCapacity: 12 });
    expect(examSettingsForSet({ folderId: folder.id }, [folder])).toMatchObject({
      examDate: '2026-03-01',
      examCapacity: 12,
      inheritedFrom: 'Biology',
    });
    expect(examSettingsForSet({ folderId: folder.id, examDate: '2026-04-01' }, [folder])).toMatchObject({
      examDate: '2026-04-01',
      examCapacity: 12,
    });
  });
});

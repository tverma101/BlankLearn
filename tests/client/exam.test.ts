// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { activeExamDate, examDay, examSettingsForFolder, examSettingsForSet as resolveExam, hasOwnExamPlan, validExamDate } from '../../src/client/exam';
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

const examSettingsForSet = (set: Parameters<typeof resolveExam>[0], folders: Parameters<typeof resolveExam>[1]) =>
  resolveExam(set, folders, '2026-02-01');

describe('exam settings', () => {
  it('keeps historical values in storage but skips them in active exam plans', () => {
    const saved = parseRecent(JSON.stringify([{ ...setRow, examDate: '2026-01-01' }]))[0]!;
    const folder = parseFolder({ id: 'folder1', name: 'Biology', examDate: saved.examDate })!;
    expect(saved.examDate).toBe('2026-01-01');
    expect(folder.examDate).toBe('2026-01-01');
    expect(examSettingsForSet({ ...saved, folderId: folder.id }, [folder])).toEqual({});
    expect(examSettingsForSet({ ...saved, folderId: folder.id }, [{ ...folder, examDate: '2026-02-01' }])).toMatchObject({
      examDate: '2026-02-01', inheritedFrom: 'Biology'
    });
    expect(activeExamDate('2026-01-31', '2026-02-01')).toBeUndefined();
    expect(activeExamDate('2026-02-01', '2026-02-01')).toBe('2026-02-01');
  });

  it('counts active dates and paces for sets, and stored dates for folders', () => {
    const today = '2026-02-01';
    expect(hasOwnExamPlan({}, { today })).toBe(false);
    expect(hasOwnExamPlan({ examDate: '2026-02-29' }, { today })).toBe(false);
    expect(hasOwnExamPlan({ examCapacity: 0 }, { today })).toBe(false);
    expect(hasOwnExamPlan({ examDate: '2026-03-01' }, { today })).toBe(true);
    expect(hasOwnExamPlan({ examDate: '2020-01-01' }, { today })).toBe(false);
    expect(hasOwnExamPlan({ examDate: '2020-01-01' }, { today, passed: true })).toBe(true);
    expect(hasOwnExamPlan({ examCapacity: 50 }, { today })).toBe(true);
  });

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

  it('inherits a nested folder plan from the nearest ancestor unless overridden', () => {
    const mk = (id: string, name: string, parentId: string | null, extra: Record<string, unknown> = {}) =>
      parseFolder({ id, name, color: 'mint', parentId, createdAt: 1, ...extra })!;
    const biology = mk('folderbio1', 'Biology', null, { examDate: '2026-03-01', examCapacity: 12 });
    const unit = mk('folderuni1', 'Unit 1', biology.id);
    const cells = mk('foldercel1', 'Cells', unit.id);
    const folders = [biology, unit, cells];
    expect(examSettingsForFolder(unit, folders, '2026-02-01')).toEqual({ examDate: '2026-03-01', examCapacity: 12, inheritedFrom: 'Biology' });
    expect(examSettingsForFolder(cells, folders, '2026-02-01')).toEqual({ examDate: '2026-03-01', examCapacity: 12, inheritedFrom: 'Biology' });
    expect(examSettingsForFolder({ ...cells, examDate: '2026-04-01' }, folders, '2026-02-01')).toEqual({ examDate: '2026-04-01', examCapacity: 12 });
    expect(examSettingsForFolder({ ...cells, examCapacity: 50 }, folders, '2026-02-01')).toEqual({ examDate: '2026-03-01', examCapacity: 50, inheritedFrom: 'Biology' });
    // A folder's own passed date stays visible there but is not inherited.
    const past = mk('folderpas1', 'Past', biology.id, { examDate: '2026-01-01' });
    expect(examSettingsForFolder(past, [biology, past], '2026-02-01')).toEqual({ examDate: '2026-01-01', examCapacity: 12 });
    const child = mk('folderchi1', 'Child', past.id);
    expect(examSettingsForFolder(child, [biology, past, child], '2026-02-01')).toEqual({ examDate: '2026-03-01', examCapacity: 12, inheritedFrom: 'Biology' });
    // The source named is the date's, even when a nearer folder gives the pace.
    const pacedUnit = { ...unit, examCapacity: 50 };
    expect(examSettingsForSet({ folderId: unit.id }, [biology, pacedUnit])).toEqual({ examDate: '2026-03-01', examCapacity: 50, inheritedFrom: 'Biology' });
    expect(examSettingsForFolder(cells, [biology, pacedUnit, cells], '2026-02-01')).toEqual({ examDate: '2026-03-01', examCapacity: 50, inheritedFrom: 'Biology' });
    // A pace can be inherited on its own, with its source named.
    const paceOnly = mk('folderpac1', 'Pace only', null, { examCapacity: 15 });
    const pacedChild = mk('folderpch1', 'Paced child', paceOnly.id);
    expect(examSettingsForFolder(pacedChild, [paceOnly, pacedChild], '2026-02-01')).toEqual({ examCapacity: 15, inheritedFrom: 'Pace only' });
  });

  it('never inherits an exam plan across a repaired folder cycle (W3-10)', () => {
    const alpha = parseFolder({
      id: 'folderaa1', name: 'Alpha', color: 'cobalt', parentId: 'folderbb1', createdAt: 1,
    })!;
    const beta = parseFolder({
      id: 'folderbb1', name: 'Beta', color: 'cobalt', parentId: 'folderaa1', createdAt: 1, examDate: '2027-01-15', examCapacity: 7,
    })!;
    const folders = [alpha, beta];
    // Alpha counts as top-level, so its sets inherit nothing from Beta...
    expect(examSettingsForSet({ folderId: alpha.id }, folders)).toEqual({});
    // ...but a set in Beta still inherits Beta's own plan.
    expect(examSettingsForSet({ folderId: beta.id }, folders)).toMatchObject({ examDate: '2027-01-15', inheritedFrom: 'Beta' });
  });

  it('does not inherit across a three-folder cycle, but a lead-in child keeps its real parent (W3-10)', () => {
    const mk = (id: string, name: string, parentId: string, extra: Record<string, unknown> = {}) =>
      parseFolder({ id, name, color: 'cobalt', parentId, createdAt: 1, ...extra })!;
    const a = mk('folderaa1', 'Alpha', 'foldercc1', { examDate: '2027-02-01' });
    const b = mk('folderbb1', 'Beta', 'folderaa1');
    const c = mk('foldercc1', 'Gamma', 'folderbb1', { examDate: '2027-03-01', examCapacity: 9 });
    const child = mk('folderaa2', 'Child', 'folderaa1');
    const folders = [a, b, c, child];
    // Beta's raw parent is Alpha and Gamma's is Beta, but all three count as
    // top-level: Beta inherits nothing, Gamma only its own plan.
    expect(examSettingsForSet({ folderId: b.id }, folders)).toEqual({});
    expect(examSettingsForSet({ folderId: c.id }, folders)).toMatchObject({ examDate: '2027-03-01', inheritedFrom: 'Gamma' });
    // The child leading into the cycle keeps Alpha as its effective parent.
    expect(examSettingsForSet({ folderId: child.id }, folders)).toMatchObject({ examDate: '2027-02-01', inheritedFrom: 'Alpha' });
  });

  it('never inherits a folder exam plan across a repaired folder cycle (W3-10)', () => {
    const mk = (id: string, name: string, parentId: string, extra: Record<string, unknown> = {}) =>
      parseFolder({ id, name, color: 'cobalt', parentId, createdAt: 1, ...extra })!;
    const alpha = mk('folderaa1', 'Alpha', 'folderbb1');
    const beta = mk('folderbb1', 'Beta', 'folderaa1', { examDate: '2027-01-15', examCapacity: 7 });
    const child = mk('folderaa2', 'Child', beta.id);
    const folders = [alpha, beta, child];
    // Cycle members count as top-level, so Alpha inherits nothing from Beta...
    expect(examSettingsForFolder(alpha, folders, '2026-02-01')).toEqual({});
    expect(examSettingsForFolder(beta, folders, '2026-02-01')).toEqual({ examDate: '2027-01-15', examCapacity: 7 });
    // ...but a child of Beta inherits Beta's own plan.
    expect(examSettingsForFolder(child, folders, '2026-02-01')).toEqual({ examDate: '2027-01-15', examCapacity: 7, inheritedFrom: 'Beta' });
  });
});

import { effectiveParentOf, type Folder } from './folders';

function pathOf(folders: readonly Folder[], id: string | null): Folder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const path: Folder[] = [];
  // Effective parents (W3-10): a repaired cycle ends the walk at the top
  // level, so exam settings never inherit across a cycle's broken edge; a
  // cycle member counts as top-level, exactly as the library shows it.
  for (let at = id; at; ) {
    const folder = byId.get(at);
    if (!folder) break;
    path.unshift(folder);
    at = effectiveParentOf(folders, at);
  }
  return path;
}

/** A stored local-calendar day. */
export const EXAM_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const DEFAULT_EXAM_CAPACITY = 20;
export const MAX_EXAM_CAPACITY = 500;

export type ExamSettings = {
  examDate?: string;
  examCapacity?: number;
};

/** Validate and normalize the whole-local-day exam date stored on a set or folder. */
export function validExamDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || !EXAM_DATE_PATTERN.test(value)) return undefined;
  const [year = 0, month = 0, day = 0] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? value : undefined;
}

/** A learner-set review capacity, in reviews per day. */
export function validExamCapacity(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_EXAM_CAPACITY ? value : undefined;
}

/**
 * True when a set or folder has its own exam plan, so it can be removed there.
 * A set counts an active date only; a folder passes `passed` to keep its stored passed date removable.
 */
export function hasOwnExamPlan(item: ExamSettings, { today, passed = false }: { today?: string; passed?: boolean } = {}): boolean {
  const examDate = passed ? validExamDate(item.examDate) : activeExamDate(item.examDate, today);
  return examDate !== undefined || validExamCapacity(item.examCapacity) !== undefined;
}

export function cleanExamSettings<T extends Record<string, unknown>>(value: T): Omit<T, 'examDate' | 'examCapacity'> & ExamSettings {
  const { examDate: _examDate, examCapacity: _examCapacity, ...rest } = value;
  const examDate = validExamDate(value.examDate);
  const examCapacity = validExamCapacity(value.examCapacity);
  return {
    ...rest,
    ...(examDate ? { examDate } : {}),
    ...(examCapacity ? { examCapacity } : {})
  };
}

/** The local calendar day number for a date input's value, null for an invalid date. */
export function examDay(value: string | undefined): number | null {
  const valid = validExamDate(value);
  if (!valid) return null;
  const [year = 0, month = 0, day = 0] = valid.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  return Math.floor((date.getTime() - date.getTimezoneOffset() * 60_000) / 86_400_000);
}

/** A local day as it is stored, today by default. */
export function todayInputValue(now = new Date()): string {
  const month = `${now.getMonth() + 1}`.padStart(2, '0');
  const day = `${now.getDate()}`.padStart(2, '0');
  return `${now.getFullYear()}-${month}-${day}`;
}

/** Validate a new or active plan without changing historical dates in saved data. */
export function activeExamDate(value: unknown, today = todayInputValue()): string | undefined {
  const date = validExamDate(value);
  return date && date >= today ? date : undefined;
}

function resolveExamSettings(
  own: ExamSettings,
  parentId: string | null | undefined,
  folders: readonly Folder[],
  today: string,
  ownDate: (value: unknown) => string | undefined
): ExamSettings & { inheritedFrom?: string } {
  let examDate = ownDate(own.examDate);
  let examCapacity = validExamCapacity(own.examCapacity);
  let dateFrom: string | undefined;
  let paceFrom: string | undefined;
  if ((!examDate || !examCapacity) && parentId) {
    for (const folder of [...pathOf(folders, parentId)].reverse()) {
      const folderDate = activeExamDate(folder.examDate, today);
      const folderCapacity = validExamCapacity(folder.examCapacity);
      if (!examDate && folderDate) {
        examDate = folderDate;
        dateFrom = folder.name;
      }
      if (!examCapacity && folderCapacity) {
        examCapacity = folderCapacity;
        paceFrom = folder.name;
      }
      if (examDate && examCapacity) break;
    }
  }
  // The form shows the source under the date, so it names the date's folder, or the pace's when there is no date.
  const inheritedFrom = examDate ? dateFrom : paceFrom;
  return {
    ...(examDate ? { examDate } : {}),
    ...(examCapacity ? { examCapacity } : {}),
    ...(inheritedFrom ? { inheritedFrom } : {})
  };
}

/** The effective exam settings for a set: its own first, then the nearest folder above it. */
export function examSettingsForSet(
  set: { examDate?: string; examCapacity?: number; folderId?: string | null },
  folders: readonly Folder[],
  today = todayInputValue()
): ExamSettings & { inheritedFrom?: string } {
  return resolveExamSettings(set, set.folderId, folders, today, (value) => activeExamDate(value, today));
}

/**
 * The effective exam settings for a folder: its own first, then the nearest ancestor folder.
 * A folder's own passed date stays on show so it can be removed.
 */
export function examSettingsForFolder(folder: Folder, folders: readonly Folder[], today = todayInputValue()): ExamSettings & { inheritedFrom?: string } {
  return resolveExamSettings(folder, effectiveParentOf(folders, folder.id), folders, today, validExamDate);
}

/** What the link to an exam plan says: the plan in short, or an offer to make one. */
export function examLabel(plan: ExamSettings): string {
  const perDay = plan.examCapacity ? `${plan.examCapacity} ${plan.examCapacity === 1 ? 'review' : 'reviews'} a day` : null;
  if (!plan.examDate) return perDay ?? 'Set exam date';
  if (!activeExamDate(plan.examDate)) return 'Exam date passed';
  const day = new Date(`${plan.examDate}T00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const left = examDay(plan.examDate)! - examDay(todayInputValue())!;
  return [`Exam ${day}`, left === 0 ? 'today' : `${left} ${left === 1 ? 'day' : 'days'} left`, perDay].filter(Boolean).join(' · ');
}

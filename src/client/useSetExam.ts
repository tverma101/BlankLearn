import { examSettingsForSet, validExamCapacity, activeExamDate } from './exam';
import type { Folder } from './folders';
import type { RecentQuiz } from './recent';

/**
 * The open set's exam-plan settings for the breadcrumb/supporting line.
 * Kept out of SetPage so App can use it without statically importing the
 * set screen (and every study mode it pulls in) into the first download.
 */
export function useSetExam(recent: readonly RecentQuiz[], openSetId: string | null, folders: readonly Folder[], updateRecent: (change: (list: RecentQuiz[]) => RecentQuiz[]) => void) {
  // Only a set sits below the top level, so only a set gets a trail (library › set › mode).
  const openSaved = recent.find((item) => item.id === openSetId);
  const openExam = openSaved
    ? {
        ...examSettingsForSet(openSaved, folders),
        // A pace set on the set is its own too, even when the date comes from a folder.
        own: activeExamDate(openSaved.examDate) !== undefined || validExamCapacity(openSaved.examCapacity) !== undefined
      }
    : undefined;
  const changeOpenExam = (change: { examDate?: string | null; examCapacity?: number | null }) => {
    if (!openSaved) return;
    updateRecent((list) =>
      list.map((row) => {
        if (row.id !== openSaved.id) return row;
        const next = { ...row };
        if (change.examDate === null) delete next.examDate;
        else {
          const examDate = activeExamDate(change.examDate);
          if (examDate) next.examDate = examDate;
        }
        if (change.examCapacity === null) delete next.examCapacity;
        else {
          const examCapacity = validExamCapacity(change.examCapacity);
          if (examCapacity) next.examCapacity = examCapacity;
        }
        return next;
      })
    );
  };
  return { openSaved, openExam, changeOpenExam };
}

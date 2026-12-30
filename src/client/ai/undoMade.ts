/** Undo for an item this chat made: it removes the item only while it is exactly as it was made. */
import type { Deck } from '../decks';
import type { Folder } from '../folders';
import type { Note } from '../notes';
import type { Quiz } from '../quizzes';
import type { AppTools } from './actions';

type Made = { kind: 'note'; item: Note } | { kind: 'quiz'; item: Quiz } | { kind: 'deck'; item: Deck } | { kind: 'folder'; item: Folder };

/** What the learner can change without the item's `updatedAt` (or a folder's `createdAt`, all `undoItem` looks at) showing it. */
function quietState(item: Note | Quiz | Deck | Folder): string {
  if ('parentId' in item) return JSON.stringify([item.name, item.color, item.parentId, item.examDate ?? null, item.examCapacity ?? null]);
  return JSON.stringify([item.folderId, 'setId' in item ? item.setId : null]);
}

/** Call when the item is made; the result undoes it, or returns false when the learner has changed it since. */
export function undoMade(app: Pick<AppTools, 'notes' | 'quizzes' | 'decks' | 'folders' | 'undoItem'>, { kind, item }: Made): () => boolean {
  const made = quietState(item);
  const all = (): readonly (Note | Quiz | Deck | Folder)[] => (kind === 'note' ? app.notes() : kind === 'quiz' ? app.quizzes() : kind === 'deck' ? app.decks() : app.folders());
  return () => {
    const now = all().find((other) => other.id === item.id);
    if (now && quietState(now) !== made) return false;
    return app.undoItem(kind, item.id, kind === 'folder' ? item.createdAt : item.updatedAt);
  };
}

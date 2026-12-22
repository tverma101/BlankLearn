/** Keyboard shortcuts in the study modes (Learn, Flashcards, quizzes, Review). */

/**
 * Whether a key press may drive a study mode: it must come from the mode's region
 * itself or the page body, never from a field or another panel such as Ask AI,
 * Settings or a dialog (#214).
 */
export function isStudyShortcutTarget(target: EventTarget | null, region: Element | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target === document.body || target === document.documentElement) return true;
  // After a cards retry, focus rests on the document panel into the choice
  // question; from there the 1-4 shortcuts must work as they did from the body.
  if (target === document.getElementById('document-panel')) return true;
  // The full-window modes restore focus to the gear when Settings closes.
  // Permit that one closed control from the same mode, not an open panel or
  // an unrelated dialog (the normal region guard still excludes other fields).
  const frame = region?.closest('.play');
  if (frame && target.matches('button[aria-label="Settings"][aria-expanded="false"]') &&
      target.closest('.play-bar')?.parentElement === frame &&
      !document.querySelector('[role="dialog"][aria-modal="true"]')) return true;
  if (!region?.contains(target)) return false;
  const editable = target as HTMLElement;
  return !editable.isContentEditable && !target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}

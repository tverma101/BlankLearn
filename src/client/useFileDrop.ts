import { useEffect, useRef, useState } from 'react';
import type { FileDrop } from './sourceFiles';

type Dragging = { dataTransfer: Pick<DataTransfer, 'types'> | null };
const hasFiles = (event: Dragging) => Array.from(event.dataTransfer?.types ?? []).includes('Files');

/**
 * A picture dragged from the page itself also counts as a file to the browser,
 * but the app already has it. The mouse only moves again once a drag is over,
 * which covers a dragged element that left the page before its dragend.
 */
let fromThisPage = false;
globalThis.window?.addEventListener('dragstart', () => (fromThisPage = true), true);
for (const over of ['dragend', 'pointermove', 'pointerdown']) globalThis.window?.addEventListener(over, () => (fromThisPage = false), true);

/** Whether a drag brings files in from outside the app. */
export const bringsFiles = (event: Dragging): boolean => !fromThisPage && hasFiles(event);

/** What a drop event holds, read before the browser empties it. */
export const takeDrop = (data: Pick<DataTransfer, 'files' | 'items'>): FileDrop => ({
  files: [...data.files],
  entries: [...(data.items ?? [])].flatMap((item) => item.webkitGetAsEntry?.() ?? [])
});

/**
 * Files dropped anywhere on the page. A drop zone under the pointer keeps its
 * own drop (it calls preventDefault); elsewhere the browser would leave the
 * app to open the file, so that never happens, whether or not `onDrop` is set.
 */
export function useFileDrop(onDrop: ((drop: FileDrop) => void) | null): boolean {
  const [dragging, setDragging] = useState(false);
  const latest = useRef(onDrop);
  latest.current = onDrop;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      const taken = event.defaultPrevented;
      event.preventDefault();
      if (!latest.current || !bringsFiles(event)) {
        if (!taken && event.dataTransfer) event.dataTransfer.dropEffect = 'none';
        return;
      }
      setDragging(true);
      // dragover repeats while files hover; leaving the window just stops it.
      clearTimeout(timer);
      timer = setTimeout(() => setDragging(false), 400);
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      clearTimeout(timer);
      setDragging(false);
      if (event.defaultPrevented) return;
      event.preventDefault();
      if (event.dataTransfer && bringsFiles(event)) latest.current?.(takeDrop(event.dataTransfer));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, []);
  return dragging;
}

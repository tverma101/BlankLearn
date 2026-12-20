import { useEffect, useRef, useState } from 'react';
import type { FileDrop } from './sourceFiles';

const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');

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
      if (!latest.current) {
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
      if (event.dataTransfer) latest.current?.(takeDrop(event.dataTransfer));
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

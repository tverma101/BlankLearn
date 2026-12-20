/**
 * The pictures kept in a note (a photo or a scanned PDF added to the
 * library), ready to send to the learner's own AI. They were resized and
 * redrawn when they were added, so they carry no camera or location details.
 */

import { mediaDataUrl, mediaIdsIn } from '../media';
import { noteTitle, type Note } from '../notes';
import { MAX_IMAGES_PER_MESSAGE } from './chat';
import type { ChatImagePart } from './providers';
import { referenceFromPhoto, type AiReference } from './references';

function picturePart(id: string): ChatImagePart | null {
  const match = /^data:([^;]+);base64,(.+)$/.exec(mediaDataUrl(id) ?? '');
  return match ? { mime: match[1] as string, data: match[2] as string } : null;
}

/** Up to `max` of a note's pictures from `from` on, and how many it holds in all. */
export function notePictures(body: string, max = MAX_IMAGES_PER_MESSAGE, from = 0): { images: ChatImagePart[]; total: number } {
  const ids = mediaIdsIn([body]);
  return { images: ids.slice(from, from + max).flatMap((id) => picturePart(id) ?? []), total: ids.length };
}

/** An attached note's pictures as a source for one request; null when it has none. */
export function referenceFromNotePictures(note: Pick<Note, 'title' | 'body'>): AiReference | null {
  const { images, total } = notePictures(note.body);
  if (!images.length) return null;
  const title = noteTitle(note);
  return referenceFromPhoto(total > images.length ? `${title} (first ${images.length} of ${total} pictures)` : title, images, images.reduce((n, part) => n + Math.floor((part.data.length * 3) / 4), 0));
}

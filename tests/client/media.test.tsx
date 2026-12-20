// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildFullBackup } from '../../src/client/backup';
import MdBody from '../../src/client/components/MdBody';
import { firstMediaReference, mediaAssetsForMarkdown, mediaDataUrl, mediaIdsIn, mediaKey, occlusionMarkdown, parseMediaReference, preparePicture, restoreMediaAssets, saveMedia } from '../../src/client/media';
import { sweepOrphanMedia } from '../../src/client/mediaSweep';
import { buildBackup, parseBackup } from '../../src/client/cardIO';
import { applyCardEdits } from '../../src/core/facts';
import { persist, resetSaveHealth, retryUnsaved, unsavedEntries } from '../../src/client/saveHealth';
import { clientStorage } from '../../src/client/clientStorage';

const imageFile = () => new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], 'cell diagram.png', { type: 'image/png' });

beforeEach(() => {
  localStorage.clear();
  resetSaveHealth();
});
afterEach(cleanup);

describe('card media (#286)', () => {
  it('refuses a tiny file whose header claims enormous dimensions, before any decode', async () => {
    // A flat-colour 50,000 x 50,000 PNG compresses to almost nothing, but
    // decoding it would allocate gigabytes. The header alone must refuse it.
    const decode = vi.fn(async () => {
      throw new Error('must not be called');
    });
    const original = globalThis.createImageBitmap;
    globalThis.createImageBitmap = decode as typeof createImageBitmap;
    try {
      const pngHeader = (width: number, height: number) => {
        const bytes = new Uint8Array(33);
        bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
        bytes.set([0, 0, 0, 13], 8);
        bytes.set([73, 72, 68, 82], 12); // IHDR
        const view = new DataView(bytes.buffer);
        view.setUint32(16, width);
        view.setUint32(20, height);
        return bytes;
      };
      const bomb = new File([pngHeader(50_000, 50_000)], 'huge.png', { type: 'image/png' });
      await expect(saveMedia(bomb, 'huge.png')).rejects.toThrow(/dimensions|too large/i);
      expect(decode).not.toHaveBeenCalled();

      const jpeg = (width: number, height: number) => {
        const bytes = new Uint8Array(24);
        bytes.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08], 0); // SOI, SOF0
        const view = new DataView(bytes.buffer);
        view.setUint16(7, height);
        view.setUint16(9, width);
        return bytes;
      };
      const jpegBomb = new File([jpeg(40_000, 40_000)], 'huge.jpg', { type: 'image/jpeg' });
      await expect(saveMedia(jpegBomb, 'huge.jpg')).rejects.toThrow(/dimensions|too large/i);
      expect(decode).not.toHaveBeenCalled();
    } finally {
      globalThis.createImageBitmap = original;
    }
  });

  it('still stores an image with ordinary dimensions when decoding is unavailable', async () => {
    const bytes = new Uint8Array(33);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
    bytes.set([0, 0, 0, 13], 8);
    bytes.set([73, 72, 68, 82], 12);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, 800);
    view.setUint32(20, 600);
    const saved = await saveMedia(new File([bytes], 'photo.png', { type: 'image/png' }), 'photo.png');
    expect(saved.markdown).toMatch(/^!\[photo\]\(media:/);
  });

  it('refuses to store a photo unredrawn when this browser cannot encode it', async () => {
    const bytes = new Uint8Array(33);
    bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
    bytes.set([0, 0, 0, 13], 8);
    bytes.set([73, 72, 68, 82], 12);
    const view = new DataView(bytes.buffer);
    view.setUint32(16, 400);
    view.setUint32(20, 300);
    await expect(preparePicture(new File([bytes], 'photo.png', { type: 'image/png' }), 'photo.png')).rejects.toThrow(/prepare that picture|JPEG or PNG/);
  });

  it('stores an image as a local media asset and includes it in a full backup', async () => {
    const saved = await saveMedia(imageFile(), 'cell diagram.png');
    expect(saved.markdown).toMatch(/^!\[cell diagram\]\(media:[a-z0-9]{6,24}\)$/);
    expect(mediaDataUrl(saved.id)).toMatch(/^data:image\/png;base64,/);

    const backup = JSON.parse(buildFullBackup(new Date('2026-01-01T00:00:00Z'))) as { entries: Record<string, string> };
    expect(typeof backup.entries[mediaKey(saved.id)]).toBe('string');
  });

  it('keeps an image unsaved-but-retryable when storage is full instead of throwing a raw quota error', async () => {
    // localStorage mode (no IndexedDB here): a refused write must follow the
    // app-wide path — the work stays pending for the "Not saved" banner —
    // rather than surfacing the browser's quota exception in the card editor.
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    let saved: Awaited<ReturnType<typeof saveMedia>>;
    try {
      saved = await saveMedia(imageFile(), 'cell diagram.png');
    } finally {
      spy.mockRestore();
    }
    expect(saved!.markdown).toMatch(/media:[a-z0-9]{6,24}/);
    expect(Object.keys(unsavedEntries())).toEqual([mediaKey(saved!.id)]);
    expect(mediaDataUrl(saved!.id)).toBeNull();
    expect(await retryUnsaved()).toBe(true);
    expect(mediaDataUrl(saved!.id)).toMatch(/^data:image\/png;base64,/);
    resetSaveHealth();
  });

  it('sweeps images no card references and keeps the ones still referenced', async () => {
    const kept = await saveMedia(imageFile(), 'kept.png');
    const orphaned = await saveMedia(imageFile(), 'orphaned.png');
    // Backdate both past the grace window so only references decide.
    for (const id of [kept.id, orphaned.id]) {
      const entry = JSON.parse(clientStorage.getItem(mediaKey(id))!) as { at?: number };
      clientStorage.setItem(mediaKey(id), JSON.stringify({ ...entry, at: 0 }));
    }
    clientStorage.setItem('blanklearn:set:v1:abc12345', JSON.stringify({ edits: { added: [{ term: kept.markdown, definition: 'Kept' }] } }));

    expect(sweepOrphanMedia()).toBe(1);
    expect(mediaDataUrl(kept.id)).toMatch(/^data:image\/png;base64,/);
    expect(mediaDataUrl(orphaned.id)).toBeNull();

    // A reference that exists only in a not-yet-saved write still protects its image.
    const pending = await saveMedia(imageFile(), 'pending.png');
    const entry = JSON.parse(clientStorage.getItem(mediaKey(pending.id))!) as { at?: number };
    clientStorage.setItem(mediaKey(pending.id), JSON.stringify({ ...entry, at: 0 }));
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });
    try {
      expect(persist('blanklearn:set:v1:def67890', () => JSON.stringify({ term: pending.markdown }))).toBe(false);
    } finally {
      spy.mockRestore();
    }
    expect(sweepOrphanMedia()).toBe(0);
    expect(mediaDataUrl(pending.id)).toMatch(/^data:image\/png;base64,/);
  });

  it('keeps a just-saved image the sweep cannot yet tell apart from one still being labelled', async () => {
    const fresh = await saveMedia(imageFile(), 'fresh.png');
    expect(sweepOrphanMedia()).toBe(0);
    expect(mediaDataUrl(fresh.id)).toMatch(/^data:image\/png;base64,/);
  });

  it('sweeps only the named pictures, so an older draft image elsewhere survives a delete', async () => {
    const deleted = await saveMedia(imageFile(), 'deleted.png');
    const draft = await saveMedia(imageFile(), 'draft.png');
    const shared = await saveMedia(imageFile(), 'shared.png');
    // The draft's picture is old and unreferenced in storage, as an unsaved
    // draft's would be; a whole-store sweep would take it.
    const entry = JSON.parse(clientStorage.getItem(mediaKey(draft.id))!) as { at?: number };
    clientStorage.setItem(mediaKey(draft.id), JSON.stringify({ ...entry, at: 0 }));
    clientStorage.setItem('blanklearn:set:v1:abc12345', JSON.stringify({ edits: { added: [{ term: shared.markdown, definition: 'Still used' }] } }));

    // Named pictures are swept even when fresh; a still-referenced one stays.
    expect(sweepOrphanMedia(mediaIdsIn([`${deleted.markdown} ${shared.markdown}`]))).toBe(1);
    expect(mediaDataUrl(deleted.id)).toBeNull();
    expect(mediaDataUrl(shared.id)).toMatch(/^data:image\/png;base64,/);
    expect(mediaDataUrl(draft.id)).toMatch(/^data:image\/png;base64,/);
  });

  it('keeps code and math delimiters in a filename out of the alt text', async () => {
    const saved = await saveMedia(imageFile(), 'cost $5 and $10 `v2`.png');
    expect(saved.markdown).toMatch(/^!\[cost 5 and 10 v2\]\(media:[a-z0-9]{6,24}\)$/);
  });

  it('round-trips card images through a single-set backup', async () => {
    const saved = await saveMedia(imageFile(), 'cell diagram.png');
    const media = mediaAssetsForMarkdown([saved.markdown]);
    const text = buildBackup({
      title: 'Bio',
      sourceMarkdown: '# Bio\n\nA diagram.',
      difficulty: 45,
      edits: {},
      cards: [{ id: 'card_test', kind: 'definition', term: saved.markdown, definition: 'Mitochondria', context: '', line: 1 }],
      media
    });
    const parsed = parseBackup(text);
    expect(parsed?.media?.[mediaKey(saved.id)]).toBe(media[mediaKey(saved.id)]);

    localStorage.clear();
    restoreMediaAssets(parsed?.media);
    expect(mediaDataUrl(saved.id)).toMatch(/^data:image\/png;base64,/);
  });

  it('renders a stored image and its occlusion rectangle without a network URL', async () => {
    const saved = await saveMedia(imageFile(), 'cell diagram.png');
    const markdown = occlusionMarkdown(saved.id, { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
    const { container } = render(<MdBody>{markdown}</MdBody>);
    expect(screen.getByAltText('Hidden label').getAttribute('src')).toMatch(/^data:image\//);
    const overlay = container.querySelector('.media-occlusion') as HTMLElement;
    expect(overlay.style.left).toBe('10%');
    expect(overlay.style.width).toBe('30%');
  });

  it('keeps separate labelled occlusion boxes as valid study cards', () => {
    const id = 'abcdef12';
    const cards = applyCardEdits([], {
      added: [
        { term: occlusionMarkdown(id, { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }), definition: 'Mitochondria' },
        { term: occlusionMarkdown(id, { x: 0.5, y: 0.5, w: 0.2, h: 0.2 }), definition: 'Nucleus' }
      ]
    });
    expect(cards).toHaveLength(2);
  });

  it('keeps edge-aligned masks inside the image after rounding', () => {
    const markdown = occlusionMarkdown('abcdef12', { x: 0.12345, y: 0.12345, w: 0.87655, h: 0.87655 });
    const parsed = parseMediaReference(markdown.match(/media:[^)]+/)?.[0]);
    expect(parsed?.box).toBeTruthy();
    expect((parsed?.box?.x ?? 0) + (parsed?.box?.w ?? 0)).toBeLessThanOrEqual(1);
    expect((parsed?.box?.y ?? 0) + (parsed?.box?.h ?? 0)).toBeLessThanOrEqual(1);
  });

  it('resolves titled media references in sweeps, exports and rendering (W3-11)', async () => {
    const saved = await saveMedia(imageFile(), 'titled.png');
    const titled = `![caption](media:${saved.id} "a pictured cell")`;
    // The store patterns mirror the share warning: a titled reference is a
    // real reference, so its payload rides along and is kept by sweeps.
    expect(Object.keys(mediaAssetsForMarkdown([titled]))).toEqual([mediaKey(saved.id)]);
    expect(firstMediaReference(titled)).toEqual({ id: saved.id });
    const titledBox = `![caption](media:${saved.id}#0.1,0.2,0.3,0.4 "hidden")`;
    expect(firstMediaReference(titledBox)).toEqual({ id: saved.id, box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } });
    expect(Object.keys(mediaAssetsForMarkdown([titledBox]))).toEqual([mediaKey(saved.id)]);
    expect(mediaIdsIn([titled])).toEqual([saved.id]);
    // Backdated past the fresh grace: only the titled reference keeps it.
    const entry = JSON.parse(clientStorage.getItem(mediaKey(saved.id))!) as { at?: number };
    clientStorage.setItem(mediaKey(saved.id), JSON.stringify({ ...entry, at: 0 }));
    clientStorage.setItem('blanklearn:set:v1:abc12345', JSON.stringify({ edits: { added: [{ term: titled, definition: 'Kept' }] } }));
    expect(sweepOrphanMedia()).toBe(0);
    expect(mediaDataUrl(saved.id)).toMatch(/^data:image\/png;base64,/);
  });

  it('parses valid occlusion references and ignores malformed rectangles', () => {
    expect(parseMediaReference('media:abcdef12#0.1,0.2,0.3,0.4')).toEqual({ id: 'abcdef12', box: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 } });
    expect(parseMediaReference('media:abcdef12#0.9,0.9,0.3,0.4')).toEqual({ id: 'abcdef12' });
    expect(parseMediaReference('https://example.com/x.png')).toBeNull();
  });
});

// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { clientStorage, flushClientStorage, initClientStorage } from '../../src/client/clientStorage';
import { mediaAssetsForMarkdown, mediaKey, restoreMediaAssets, sweepOrphanMediaSoon } from '../../src/client/media';
import { sweepOrphanMedia } from '../../src/client/mediaSweep';

it('sweeps a removed card picture after its write journal clears without losing shared or undo media', async () => {
  await initClientStorage();
  const removed = 'removed01';
  const shared = 'shared001';
  const payload = JSON.stringify({ v: 1, mime: 'image/png', data: 'AAAA', at: 1 });
  const progressKey = 'blanklearn:set:v1:cardtest01';
  const before = JSON.stringify({ edits: { added: [{ term: '![a](media:removed01) ![b](media:shared001)', definition: 'A' }] } });
  clientStorage.setItem(mediaKey(removed), payload);
  clientStorage.setItem(mediaKey(shared), payload);
  clientStorage.setItem(progressKey, before);
  clientStorage.setItem('blanklearn:notes:v1', JSON.stringify([{ id: 'notetest01', body: '![b](media:shared001)' }]));
  await flushClientStorage();
  const undoAssets = mediaAssetsForMarkdown([before]);
  clientStorage.setItem(progressKey, JSON.stringify({ edits: { added: [] } }));
  expect(sweepOrphanMedia([removed, shared])).toBe(0); // the pending journal still protects the old card
  sweepOrphanMediaSoon([removed, shared]);
  await waitFor(() => expect(clientStorage.getItem(mediaKey(removed))).toBeNull());
  expect(clientStorage.getItem(mediaKey(shared))).toBe(payload);
  restoreMediaAssets(undoAssets);
  clientStorage.setItem(progressKey, before);
  await flushClientStorage();
  expect(clientStorage.getItem(mediaKey(removed))).toBe(payload);
  expect(sweepOrphanMedia([removed, shared])).toBe(0);
});

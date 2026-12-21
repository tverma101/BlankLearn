// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { SetCardList } from '../../src/client/components/StudySet';
import { loadProgress } from '../../src/client/studyStore';
import { mediaKey, saveMedia } from '../../src/client/media';
import { parseBackup } from '../../src/client/cardIO';
import { extractCards } from '../../src/core/facts';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

it('includes pictures in the original set notes even when no flashcard uses them', async () => {
  const photo = (name: string) => saveMedia(new File([new Uint8Array([137,80,78,71,13,10,26,10])], name, { type: 'image/png' }), name);
  const sourcePicture = await photo('lecture diagram.png');
  const unrelatedPicture = await photo('private other note.png');
  const sourceMarkdown = '# Biology\n\n- **Mitochondria**: Organelle that produces energy.\n\n' + sourcePicture.markdown + '\n';
  const cards = extractCards(sourceMarkdown);
  expect(cards.length).toBeGreaterThan(0);
  expect(cards.every(c => !c.term.includes(sourcePicture.id) && !c.definition.includes(sourcePicture.id))).toBe(true);
  const made = vi.fn((_blob: Blob) => 'blob:backup');
  class DownloadURL extends URL { static createObjectURL = made; static revokeObjectURL = vi.fn(); }
  vi.stubGlobal('URL', DownloadURL);
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  render(<SetCardList title="Biology" difficulty={45} study={{
    setId: 'biology', source: { sourceMarkdown }, cards, cardsError: null, progress: loadProgress('biology'),
    updateProgress: () => {}, waitForCards: async () => cards, reload: () => {}
  }} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
  fireEvent.click(screen.getByRole('button', { name: 'Download set backup .json' }));
  await waitFor(() => expect(made).toHaveBeenCalledTimes(1));
  const blob = made.mock.calls[0]![0];
  const text = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsText(blob);
  });
  const backup = parseBackup(text);
  expect(backup?.sourceMarkdown).toBe(sourceMarkdown);
  expect(backup?.media?.[mediaKey(sourcePicture.id)]).toBeTruthy();
  expect(backup?.media?.[mediaKey(unrelatedPicture.id)]).toBeUndefined();
});

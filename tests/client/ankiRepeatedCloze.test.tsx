// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { unzipSync, zipSync } from 'fflate';
import initSqlJs from 'sql.js';
import { afterEach, expect, it, vi } from 'vitest';
import ImportPanel from '../../src/client/components/ImportPanel';

afterEach(cleanup);

it('imports every answer in a cloze card with several deletions of the same number', async () => {
  const files = unzipSync(new Uint8Array(readFileSync('tests/fixtures/import/anki-bio.apkg')));
  const SQL = await initSqlJs();
  const db = new SQL.Database(files['collection.anki2']);
  db.run('UPDATE notes SET flds = ? WHERE id = ?', [
    '{{c1::DNA::molecule}} pairs {{c1::adenine}} with {{c2::thymine}}.\x1fBase pairing.',
    1700000001005
  ]);
  files['collection.anki2'] = new Uint8Array(db.export());
  db.close();

  const onImportMany = vi.fn();
  render(<ImportPanel actionLabel={(n) => `Add ${n} cards`} onImport={() => {}} onImportMany={onImportMany} onCancel={() => {}} />);
  const file = new File([new Uint8Array(zipSync(files))], 'repeated-cloze.apkg');
  fireEvent.change(screen.getByLabelText('Cards file'), { target: { files: [file] } });
  fireEvent.click(await screen.findByRole('button', { name: 'Add 6 cards' }));

  expect(onImportMany).toHaveBeenCalledTimes(1);
  const cards = onImportMany.mock.calls[0]![0][1].cards;
  expect(cards).toContainEqual({
    term: '______ (molecule) pairs ______ with thymine.',
    definition: 'DNA · adenine · Base pairing.'
  });
  expect(cards).toContainEqual({
    term: 'DNA pairs adenine with ______.',
    definition: 'thymine · Base pairing.'
  });
});

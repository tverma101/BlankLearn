# Import fixtures (#283)

Real sample files for the importers in `src/client/importFiles.ts`, used by
`tests/client/importFiles.test.ts` and `tests/client/importPanel.test.tsx`.
Regenerate them (Python 3 standard library only) with:

```
python3 tests/fixtures/import/make-fixtures.py
```

| File | What it is |
|---|---|
| `anki-bio.apkg` | A zip with a real SQLite `collection.anki2` (schema 11: `col` models/decks JSON, `notes`, `cards`), a `media` map and one media file. Two nested decks (`Biology::Cell energy`, `…::Respiration`) with Basic and Cloze notes (one with a hint), one empty-backed note and one card-less note — both must be reported skipped, the media file with them. |
| `anki-many.apkg` | 301 notes in one deck, forcing interior SQLite pages, plus one 5,000-character field, forcing overflow pages. |
| `obsidian-vault.zip` | Markdown files in nested folders (one titled by its first heading, one by file name, one Notion-style name with a trailing page id), plus a PNG and an empty file, both skipped. |
| `quizlet-export.txt` | Quizlet Export text (Tab between term and definition, newlines between cards) with one separator-less line that must be reported skipped. |

The `.apkg` contents were authored for the fixture (no deck was downloaded);
the generator builds them with `sqlite3` and `zipfile` exactly as Anki writes
a schema-11 export.

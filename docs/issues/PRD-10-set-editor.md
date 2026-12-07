# PRD-10: Edit, import and export a set's cards

**Labels:** product, client · **Milestone:** M2 · **Depends on:** ENG-8, PRD-2

## Problem
Extraction will sometimes pick a bad card or miss one. Learners also arrive with cards from other tools.

## Proposal
- **Edit:** the set page card list is editable in place: front, back, star, delete, add a card, reorder by drag or keyboard. Edits never change the notes; they are stored as overrides on the extracted cards, keyed by fact id.
- **Import** (paste or file): term/definition separated by Tab, comma, or a custom string; cards separated by newline, semicolon, or a custom string. Live preview of the parsed cards before saving. Also accepts CSV with a header row and Anki plain-text export.
- **Export:** CSV, tab-separated text, Anki cloze (exists today) and the whole set as JSON (notes + cards + progress) for backup or sharing by file.
- A set can have notes, cards, or both. An import-only set has no notes mode.

## Acceptance
- Round-trip: export then import gives the same cards.
- Import preview handles quoted CSV fields with commas and newlines.
- Deleting a card asks once and can be undone.

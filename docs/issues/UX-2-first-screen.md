# UX-2: Replace the empty paste screen

**Labels:** ux · **Status:** B chosen 2026-12-06 and built (uncommitted); C remains the long-term target after PRD-2 and PRD-3 · **Related:** PRD-1, PRD-2

## Problem
The empty state is a 600px textarea beside a rail full of disabled buttons ("Generate blanks", "New exercise", "Clear all"). It reads as a form, not a study tool, and the user called it horrible.

## Options (mockups in `docs/mockups/first-screen/`, same fonts and Graphite colours)
- **A · Upload-first landing:** no rail until a quiz exists. One centred drop zone (paste, or drop a file), difficulty as five segmented pills, "Try a sample" link. Pasting starts the quiz.
- **B · Keep the rail, fix the inside:** the rail holds only difficulty. Smaller drop zone plus cards for the sample and recent quizzes.
- **C · Learning-app shell:** the app opens on "Today" (blanks due, Start review), with an add-notes bar and a library list. Depends on PRD-2 and PRD-3.

A is shippable now. B needs PRD-2 for "recent". C needs PRD-2 and PRD-3.

## Built (B)
- Rail reserved for navigation (2026-12-06 feedback): difficulty moved to a collapsed "Difficulty: <level>" option; Edit notes and Regenerate live in the quiz page.
- Screenshots: `docs/mockups/first-screen/B-built-desktop.png`, `B-built-light.png`, `B-built-phone.png`.
- Recent quizzes are an interim slice of PRD-2: `src/client/recent.ts`, max five, the sample excluded, a score kept only at the same difficulty, and "Clear history" wipes recents plus the saved session.
- File input is PRD-1 phase 1 (.md/.txt, BOM/CRLF stripped, 100 KB and binary checks).

## Acceptance
- No disabled buttons on the first screen.
- Paste, drop and file-picker all reach a quiz in one action.
- Keyboard and screen-reader operable. Phone layout checked at 390px.

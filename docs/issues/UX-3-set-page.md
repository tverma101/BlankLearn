# UX-3: Set page and mode navigation

**Labels:** ux · **Milestone:** M2 · **Depends on:** PRD-2 · **Mockup:** `docs/mockups/roadmap/set.png`

## Problem
Today the only screen is the cloze exercise. With several modes per set, learners need a home for a set that says what is in it and offers each mode once.

## Proposal
- **Rail** (navigation only): `new quiz`, `library`, `review` with a due count, then the open set and its progress.
- **Set page:** crumb `// library / <set>`, lowercase bold title, a meta line (source, card count, last studied), then the modes as one row of bracket links: `[notes] [flashcards] [learn] [test] [match]`. The active mode is ink-filled.
- Below: a `cards` heading, a `====` rule and the card list as dotted leader rows (front ····· back, star, `[edit]`), with `[add card]` and `[import]` at the end. Long lists virtualise after 200 rows.
- The first screen's `pick up` list links to set pages instead of reopening the cloze directly.
- Phone: modes become a horizontally scrollable row; card rows wrap as the recents do today.

## Acceptance
- Every mode reachable in one click from the set page and from the rail.
- Mode links are a `nav` with `aria-current` on the active mode.

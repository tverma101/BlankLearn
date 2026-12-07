# UX-4: Flashcards screen

**Labels:** ux · **Milestone:** M3 · **Depends on:** PRD-6 · **Mockup:** `docs/mockups/roadmap/flashcards.png`

## Proposal
- One large card in the document column (about 16:10, max 760px). Front in 28px bold mono; the back may carry the source sentence in smaller grey text.
- Flip with a quick vertical fade (no 3D spin; respects reduced motion).
- Under the card: `← still learning` and `know →` as the only two buttons, with counts; a thin progress rule with `12 / 40` on the right.
- Page tools under the title, like the quiz screen: `[options]` (front side, shuffle, starred only) and `[restart]`.
- Round end: two numbers (know, still learning), then `[study 8 still learning]` as the one primary action.
- Keyboard hints in the meta line, once: `space flip · ← → sort · s star`.

## Acceptance
- The card text never overflows; long backs scroll inside the card.
- Tested at 390px wide: buttons are at least 44px tall and reachable by thumb.

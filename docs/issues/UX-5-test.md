# UX-5: Practice test screen

**Labels:** ux · **Milestone:** M4 · **Depends on:** PRD-8 · **Mockup:** `docs/mockups/roadmap/test.png`

## Proposal
- **Before:** an options panel like difficulty: `questions 20`, type toggles `[written] [choice] [true/false] [matching]`, `answer with term`. One primary `start test`.
- **Paper:** one column. Each question is a numbered section (`01`, `02`…) with its type in the meta line and a dashed separator. Choice options are full-width rows with `a`–`d` keys; true/false is two rows; matching is a two-column list with a letter select per cue; written is the same input as cloze blanks.
- A sticky footer shows `14 / 20 answered` and `submit`.
- **Results:** the ink score bar (as in notes mode), then the paper again with each question marked: green rule for right, red with the right answer beside it, plus the source sentence in grey. `[retake missed]` and `[new test]` in the result bar.

## Acceptance
- Questions are reachable with Tab; options with arrow keys inside a `radiogroup`.
- No answer or correctness is visible before submit.

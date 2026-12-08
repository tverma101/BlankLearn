# ENG-4: Stop blanking headings

**Status: Completed (2026-12-08).** The heading cap is zero by default and headings are protected from automatic blanks; the quality gate reports zero heading blanks on all eight fixtures. Closed as #5.

**Labels:** engine, quality · **Depends on:** ENG-1

## Problem
Headings get a context bonus of +4/+3/+2 (`headingContext` in `src/core/candidates.ts`), and `DEFAULT_MAX_BLANKS_PER_BLOCK.heading = 1`, so almost every heading is blanked. 3–5 per exercise on the sample: "Cellular ▢ feedback", "▢ + catabolic vs. endergonic…", "What ▢" ("oxygen becomes").

Headings are the retrieval cues that give the learner context. Blanking them removes the structure that makes the rest answerable. Their terms also stay visible as section titles, which feeds ENG-2.

## Proposal
- Set the heading cap to 0 by default, behind an explicit option such as `blankHeadings`.
- Keep the heading bonus only as a *signal*: a term named in a heading is a key concept, so boost its defining occurrence in the section body.

## Acceptance
- ENG-1 heading blanks = 0 by default. Key-fact recall does not drop.

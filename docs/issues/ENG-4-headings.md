# ENG-4: Stop blanking headings

**Labels:** engine, quality · **Depends on:** ENG-1

## Problem
Headings get a context bonus of +4/+3/+2 (`headingContext` in `src/core/candidates.ts`), and `DEFAULT_MAX_BLANKS_PER_BLOCK.heading = 1`, so almost every heading is blanked. 3–5 per exercise on the sample: "Cellular ▢ feedback", "▢ + catabolic vs. endergonic…", "What ▢" ("oxygen becomes").

Headings are the retrieval cues that give the learner context. Blanking them removes the structure that makes the rest answerable. Their terms also stay visible as section titles, which feeds ENG-2.

## Proposal
- Set the heading cap to 0 by default, behind an explicit option such as `blankHeadings`.
- Keep the heading bonus only as a *signal*: a term named in a heading is a key concept, so boost its defining occurrence in the section body.

## Acceptance
- ENG-1 heading blanks = 0 by default. Key-fact recall does not drop.

## Status on main 847620c (2026-12-07)

**Closed.** `npm run quality` reports `headingBlankCount 0` at all 40 fixture-by-difficulty points, and a heading source (`# Cellular respiration` plus a body sentence) blanks only the body term. `QUALITY GATE: PASS` with key-fact recall at difficulty >= 50 of 89/138 (0.645), matching the committed baseline. Full suite 801 passed.

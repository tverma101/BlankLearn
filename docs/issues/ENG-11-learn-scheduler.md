# ENG-11: Mastery model for learn rounds

**Labels:** engine, core · **Milestone:** M5 · **Depends on:** ENG-9, ENG-10 · **Related:** PRD-3

## Problem
A learn mode needs to decide which card to ask next, in which shape, and when a card is learned. Doing it in the client would make it untestable and nondeterministic.

## Proposal
A pure state machine in `src/core/learn.ts`:

```ts
type CardMastery = 0 | 1 | 2 | 3;   // new → recognised (choice right) → recalled (written right) → mastered (written right twice)
nextLearnRound(state, cards, seed) => { questions: LearnQuestion[] }   // 7 per round
applyLearnResult(state, result) => state
```

- New cards are asked as choice; recognised cards as written; a wrong answer drops one level (never below 1 once recognised) and requeues the card in the same round.
- A round mixes up to 2 new cards with cards in progress. The session ends when every card is mastered.
- Questions use ENG-9 builders and ENG-10 matching; answers stay on the server (SEC-1).
- `state` is plain JSON, saved with the set (PRD-2).

## Acceptance
- Unit tests with fixed seeds walk a 10-card set to completion; a deliberately wrong learner never finishes early.
- Same state and seed give the same next round.

## Change

<!-- Link the issue and describe the user-visible change. -->

## Verification

<!-- List the checks you ran and what they proved. For a bug, include steps and the observed result. Note any checks you could not run. -->

## Author checklist

<!-- Mark items that do not apply as N/A. -->
- [ ] I verified each bug from the code and a reachable runtime path.
- [ ] The change covers realistic user or caller inputs. Untrusted-input hardening covers the inputs required by the issue.
- [ ] The diff stays focused on the requested change. Any scope expansion has the owner’s agreement.
- [ ] Tests cover the changed behavior. Test and implementation changes stay proportional to the fix.

## Review rounds

<!-- At most two rounds (AGENTS.md). Human and subagent reviewers both report in this format. -->

**Round 1: findings**
<!-- One line per verified problem: `path:line`: problem → focused fix. Write "None" if clean. -->
- 

**Round 2: verification**
<!-- Skip if round 1 found nothing. Check only the core change and the round 1 findings; raise nothing new unless it blocks merging. -->
- Core change: works / broken
- Round 1 findings: fixed / open (list any open)

**Verdict:** Ready to merge / Needs changes

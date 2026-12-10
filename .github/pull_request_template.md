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

## Reviewer checklist

- [ ] Each finding identifies a verified problem and a focused fix.
- [ ] Review stayed within two passes. Once the core change works, say it is ready to merge and stop.

# 1016. A revert verified from git is approved unless a rollback hazard or its residue blocks it

- **Status:** Accepted
- **Date:** 2026-12-19
- **Deciders:** Marcin Polewski
- **Amends:** 1009

## Context

The bot never requests changes: it withholds its approval while a blocker or should-fix finding, or an open bot thread
of that severity, remains (`approvalFor` in `src/approval.ts`,
[ADR-1009](1009-a-clean-review-approves-the-pull-request.md)). Where its approver is set up, that approval meets the
ruleset's required approval ([ADR-1011](1011-the-approval-is-submitted-by-an-approver-app-that-can-write.md)), and the
consumers' rulesets also require every thread resolved.

- A revert restores code that was on the base branch before the commit it reverts, and that passed review when it
  landed. Reviewed as new code, each finding on it opens a thread, and a should-fix withholds the approval.
- [NCodeGroup/identity#1142](https://github.com/NCodeGroup/identity/pull/1142) reverts
  [NCodeGroup/identity#1141](https://github.com/NCodeGroup/identity/pull/1141), whose merge broke packing on `main`. The
  bot posted 1 should-fix and 4 nits, all on restored code. Replies to each thread and a re-review got the approval: an
  extra round of replies, a `/review` and the wait for it, at the moment a revert is most urgent, and five threads that
  are noise for the revert. The should-fix still named a real defect, a swapped assertion that the reverted change had
  fixed and the revert brings back.
- A revert isn't safe by itself. Since the reverted commit ran, a migration may have run, data may be stored in the
  shape it wrote, a version may be released, and other systems may rely on configuration it added.
- A pull request's title, description and commit messages are its text: data, which anyone can write to claim a revert.

## Decision

A revert that git verifies is reviewed for what undoing it risks and for what it adds, not for the code it brings back.

1. **Detected from git.** A line of a commit message in the pull request's range that starts with
   `This reverts commit <40-hex sha>` names a candidate; the title, the description and any other text never do. The
   revert is verified when the range names exactly one such commit, that commit is an ancestor of the merge base and has
   a parent, reverting it at the merge base against its first parent
   (`git merge-tree --write-tree --merge-base=<commit> <merge base> <parent>`) applies without a conflict and changes
   something, and the head's differences from that result, the residue, touch no line the revert restores.
2. **Notes.** On a verified revert, a finding on the code the revert brings back is a note: numbered B1, B2 and so on,
   listed in the summary comment under "This revert brings back" and in the check run, never posted as a thread or
   verified, and left out of the verdict and the approval. A finding is on that code when each of its places is within
   three lines of a line the revert restores, as the head has it, or in a file the revert restores as a whole, and none
   is on the residue: within three lines of a residue line or in a file the residue changes as a whole. Any other
   finding, such as one on a line neither the revert nor the residue changes, stays a finding. A re-review treats its
   findings the same way.
3. **Residue.** A finding on the residue is a finding, as in any review, and can block.
4. **Rollback check.** A verified revert gets one more reviewer call on each part of the diff, `rollback`, on Sonnet,
   outside the roster, with `prompts/rollback.md` as its charter: migrations and schemas undone, stored data and wire
   formats the reverted code may have written, versions, releases and tags moved back, and removed configuration that
   others may rely on. A re-review of a verified revert makes the call too, on the hunks it reviews, so a revert first
   verified at a re-review, and residue a later push adds, are checked as well. Its findings stay findings wherever they
   sit and can block. A rollback call that fails or is skipped leaves the review incomplete, so it doesn't approve.
5. **Fallback.** Anything else is a normal review. A pull request whose commit messages name no reverted commit gets no
   word about reverts; one whose candidate git can't verify gets a "Not reviewed as a revert" line with the reason,
   which names only the commit.

## Options considered

- Review a revert as new code and answer its threads. Rejected: every revert costs an extra round of replies and a
  re-review, and its threads are noise.
- Trust the title, the description or the commit message. Rejected: they are the pull request's text.
- Approve a verified revert without a review. Rejected: undoing a commit can break what the revert can't put back, and
  the residue is new code.
- Drop the findings on restored code. Rejected: restored code can carry a real defect, as the should-fix on
  [NCodeGroup/identity#1142](https://github.com/NCodeGroup/identity/pull/1142) shows.
- Verify a partial revert, or a revert of several commits. Rejected: each needs a rule for which restored lines count,
  so each gets a normal review; a later decision can widen this.
- A break-glass bypass on the consumers' rulesets. Not this repository's decision: it belongs to the project template
  ([NCodeGroup/project-template#1586](https://github.com/NCodeGroup/project-template/issues/1586)).
- Verification from git, notes, a review of the residue and a rollback check (chosen).

## Consequences

- A pure revert with no rollback hazard is approved by its first review, and the code it brings back still gets its
  findings, as notes a maintainer can take up in a pull request of its own.
- A verified revert costs one more reviewer call per part of its diff, and one more in each re-review.
- A revert of a merge commit is verified against its first parent, as GitHub's revert button and `git revert -m 1`
  make it; a revert against another parent leaves residue on restored lines and gets a normal review.
- A revert whose extra commit edits restored lines, such as reflowing them, is a partial revert by this rule and gets a
  normal review.
- The check needs the base branch's history in the checkout, which the engine's own fetch brings, and git 2.40 or
  later for `merge-tree --merge-base`; without either, the revert is unverified and gets a normal review.

## References

- `src/revert.ts` (`checkRevert`, `settleRestored`, `rollbackCharter`), `src/template-check.ts` (`gatherChecked`),
  `src/review.ts` (`runReviewers`, `finishReview`), `src/rereview.ts` (`reReview`), `src/results.ts` (`revertLine`),
  `src/approval.ts` (`approvalFor`), `prompts/rollback.md`
- [ADR-1009](1009-a-clean-review-approves-the-pull-request.md),
  [ADR-1011](1011-the-approval-is-submitted-by-an-approver-app-that-can-write.md)
- [#312](https://github.com/NCodeGroup/code-review/issues/312),
  [NCodeGroup/identity#1142](https://github.com/NCodeGroup/identity/pull/1142)

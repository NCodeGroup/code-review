---
description: Rolling a code-review release out to consumer repositories, and the checks that keep a rollout honest
applyTo: "**"
---

# Releasing and Rolling Out

These rules come from the v1.12.0 outage and the v1.12.1 and v1.12.2 rollouts. Each says what went wrong without it.

## Prove a release loads before a consumer pins it

- A pull request that bumps a consumer's pin never tests the new pin. `pull_request_target` and `issue_comment` run the
  review workflow from the default branch, so every check on the pull request ran the old release. v1.12.0's
  `action.yml` failed in "Set up job" with `Unrecognized named-value: 'vars'`, no step of any job that used it ran, and
  the failure showed only after the rollout pull requests merged.
- Before the first rollout pull request, push a throwaway branch of this repository whose workflow runs on `push` and
  has two jobs, each with a step `if: false` that `uses: NCodeGroup/code-review@<full sha>` with
  `variables: ${{ toJSON(vars) }}`. One job pins the new release and must load. The control pins a release known to fail
  to load, such as v1.12.0 (`f3f57ef6aa488e68377d1a6a634e10500148a164`), and must fail in "Set up job". A control that
  passes means the probe proves nothing. Delete the branch afterwards.
- Issue [#330](https://github.com/NCodeGroup/code-review/issues/330) asks for this as a CI job.

## Roll out and confirm

- Dependabot bumps the pin each week and `.github/workflows/code-review-auto-merge.yml` merges a minor or patch bump by
  itself. Roll a release out by hand only when it can't wait for Dependabot's cooldown, and only when the owner has
  authorized the exception.
- Use one branch name for the whole rollout, such as `update-ncode-review-<tag>`, so one query finds every pull request.
- A rollout is done when the default branches say so, not when the pull requests do. After the last one merges, read
  `.github/workflows/code-review.yml` on every non-archived repository's default branch, and project-template's
  `template/.github/workflows/code-review.yml` too, and confirm that both pins are the release's full commit SHA with
  its tag in the comment.

## A green review job isn't a review

- With no provider the job warns `No provider available: ... No review ran, and nothing was charged.` and succeeds, by
  design: [ADR-1015](../../docs/decisions/1015-bedrock-is-the-primary-provider-when-its-key-works.md) makes Bedrock the
  primary provider and the Claude API its fallback, and a run where both fail has no provider, which
  [docs/assurance-case.md](../../docs/assurance-case.md) lists under fail-safe defaults. To know a review ran, find
  `Provider:` in the job's log or the review comment that holds `ncode-review:head=<head sha>`.
- A repository that can't read the organization's secrets, such as `planning`, a private repository on GitHub Free,
  holds its own `NCODE_REVIEW_*` variable and secrets, and a change to them there is a change to that repository alone.

## The rules that gate a merge

- Check a repository's rules against the template's baseline, not against a snapshot you took yourself: from a clone of
  project-template, `./tools/Set-RepositoryBaseline.ps1 -All -Owner NCodeGroup -WhatIf` reads and changes nothing, and
  prints `merge gate: complete` for each repository whose rules hold. A private repository on GitHub Free can have no
  rulesets and no auto-merge, so a clean pull request there is merged directly once its checks pass.
- A push dismisses the approval and the last push needs its own, so comment `/review` once for each new head. A branch
  in the merge queue refuses a push with HTTP 409: a fix to it waits for the merge and goes in a pull request after it.
- The required approval comes from the NCode Review Approver after the review job runs, and GitHub never counts an
  author's approval of their own pull request, so a release that breaks the review job blocks every pull request that
  would repair it. Where no one else with write access can approve, the way out is to open the ruleset for that one pull
  request, and only when the owner has authorized it in the session. Read every rule that applies to the branch, the
  organization's too, first. Save the ruleset and keep the first copy. Set the required approvals to 0 and turn off the
  approval of the last push, since with approvals at 0 and the last push still needing one, the merge stays blocked.
  Make sure no other pull request of the repository has auto-merge on. Merge through the queue, restore the saved
  ruleset in a `finally`, read it back and compare it with the copy, one repository at a time, and stop on the first
  mismatch.

## Make an edit change only what it should

- A bulk edit states what it replaces: it matches the old text exactly, or normalizes it and compares it with the known
  text, and refuses to write when they differ. A rewrap that dropped the word "and" went into 24 pull requests whose
  description called it a rewrap.
- Refill a comment paragraph greedily to the width of the text around it, never past 120 columns, which
  project-template's check of rendered files enforces, and never short of it, which the conventions reviewer flags as
  an uneven fill.
- A pull request's description says what its diff does and nothing more.

## Check what you are told

- Read the result back from GitHub before reporting it: the file on the branch, the pull request's state, the ruleset. A
  script's own `ok`, or an "already current" line, means nothing until a read-back agrees.
- `gh` prints an error's JSON on stdout, so check `$LASTEXITCODE`, and read the first line of an error before giving a
  reason for it. A `jq` of `.[0] | "\(.number) \(.state)"` prints `null null` for an empty list, which a script then
  reads as a hit: select with `.[]`. `gh pr view --json` has no review threads; ask GraphQL for them.
- When `pwsh -File ... | Out-String` prints nothing, have the script write its result to a file and read the file.
- Don't edit a script and run it in the same parallel batch of tool calls: the run reads the old file.

## The editor

- Format-on-save with a formatter other than Biome rewrote the quotes and wrapping of `README.md`, `action.yml`,
  `docs/setup.md` and a test into a 99 KB diff that was never committed. `.vscode/settings.json` turns format-on-save
  off for this workspace, and `pnpm run format` formats. Before a commit, read `git diff --stat` for a diff that only
  changes quotes and wraps.

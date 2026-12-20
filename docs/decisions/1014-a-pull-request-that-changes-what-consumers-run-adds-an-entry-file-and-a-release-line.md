# 1014. A pull request that changes what consumers run adds an entry file and a Release line

- **Status:** Accepted
- **Date:** 2026-12-03
- **Deciders:** Marcin Polewski
- **Amends:** 1006, 1012
- **Refines:** [project-template ADR-0081](project-template/0081-changelog-entries-are-a-file-per-plan-and-the-merge-settles-the-version.md)

## Context

ADR-1012 fails a pull request that changes what a consumer runs until it adds a new release section to `CHANGELOG.md`,
so its merge always releases. The project template's
[ADR-0081](project-template/0081-changelog-entries-are-a-file-per-plan-and-the-merge-settles-the-version.md) has each
plan write its changelog entries to a file of its own, `changelog.d/<date>-<name>.md`, wherever `changelog.d/README.md`
exists, and never edit `CHANGELOG.md`, so plans that run at the same time don't conflict on it. When such a pull
request merges with a `Release:` line in its description, `.template/Publish-Release.ps1` in `tag-release.yml` tags the
merge commit with that version, or the next free one when another pull request took it first, and publishes the entry
files the merge added as the release's notes. Without a `Release:` line, the merge releases nothing and its entries wait
for the next release.

A plan that writes an entry file writes no release section, so ADR-1012's check alone would fail every plan that ships.

## Decision

Where `changelog.d/README.md` exists, a pull request that changes what a consumer runs passes CI's release check when it
adds an entry file that lists a change and its description has a `Release:` line, or when it adds a release section
newer than the base branch's, as ADR-1012 says.

- An entry file is a Markdown file directly in `changelog.d/`, other than `README.md`, that the pull request adds. It
  lists a change when it has a bullet or a numbered line, as `tools/release-notes.ts` counts one.
- The `Release:` line is read as `.template/Publish-Release.ps1` reads it: alone on its line, a version with no
  prerelease label.
- CI passes the pull request's description to `tools/release-check.ts` through the environment variable `PR_BODY`, from
  the event that started the run.
- The check doesn't compare the `Release:` version with the tags: the merge settles the version.
- Without `changelog.d/README.md`, the check is ADR-1012's.

## Options considered

1. Keep ADR-1012 as it is and delete `changelog.d/README.md`. Every template update adds the file again, and plans that
   run at the same time keep conflicting on `CHANGELOG.md` and renumbering.
2. Require an entry file alone. A merge without a `Release:` line releases nothing, which is the failure of
   [#245](https://github.com/NCodeGroup/code-review/pull/245) that ADR-1012 closed.
3. Read the description through GitHub's API when the check runs, so an edit counts on a re-run. It adds a GitHub call
   and a token to a check that otherwise reads only the clone.
4. Require an entry file and a `Release:` line, with the description from the event. It keeps ADR-1012's guarantee
   with no added credential.

The fourth wins.

## Consequences

- Two pull requests that each ship don't conflict on `CHANGELOG.md` or renumber: the second merge takes the next
  free version.
- A release's tag can be higher than the version its `Release:` line names.
- `CHANGELOG.md` lags the releases until `.template/Publish-Release.ps1 -Fold` runs in a pull request of its own.
- A re-run reads the description its run started with, so a `Release:` line added after the run counts once the pull
  request gets another push, or is closed and reopened.
- `release.yml`, the manual fallback, still takes its notes from a dated section of `CHANGELOG.md`.

## References

- `tools/release-check.ts`
- `.github/workflows/ci.yml`
- [ADR-1006](1006-a-plan-that-reaches-consumers-releases-when-its-pull-request-merges.md): A plan that reaches consumers releases when its pull request merges
- [ADR-1012](1012-a-pull-request-that-changes-what-consumers-run-must-add-its-release.md): A pull request that changes what consumers run must add its release
- [project-template ADR-0081](project-template/0081-changelog-entries-are-a-file-per-plan-and-the-merge-settles-the-version.md)

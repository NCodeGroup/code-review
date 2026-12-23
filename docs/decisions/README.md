# Architecture Decision Records

How code-review records its decisions: one short Markdown file per decision, kept in this folder and changed in
the same pull request as the code it explains.

## When to Write One

Write a record for a non-obvious choice that someone would otherwise question again: a design with real alternatives,
a trade-off that looks wrong without its reasons, or a departure from the project template. The conventions themselves
go in `AGENTS.md` or the instruction files it lists; a record explains why a convention is what it is.
`/analyze-decision` compares the options and writes one, in a worktree of its own, where it lands with the plan that
builds it. Work bigger than one plan starts as a design document in `docs/designs/`, from
[its template](../designs/_template.md), and each of its decisions becomes a record here when its phase lands.

## How to Write One

- Copy [0000-template.md](0000-template.md) to `NNNN-kebab-case-title.md`, starting from `1000`. Numbers below 1000
  are the project template's, in [project-template/](project-template/README.md), so an ADR number names one record
  across both folders. `.template/Test-AdrIndex.ps1` fails a new record numbered below 1000; records the project
  already had keep their numbers.
- Take a number no one else holds. Fetch first, then take the next number above both the highest record numbered 1000
  or more on `origin/<default branch>` and any record an open branch, pull request or worktree is writing. Check again
  after rebasing or merging the default branch, and when the number was taken meanwhile, renumber the file, its title,
  its index row and every link to it. Two records never share a number; `.template/Test-AdrIndex.ps1` fails when they
  do.
- Add the record to the index below, in the same change.

## Statuses

- `Proposed`: the decision is open.
- `Accepted`: the decision holds.
- `Deprecated`: the decision no longer applies, and nothing replaces it.
- `Superseded by NNNN`: a later record replaces it whole.

Never rewrite the decision of an accepted record; fixing a typo or a broken link is fine. A changed decision is a new
record, and the old record's status and index row say so. When the new record changes only part of the old one, the old
one stays `Accepted` with a note, "Accepted (amended by NNNN)", and the new one's index row says "(amends NNNN)". A
record amended again keeps each number in its note, in ascending order, such as "Accepted (amended by 0012 and 0015)",
and an index row whose record both amends one and is amended holds both notes, the amends first. The old record's text
is not edited beyond its status line. A record that one record replaces while another changes the rules it held, in the
same change, names both on its status line and index row, "Superseded by NNNN and MMMM", and drops its "(amended by
NNNN)" note: an earlier amendment stays recorded in the amending record's `Amends:` line and its index row.

## What a Record Is

A record is a decision the project made, not an authority. Where an external standard or current security practice
governs, it wins: a record that conflicts with one is superseded to align with it, never cited to justify the
deviation.

## Writing Rules

- Write every section in the present tense, so it reads the same a year later: what is, and why. Avoid words that
  date it, such as "now", "new", "currently", "previously", "originally", "we decided to change" or "the first
  version"; the history belongs in the commit log and in the records a record supersedes.
- Give a volatile fact (a price, a quota, a limit, a supported version) its source and the date it was read, and mark
  an estimate as an estimate.
- Name a pinned tool, package, action or template version by the file that pins it, such as a workflow or
  `.copier-answers.yml`, never by its version number, so a routine pin bump leaves the record true.
- Keep a record short, and link to the code, issues and records it depends on rather than restating them.

## The Template's Decisions

The project template's own decisions are in [project-template/](project-template/README.md). Template updates replace
that folder. To decide otherwise, write a record here that says "Supersedes: project-template ADR-NNNN" and list the
override in `AGENTS.md`.

## Index

One row per record of code-review's own, numbered from 1000; an empty table means it has none. The template's
records are indexed in [project-template/](project-template/README.md).

| ADR | Decision | Status |
| --- | --- | --- |
| [1000](1000-template-owned-files-come-from-the-templates-copier-yml.md) | In a template adoption or update, the template-owned files are the ones the template's tree renders at the head's _commit and its copier.yml neither writes once nor merges | Accepted |
| [1001](1001-a-review-command-is-the-comments-first-line.md) | A /review command is the comment's first line, and only a plain one can cancel a review | Accepted |
| [1002](1002-tools-use-node-is-the-nodejs-selector-and-prelude.md) | tools/Use-Node.ps1 is the Node.js selector and the prelude, because it also runs where nvs isn't installed; supersedes item 4 of project-template ADR-0200 | Superseded by 1003 |
| [1003](1003-the-templates-use-node-is-the-nodejs-selector-and-prelude.md) | The template's .template/Use-Node.ps1 is the Node.js selector and the prelude, as project-template ADR-0200 says; supersedes 1002 | Accepted |
| [1004](1004-an-ignored-review-comment-gets-a-confused-reaction.md) | A /review comment that is not a command gets a 😕 from the acknowledgement, with a token of its own that holds only the pull requests permission | Accepted |
| [1005](1005-training-learns-from-the-bots-findings-as-the-maintainer-answered-them.md) | Training learns from the bot's findings that the maintainer answered, and the reviewer prompts carry the lessons that don't wait for a training run | Accepted |
| [1006](1006-a-plan-that-reaches-consumers-releases-when-its-pull-request-merges.md) | A plan that reaches consumers releases when its pull request merges, and this repository's own pin is exempt from the Dependabot cooldown | Amended by 1012 and 1014 |
| [1007](1007-a-re-review-larger-than-one-part-is-a-full-review.md) | A re-review whose changed hunks are more than one part of a first review holds is a full review, in parts and under the run's cost ceiling | Accepted |
| [1008](1008-one-problem-gets-one-thread.md) | One problem gets one thread: synthesis merges it across files with an "Also at" list, and a re-review lists a finding its reviewer says repeats an earlier one as already raised | Accepted |
| [1009](1009-a-clean-review-approves-the-pull-request.md) | A clean review approves the pull request when the caller sets `approve: true`, and any other review dismisses the bot's approval | Amended by 1011, 1013, 1016 and project-template ADR-0041 |
| [1010](1010-biome-formats-and-lints-the-typescript.md) | Biome formats and lints the TypeScript as biome.json sets, and CI's pnpm run lint fails on any difference | Accepted |
| [1011](1011-the-approval-is-submitted-by-an-approver-app-that-can-write.md) | With an approver key, the approval is submitted by the NCode Review Approver, an app that can write, with a token that can only write pull requests, so it meets a required approval; amends 1009 | Accepted |
| [1012](1012-a-pull-request-that-changes-what-consumers-run-must-add-its-release.md) | A pull request that changes what consumers run must add a new release section to CHANGELOG.md, and CI's test check fails it until it does, so its merge always releases; amends 1006 | Amended by 1014 |
| [1013](1013-a-forks-pull-request-is-reviewed-on-opt-in-once-ready-and-never-approved.md) | With the review-forks input, a fork's pull request is reviewed once it is ready for review and on a writer's /review, and never approved; amends 1009 | Accepted |
| [1014](1014-a-pull-request-that-changes-what-consumers-run-adds-an-entry-file-and-a-release-line.md) | A pull request that changes what consumers run passes CI's release check with an entry file in changelog.d/ and a Release: line in its description, or a new CHANGELOG.md section; amends 1006 and 1012 | Accepted |
| [1015](1015-bedrock-is-the-primary-provider-when-its-key-works.md) | Bedrock pays for a review whenever the run has a key Bedrock accepts, the Claude API only without one or when Bedrock refuses or throttles it, and a run that starts on Bedrock stays there | Amended by 1017 |
| [1016](1016-a-revert-verified-from-git-is-approved-unless-a-rollback-hazard-or-its-residue-blocks-it.md) | A revert that git verifies from its commits is approved unless a rollback hazard or a finding off the code it brings back blocks it, and a finding on that code is a note, not a thread; amends 1009 | Accepted |
| [1017](1017-a-caller-may-select-the-review-provider.md) | A caller may select a provider explicitly, while the default retains Bedrock-first selection; amends 1015 | Amended by 1018 |
| [1018](1018-every-setting-has-one-name-and-one-resolution-and-a-variable-reaches-it-through-one-input.md) | Every setting has one canonical name and one resolution (input, environment, variable, default), organization and repository variables reach the action through one `variables` input, and a credential is never read from a variable; amends 1017 | Accepted |

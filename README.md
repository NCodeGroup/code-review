# code-review
AI pull request review for NCodeGroup repositories: a GitHub composite action with Claude and Copilot providers

[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16752/badge)](https://www.bestpractices.dev/projects/16752)

A set of narrow reviewers on Claude Haiku, chosen by path rules plus Claude Opus, with Opus merging their findings.
Results go to review threads on the changed lines, a summary comment and a neutral "Code review" check run with
annotations, and a trace artifact. By default, the Bedrock key pays whenever Bedrock accepts it; without one, or when Bedrock
refuses or throttles it, the plan's API credits pay through keyless login, and a review that starts on Bedrock stays
there ([ADR-1015](docs/decisions/1015-bedrock-is-the-primary-provider-when-its-key-works.md)). A review that starts on
the Claude API because Bedrock was throttling its key, and whose credits run out partway, reruns the refused call on
Bedrock and makes the rest of its calls there; its check run and summary say so and split the cost by provider.

Issues and discussion are welcome, and code is by invitation while the design settles, as [CONTRIBUTING.md](CONTRIBUTING.md) says.

## How a review runs

Claude agents run on the Claude Agent SDK with no settings, hooks, MCP servers or CLAUDE.md from anywhere, only Read, Grep
and Glob, and a hook that refuses any path outside the pull request's checkout after resolving symlinks. Their
environment holds no secret: model calls go through a localhost proxy that adds the credentials. Copilot uses an isolated
runtime with only checkout read, search and list tools; its runtime needs the Copilot token. The app's private key
reaches only the steps that mint its token: one before the review, whose token only the acknowledgement uses, revoked by
the acknowledgement and again by a step that always runs, both before the review step starts, and one after the agents
exit. Each token can write check runs and pull request comments on the one repository under review, and neither is ever
in the review step's environment. A `/review` comment that isn't a command gets one more, before the review, that
can write only pull request comments and reactions and is revoked the same way. A `/review teach` run also mints one
after the agents exit that can write only issues, in the one repository its issue opens in. Results and the trace are
scanned for secrets before they're written.

Within seconds of the event, before setup-node and `pnpm install`, the action acknowledges the
review: 👀 on a `/review` comment, and the "Code review" check run in progress, "Review started at <commit>; it usually
takes a few minutes", linked to the run. It decides exactly as the review step does, so a pull request from a fork without
[`review-forks`](#pull-requests-from-forks), a fork's draft when it opens, an automatic run on a commit already
reviewed, and a closed pull request get nothing, and a comment from someone without
write access gets nothing. A comment from someone with write access that starts with `/review` and then a space or its
end but isn't a command, such as `/review please`, gets 😕 instead, so its author can tell that no review started; the
run's log lists the commands. `/review explain` and `/review teach` get nothing either: they aren't
reviews, and they answer with a comment, not the check run. The acknowledgement runs with the runner's own `node` and
no npm package, and the review goes on without it if it fails. The publish step completes that same check run with the
review, so there's never a second. When there's no review to publish, a last step completes it with why, so it never
stays in progress:

- **Review budget used up**, neutral, when no provider is available: the Bedrock key is missing, or Bedrock refused it,
  is throttling it or has used up its quota, and the Anthropic login failed or the plan's API credits are used up. No
  review ran, nothing was charged, and the job doesn't fail, so automation waiting on the check can carry on without it.
- **Review failed**, with the error, when the review failed, and a link to the run's log.
- **Review cancelled** when the run was, usually because a newer run for the pull request started.

A failed review posts this check run even when the acknowledgement didn't happen, once the run has decided which commit
to review.

The reviewers see a pull request's description, its commit subjects and the issues its description closes only when
their authors can write to the repository. The engine asks the repository's permissions when the event doesn't say so:
GitHub reports an organization member whose membership is private as a contributor. The prompt says whether the pull
request has a description, and when one was left out, so no reviewer reports a description it wasn't shown as missing.
The loop limit's count of maintainer comments, the open issues a finding can be tracked in, the `Autopilot:` replies
the bot answers, the replies a re-review reads and the replies a finding's outcome counts use the same check. A
`/review` comment still counts only when its `author_association` names a writer, as the workflow's `if:` below checks
before the engine starts: a permission lookup there would let more people start a run that holds the model credentials.
So a private organization member can't start a review that way; [Commands](#commands) says what they can do.

Besides the reviewers, **rule checks** go through the rules the context stage picked for the pull request, twelve at a time, on Sonnet: each call checks its rules one by one against every part of the diff, searching the changed files for what the rule's check names. They report as `rule-check` and run on every review, outside the reviewer roster, so selection can't skip them. In the evals they caught about one more expected finding in 55, at about 70% more cost. `NCODE_REVIEW_RULE_CHECKS=off` turns them off.

A rule in the learned guidance (`guidance/`) that came only from instruction files, such as C# conventions, carries their files as a tag, `` *Applies to:* `**/*.cs` ``, and reaches a review only when the pull request changes such a file, and in a diff reviewed in parts only the parts that change one. Rules without a tag apply to every file. `pnpm run train` writes the tags, and `pnpm run train -- --retag` rewrites them in the committed guidance from each rule's sources without calling a model.

`api-compat` joins every review that changes a public or protected member of a public type in a C# file of a packed project, one with a `PublicAPI.Shipped.txt` beside its `.csproj` or `IsPackable` set to true, as the default branch has them. To tell which member a changed line is in, the engine reads the file at the head by its braces, with comments, strings and preprocessor lines masked out, not by its indentation, so unusual formatting doesn't misplace a change. A file whose braces don't balance, such as one whose `#if` branches each open a brace, can't be read that way, so every changed line in it counts as public and `api-compat` joins.

On Bedrock and the Claude API, each model call has its own cost cap, and a whole review has a **cost ceiling** that guards against a runaway review only: $8 plus $4 for each part of the diff, so $12 for most pull requests and $32 for one reviewed in six parts, far above the $0.60 to $2.10 a normal review costs and the $6 to $7 of a 2 MB pull request. Once the calls so far reach it, the reviewer and rule-check calls that haven't started are skipped, each such reviewer shows `skipped: run budget` in the check run, synthesis still runs on what was found, verification calls that haven't started are skipped too, leaving their findings unverified, and the summary warns that the review is incomplete and doesn't approve. Shadow calls count toward it too, but the shadow-prompt twins start after every live reviewer call, and a skipped shadow reviewer doesn't make the review incomplete. To change it, set `NCODE_REVIEW_MAX_RUN_USD` to a positive number of dollars in the calling job's `env`; any other value warns and keeps the default. Copilot does not report dollar cost and these dollar caps do not apply to it; Copilot premium request usage is reported where available.

**Verification** is on by default; `NCODE_REVIEW_VERIFICATION=off` turns it off. It is a stage after synthesis: each blocker and should-fix it merged goes to a Sonnet call, or an Opus call for a deep review's sensitive files, with Read, Grep and Glob in the checkout, behind the same path guard as the reviewers, with its diff hunk and its reviewers' charters, a file's findings per call at up to $0.50 each ($1 on Opus). The call proves or refutes the finding with a concrete code path. A confirmed finding stays, with the path added to its evidence; a refuted one is dropped and listed in the check run under "Refuted by verification", with the reason, but only when the refutation cites a line of the checkout outside the lines the pull request adds, and never a blocker or a `security` finding: those, and a refutation that rests on the change's own lines, stay as a question one severity lower, with the refutation in the evidence; one it can neither prove nor refute stays as a question, one severity lower. Nits aren't verified. The summary, which synthesis wrote before verification, gets a sentence that names the findings verification refuted and dropped, and counts separately the ones it couldn't settle and the refuted ones it kept, both now questions one severity lower. Verification never makes a review an approval: a request for changes with no blocker or should-fix left becomes a comment, since a verifier misled by the change's own code can refute a real finding. A [re-review](#re-reviews)'s findings go through it too. Verification calls count toward the cost ceiling: once the run's spending reaches it, the calls that haven't started are skipped, but the ones already running finish, so a review can end past it, as with the reviewer calls. The calls show as `verification` in the check run's cost table and the trace records each one. The smoke evals of 2026-11-01 caught as much with it on as off, with 0 must-not flags either way, at 5 blockers and should-fixes against 7 and 8, for about 3% more ([#41](https://github.com/NCodeGroup/code-review/issues/41)).

Most pull requests get the **standard** review above. Two kinds get another ([#42](https://github.com/NCodeGroup/code-review/issues/42)), named at the start of the summary and in the check run:

- **Deep review (sensitive paths).** When a changed file that isn't generated matches a `sensitive:` glob in the repository's [settings](#repository-settings), the parts of the diff with such a file get `correctness` and `security`, added if selection didn't choose them, on Opus instead of Sonnet, and verification, when it's on, checks the findings in those files on Opus. The other parts of a large diff keep their usual models. In the evals, Opus reviewers caught four times what the all-Haiku baseline did, at about twice Sonnet's cost, so Opus is kept to the code a repository marks sensitive. The check run's Model column lists every model a reviewer ran on, so a reviewer whose parts differ shows more than one. Documentation in a sensitive folder makes the review deep too, not light.
- **Light review (documentation only).** When every changed file is documentation, a `.md` or `.rst` file anywhere, `CHANGELOG.md` among them, a `.txt` file at the repository root or in a `doc/` or `docs/` folder, or an image other than an SVG, or a PDF, in a `doc/` or `docs/` folder, or is `.template-version` or `.copier-answers.yml`, as in a template update that changes only its Markdown, `hygiene` alone reviews it, on Haiku, and its findings are posted as it reported them, except one that says a changed file isn't changed, which no review posts: no context, selection, rule-check, synthesis or verification call. It costs a few cents instead of $0.60 to $2.10. A small code change still gets the standard review, and so does any other file, wherever it is: a script, a config file or a file with no extension in `docs/`, a git hook, a template's script or skill file that isn't Markdown, an SVG, which can carry script, wherever it is, a `.txt` file anywhere else, such as a fixture, a data input or a license list, a `PublicAPI.*.txt` listing, `CMakeLists.txt`, or a pip `requirements*.txt` or `constraints*.txt` file. Agent instructions such as `CLAUDE.md` and `.github/skills/` are Markdown, so they count as documentation; a repository that wants them reviewed closely lists them in `sensitive:`.

`NCODE_REVIEW_TIERS` overrides any reviewer's model in both, as it does in a standard review: `correctness=sonnet` keeps a deep review's `correctness` on Sonnet.

### Shadow reviewers and prompts

A new reviewer or prompt can run without posting until its precision holds. Mark a charter in shadow in its
frontmatter:

```markdown
---
shadow: true
---
# performance
```

A shadow reviewer is chosen and runs like any other, but its findings go only to the trace and to a collapsed
"Shadow findings (not posted)" section of the check run. They aren't given to synthesis or verification, posted as threads, shown in
the summary comment or the annotations, or counted in the verdict. For an experiment, set
`NCODE_REVIEW_SHADOW=performance,tests` in the review job's `env:` to put those reviewers in shadow too; `rule-check`
works as a name. A name that matches no reviewer is a warning in the check run.

A shadow prompt, `prompts/<name>.shadow.md` beside `specialist`, `selection`, `synthesis` or `rule-check`, runs
alongside the live prompt with the same input on a share of reviews set by `NCODE_REVIEW_SHADOW_RATE`, from `0` (the
default: never) to `1` (every review). The sample is picked from the pull request's number and head commit, so the
same commit is always sampled the same way. Both outputs go to the trace (`trace.json`, under `shadow.prompts`); the
shadow output is never posted, and the check run's shadow section only names the prompts that ran and their cost. A
shadow specialist prompt runs every reviewer a second time, so a sampled review costs up to about twice as much.

A [re-review](#re-reviews) runs only its own reviewers and prompt, so it runs no shadow reviewer or shadow prompt.

## Using it

To set NCode Review up for an organization or a repository, follow [docs/setup.md](docs/setup.md), the runbook that orders these steps; this README is their reference.

### Settings, variables and credentials

Every setting has one name, `NCODE_REVIEW_<NAME>`, and an action input of the same name in kebab case, such as
`review-forks` and `NCODE_REVIEW_REVIEW_FORKS` (v1.12.0 on; [ADR-1018](docs/decisions/1018-every-setting-has-one-name-and-one-resolution-and-a-variable-reaches-it-through-one-input.md)).
The action uses the first nonempty value of:

1. the input, in the step's `with:`;
2. the `NCODE_REVIEW_<NAME>` environment variable, or the older `CODE_REVIEW_<NAME>`, in the calling job or step;
3. the repository or organization **variable** of that name, which reaches the action only through
   `variables: ${{ toJSON(vars) }}`, because GitHub doesn't let a composite action read the `vars` context;
4. the default.

An empty value counts as not set at every level. A repository variable overrides an organization variable of the same
name, so a variable set once for the organization is followed by every consumer whose workflow passes `variables`. The
log of the action's first step says where each non-default value came from, such as
`Setting provider is copilot, from the NCODE_REVIEW_PROVIDER variable.`

| Input | Name | Default |
|---|---|---|
| `provider` | `NCODE_REVIEW_PROVIDER` | `auto` |
| `approve` | `NCODE_REVIEW_APPROVE` | `false` |
| `review-forks` | `NCODE_REVIEW_REVIEW_FORKS` | `false` |
| `pr-path` | `NCODE_REVIEW_PR_PATH` | `pr` |
| `base-path` | `NCODE_REVIEW_BASE_PATH` | `base` |
| `max-run-usd` | `NCODE_REVIEW_MAX_RUN_USD` | the built-in ceiling |
| `verification` | `NCODE_REVIEW_VERIFICATION` | `on` |
| `tiers` | `NCODE_REVIEW_TIERS` | each reviewer's own model |
| `synthesis-effort` | `NCODE_REVIEW_SYNTHESIS_EFFORT` | the built-in effort |
| `rule-checks` | `NCODE_REVIEW_RULE_CHECKS` | `on` |
| `shadow` | `NCODE_REVIEW_SHADOW` | the built-in shadow reviewers |
| `shadow-rate` | `NCODE_REVIEW_SHADOW_RATE` | the built-in rate |
| `app-client-id` | `NCODE_REVIEW_APP_CLIENT_ID` | NCode Group's app |
| `approver-client-id` | `NCODE_REVIEW_APPROVER_CLIENT_ID` | NCode Group's approver |
| `federation-rule-id` | `NCODE_REVIEW_FEDERATION_RULE_ID` | NCode Group's rule |
| `organization-id` | `NCODE_REVIEW_ORGANIZATION_ID` | NCode Group's organization |
| `service-account-id` | `NCODE_REVIEW_SERVICE_ACCOUNT_ID` | NCode Group's service account |
| `workspace-id` | `NCODE_REVIEW_WORKSPACE_ID` | NCode Group's workspace |

A credential isn't a setting. GitHub doesn't let a composite action read the `secrets` context either, and a variable is
plain text, so a caller passes each credential from its secret with `with:`, and a credential found among the variables
is ignored with a warning that doesn't print it. A secret that doesn't exist is an empty input, so a caller can pass all
of them once and a later change of credential needs no workflow edit.

| Credential input | Name | Environment value |
|---|---|---|
| `bedrock-api-key` | `NCODE_REVIEW_BEDROCK_API_KEY` | yes, and the older `CODE_REVIEW_BEDROCK_KEY` |
| `anthropic-api-key` | `NCODE_REVIEW_ANTHROPIC_API_KEY` | yes, and the older `CODE_REVIEW_ANTHROPIC_API_KEY` |
| `copilot-token` | `NCODE_REVIEW_COPILOT_TOKEN` | yes, and the older `CODE_REVIEW_COPILOT_TOKEN` |
| `github-token` | `NCODE_REVIEW_GITHUB_TOKEN` | no |
| `app-private-key` | `NCODE_REVIEW_APP_PRIVATE_KEY` | no |
| `approver-private-key` | `NCODE_REVIEW_APPROVER_PRIVATE_KEY` | no |

A job's environment reaches every step, the review step's included, so the app's keys and the read token come from
their inputs alone. An input that is set wins over the environment.

```yaml
      - uses: NCodeGroup/code-review@<release's full commit SHA> # v1.12.0
        with:
          app-private-key: ${{ secrets.NCODE_REVIEW_APP_PRIVATE_KEY }}
          bedrock-api-key: ${{ secrets.NCODE_REVIEW_BEDROCK_API_KEY || secrets.AWS_BEARER_TOKEN_BEDROCK }}
          anthropic-api-key: ${{ secrets.NCODE_REVIEW_ANTHROPIC_API_KEY }}
          copilot-token: ${{ secrets.NCODE_REVIEW_COPILOT_TOKEN }}
          variables: ${{ toJSON(vars) }}
```

### Choose the AI provider

The `provider` setting follows the resolution order above: set `NCODE_REVIEW_PROVIDER` as a repository or organization
variable, in the calling job's `env:`, or as the `provider` input. The `variables` input needs a release that has it
(v1.12.0 on), and the v1.7.0 pin in the workflow example below predates the provider integration, so pin a released
commit SHA that includes both. The remaining pilot and rollout gates are tracked in [#319](https://github.com/NCodeGroup/code-review/issues/319).

| Name | Where to configure it | Purpose |
|---|---|---|
| `NCODE_REVIEW_PROVIDER` | The `provider` input, the environment, or a repository or organization variable | `auto` (default), `bedrock`, `anthropic`, or `copilot`. `auto` tries Bedrock first, then Anthropic; it does not select Copilot. |
| `NCODE_REVIEW_BEDROCK_API_KEY` | GitHub Actions secret | Bedrock API key for `bedrock` or Bedrock-first `auto`. |
| `NCODE_REVIEW_COPILOT_TOKEN` | GitHub Actions secret | Personal token with **Copilot Requests: read** for `copilot`. |
| `NCODE_REVIEW_ANTHROPIC_API_KEY` | GitHub Actions secret | Optional Anthropic API key for `anthropic` or the Anthropic path in `auto`; without it, configure workload identity federation. |

Create only the provider secrets needed, with access limited to the intended repositories. GitHub secrets are not
automatically environment variables: pass each secret to its action input. For example, a Copilot pilot creates the
variable `NCODE_REVIEW_PROVIDER` with the value `copilot` on the pilot repository, and its **existing review action
step** passes the token and the variables:

```yaml
with:
  app-private-key: ${{ secrets.NCODE_REVIEW_APP_PRIVATE_KEY }}
  copilot-token: ${{ secrets.NCODE_REVIEW_COPILOT_TOKEN }}
  variables: ${{ toJSON(vars) }}
```

For Bedrock, set the variable to `bedrock` and pass `bedrock-api-key: ${{ secrets.NCODE_REVIEW_BEDROCK_API_KEY }}`;
for an Anthropic API key, set it to `anthropic` and pass
`anthropic-api-key: ${{ secrets.NCODE_REVIEW_ANTHROPIC_API_KEY }}`. Keep the existing action inputs, triggers, and job
permissions. Explicit providers fail rather than switch when their credential is missing or refused. To return to
Bedrock, set the variable to `bedrock` and pass its key, or to `auto` (or delete it) for the existing Bedrock-first behavior.

See [Configure the settings and the AI provider](docs/setup.md#16-configure-the-settings-and-the-ai-provider) for provisioning, migration and pilot
checks. Copilot consumes the token owner's premium requests; the bot's USD limits do not apply to Copilot.

```yaml
name: Code review
on:
  pull_request_target:
    types: [opened, reopened, ready_for_review, synchronize, closed]
  issue_comment:
    types: [created]
permissions: {}
jobs:
  review:
    # A pull request when it opens or is marked ready, a fork's only once it isn't a draft, a push Dependabot makes to
    # its own pull request, or a top-level `/review`, `/review explain` or `/review teach` comment on one from someone
    # with write access. The engine checks the comment again and skips anything else. A plain `/review` on a closed pull
    # request doesn't run, so it can't cancel or displace the outcomes job. The concurrency group below decides which
    # comments can cancel a review.
    if: >-
      (github.event_name == 'pull_request_target' && github.event.action != 'closed' &&
        (github.event.pull_request.head.repo.full_name == github.repository || !github.event.pull_request.draft) &&
        !contains(github.event.pull_request.labels.*.name, 'skip-review') &&
        ((github.event.action != 'synchronize' && github.event.sender.type != 'Bot') ||
          (github.event.pull_request.user.login == 'dependabot[bot]' && github.event.sender.login == 'dependabot[bot]'))) ||
      (github.event_name == 'issue_comment' && github.event.sender.type != 'Bot' && github.event.issue.pull_request &&
        startsWith(github.event.comment.body, '/review') &&
        (github.event.issue.state == 'open' || startsWith(github.event.comment.body, '/review explain') ||
          startsWith(github.event.comment.body, '/review teach')) &&
        contains(fromJSON('["OWNER", "MEMBER", "COLLABORATOR"]'), github.event.comment.author_association))
    runs-on: ubuntu-latest
    environment: code-review
    timeout-minutes: 30
    concurrency:
      group: code-review-${{ github.event_name == 'issue_comment' && !(github.event.comment.body == '/review' || startsWith(github.event.comment.body, format('/review{0}', fromJSON('"\n"'))) || startsWith(github.event.comment.body, format('/review{0}', fromJSON('"\r\n"')))) && format('command-{0}', github.event.comment.id) || github.event.pull_request.number || github.event.issue.number }}
      cancel-in-progress: true
    permissions:
      id-token: write
      contents: read
      # The issues a pull request closes are context for its intent, and synthesis links a finding to an open issue
      # that already tracks it.
      issues: read
      pull-requests: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          path: base
          persist-credentials: false
      - uses: NCodeGroup/code-review@c88c378ad166b57027bf504526e09585e727c33c # v1.7.0
        with:
          app-private-key: ${{ secrets.NCODE_REVIEW_APP_PRIVATE_KEY }}
          bedrock-api-key: ${{ secrets.NCODE_REVIEW_BEDROCK_API_KEY || secrets.AWS_BEARER_TOKEN_BEDROCK }}
          # A review that leaves no blocker or should-fix finding open approves the pull request.
          approve: true
          # The NCode Review Approver submits the approval, so it meets the ruleset's required approval; the key is a
          # secret of the code-review environment, which only the default branch can deploy to.
          approver-private-key: ${{ secrets.NCODE_REVIEW_APPROVER_PRIVATE_KEY }}
          # Reviews a fork's pull request once it isn't a draft; it is never approved (ADR-1013).
          review-forks: true
          # The settings, from repository and organization variables (v1.12.0 on), and the credentials a provider uses.
          anthropic-api-key: ${{ secrets.NCODE_REVIEW_ANTHROPIC_API_KEY }}
          copilot-token: ${{ secrets.NCODE_REVIEW_COPILOT_TOKEN }}
          variables: ${{ toJSON(vars) }}

  outcomes:
    # A closed pull request, merged or not, a fork's too, whoever closed it (a merge queue merges as a bot) and whatever
    # its labels: records what became of each finding, by rules alone. It makes no model call, so it runs outside the
    # code-review environment, without id-token: write, the Bedrock key or a checkout.
    if: >-
      github.event_name == 'pull_request_target' && github.event.action == 'closed'
    runs-on: ubuntu-latest
    timeout-minutes: 10
    # The review's group: it waits for a review in progress, so that review's threads are counted, instead of cancelling it.
    concurrency:
      group: code-review-${{ github.event.pull_request.number }}
      cancel-in-progress: false
    permissions:
      contents: read
      pull-requests: read
    steps:
      - name: Record the outcomes
        uses: NCodeGroup/code-review@c88c378ad166b57027bf504526e09585e727c33c # v1.7.0
        with:
          app-private-key: ${{ secrets.NCODE_REVIEW_APP_PRIVATE_KEY }}
          review-forks: true
          variables: ${{ toJSON(vars) }}
```

`pull_request_target` and `issue_comment` both run this file from the default branch, so a pull request can't change
its own review, and the pull request's code is only read, never built or run. The workflow doesn't check the head
out: the engine fetches the exact commit itself, after it has decided to review, with git started without
configuration, hooks or a credential helper, and gives up on a fetch that takes longer than three minutes. A workflow
that checks the head out into `pr` itself is also accepted, if it is at that commit. Pushes start nothing, except
Dependabot's to its own pull request ([project-template ADR-0041](https://github.com/NCodeGroup/project-template/blob/main/template/docs/decisions/project-template/0041-ncode-review-reviews-and-approves-dependabots-pull-requests.md));
comment `/review` to review the latest commit. The caller above turns on
[`review-forks`](#pull-requests-from-forks), so a pull request from a fork is reviewed too, once it isn't a draft.

The acknowledgement needs nothing more from this workflow: its token comes from the app's key the action already
receives, so the job's own permissions stay read-only. It needs a `node` with TypeScript type stripping (22.18 or
later) on the runner before setup-node, as `ubuntu-latest` has; on a runner without one, the review runs without the
acknowledgement.

The `outcomes` job runs only when a pull request closes. It makes no model call, so it runs outside the `code-review`
environment, without `id-token: write`, the Bedrock key or a checkout, and only the app's key reaches it, to post the
outcomes. It shares the review's concurrency group, so it waits for a review in progress.

### Pull requests from forks

A pull request from a fork isn't reviewed unless the caller passes `review-forks: true` (v1.7.0 on) to the NCode Review step of both jobs. With it, a fork's pull request is reviewed when it opens or reopens as ready for review and when it's marked ready, and a writer's `/review`, `/review explain` and `/review teach` work on it, drafts included. A fork's draft gets no automatic review, its pushes start nothing, and the loop limit and the cost ceiling apply as to any pull request. First-time contributors are reviewed too, and their pull request's closing records its outcomes.

Its review is never an approval, whatever `approve` says: its author can't write to the repository and can try to steer the verdict through the diff, so the summary's `Approval:` line says a maintainer approves it, and the NCode Review Approver's token isn't minted. Nothing from the fork is built or run: the engine fetches the commit the event names from this repository's `refs/pull/<number>/head`, only to read it, and the author's description, commit subjects and one-click suggestions stay out, as for anyone without write access. Against a burst of pull requests from many accounts, set GitHub's [interaction limits](https://docs.github.com/en/communities/moderating-comments-and-conversations/limiting-interactions-in-your-repository) or turn the input off ([ADR-1013](docs/decisions/1013-a-forks-pull-request-is-reviewed-on-opt-in-once-ready-and-never-approved.md)).

The caller in [Using it](#using-it) turns it on: both NCode Review steps pass `review-forks: true`, and the `review` job's `if:` lets a fork's pull request through once it isn't a draft with the line:

```yaml
        (github.event.pull_request.head.repo.full_name == github.repository || !github.event.pull_request.draft) &&
```

The `outcomes` job's `if:` is `github.event_name == 'pull_request_target' && github.event.action == 'closed'`, so a fork's closed pull request records its outcomes. To leave forks out, drop `review-forks` from both steps, put `github.event.pull_request.head.repo.full_name == github.repository &&` in place of that line, and add ` && github.event.pull_request.head.repo.full_name == github.repository` to the end of the `outcomes` job's `if:`.

## Interface

This is the contract between a caller's workflow and the engine, which v1.0.0 freezes. From v1.0.0 on, removing or
renaming an input, changing what an input's default means, or needing another trigger type, permission, secret,
environment or checkout is a breaking change and a new major version; a new optional input or output isn't. Releases
before 1.0.0 changed it in minor releases; their changelog sections say how.

| Input | Required | Default | What it is |
|---|---|---|---|
| `app-private-key` | yes | none | The NCode Review app's private key (the `NCODE_REVIEW_APP_PRIVATE_KEY` organization secret). |
| `bedrock-api-key` | no | `''` | The Bedrock API key (`NCODE_REVIEW_BEDROCK_API_KEY`, with `AWS_BEARER_TOKEN_BEDROCK` as a legacy secret). In `auto` mode, Anthropic is tried when the key is missing, refused or throttled; explicit `bedrock` mode fails instead. |
| `copilot-token` | no | `''` | Fine-grained personal access token with Copilot Requests permission, for the Copilot provider. |
| `anthropic-api-key` | no | `''` | Anthropic API key, used instead of the federated login when supplied. |
| `variables` | no | `''` | The repository and organization variables, as `${{ toJSON(vars) }}`; a variable named `NCODE_REVIEW_<NAME>` sets the setting of that name when no input or environment variable does. See [Settings, variables and credentials](#settings-variables-and-credentials). |
| `pr-path` | no | `pr` | Where the pull request's head is read, relative to the workspace. |
| `base-path` | no | `base` | Where the default branch is checked out, relative to the workspace. |
| `github-token` | no | `${{ github.token }}` | A read-only token the engine reads the pull request, its issues and its comments with. |
| `app-client-id` | no | `Iv23liAbZt44tgephpLC` | The NCode Review app's client ID. |
| `federation-rule-id` | no | `fdrl_019dXaBRa2Zo1UazugiQwWZ3` | The Anthropic federation rule the job logs in through. |
| `organization-id` | no | `e9301a37-092f-47c8-9b24-188808b1d576` | The Anthropic organization. |
| `service-account-id` | no | `svac_012yav3w3rfhH5i9bAgoWLHe` | The Anthropic service account the federation rule maps to. |
| `workspace-id` | no | `wrkspc_019f5RLk5SG4XWE8XKwWFHZh` | The Anthropic workspace that pays for the review. |
| `approve` | no | `false` | Submits a review whose verdict is Approve as an approving review, so a ruleset can require one approval; every other review stays a comment and dismisses the bot's earlier approval. |
| `approver-private-key` | no | | The NCode Review Approver app's private key, from the repository's code-review environment; with `approve` on, the approval is submitted as the approver, which meets a required approval. |
| `approver-client-id` | no | `Iv23liDPFX1K6NjGIr9i` | The NCode Review Approver app's client ID. |
| `review-forks` | no | `false` | Reviews a pull request from a fork when it opens or reopens as ready for review, when it's marked ready, and on a writer's `/review`; never a fork's draft automatically, and never as an approval. See [Pull requests from forks](#pull-requests-from-forks). |

Set `NCODE_REVIEW_PROVIDER` (the `provider` input, or a repository or organization variable of that name) to `auto` (the default), `bedrock`, `anthropic` or `copilot`.
`auto` (also used for an empty or whitespace-only value) retains the Bedrock-first behavior described above. An explicit provider does not fall back to another one;
a missing or refused credential fails the run. `anthropic` uses an API key if supplied, otherwise its existing
federated login. For a Copilot pilot, set the variable on the one repository and pass its token:

```yaml
with:
  copilot-token: ${{ secrets.NCODE_REVIEW_COPILOT_TOKEN }}
  variables: ${{ toJSON(vars) }}
```

and create the repository variable `NCODE_REVIEW_PROVIDER` with the value `copilot`. A variable set for the whole
organization selects the provider for every repository it is visible to, each of which then needs `copilot-token`.

The token must belong to a user with Copilot access and have the fine-grained **Copilot Requests: read** account
permission. The equivalent environment variables `NCODE_REVIEW_BEDROCK_API_KEY`, `NCODE_REVIEW_ANTHROPIC_API_KEY` and
`NCODE_REVIEW_COPILOT_TOKEN` may be supplied instead of the respective inputs; a nonempty input takes precedence.
The former `CODE_REVIEW_*` environment names remain supported; a present `NCODE_REVIEW_*` value wins, even when
empty. The Bedrock alias is `CODE_REVIEW_BEDROCK_KEY`. For action credential inputs, nonempty inputs win, followed by
nonempty canonical and legacy environment values. GitHub secrets are separate from environment variables: create
`NCODE_REVIEW_BEDROCK_API_KEY` and `NCODE_REVIEW_COPILOT_TOKEN` with the same intended repository visibility as the
old secrets. GitHub cannot reveal or rename existing secret values, so keep `AWS_BEARER_TOKEN_BEDROCK` available until
every existing caller has migrated. The separate `COPILOT_PILOT_TOKEN` is used by the pilot workflow, not this action.
Prefer the inputs: a job's environment reaches every step, and an input that is set wins over the environment.
Copilot checkout file reads currently require a Linux runner. Switch a pilot back to
`bedrock` or `auto` without removing the Bedrock credential. Copilot premium requests are charged under the token
owner's entitlement; the existing USD spending limits do not limit them.

The action has no outputs. A caller needs:

- the triggers `pull_request_target`, with the types `opened, reopened, ready_for_review, closed`, plus `synchronize`
  to review Dependabot's own pushes, and `issue_comment`,
  with the type `created`;
- a `review` job with `environment: code-review`, the permissions `id-token: write`, `contents: read`, `issues: read`
  and `pull-requests: read`, the default branch checked out into `base` with `persist-credentials: false`, and the
  secrets `NCODE_REVIEW_APP_PRIVATE_KEY` and `NCODE_REVIEW_BEDROCK_API_KEY` (or its legacy fallback), plus, to approve as the NCode Review
  Approver, the `code-review` environment's secret `NCODE_REVIEW_APPROVER_PRIVATE_KEY`;
- an `outcomes` job with no environment, the permissions `contents: read` and `pull-requests: read`, no checkout, and
  the secret `NCODE_REVIEW_APP_PRIVATE_KEY`;
- a Linux runner for both, such as `ubuntu-latest`.

[Using it](#using-it) shows a caller that meets it.

## Versions

Pin the action to a release's full commit SHA, with the release's tag in a comment:
`NCodeGroup/code-review@d14405f82771819586a5ccbff636929dc894b780 # v1.0.0`. Never a tag, a branch or a floating major
like `@v1`: the action receives the app's private key and the Bedrock key, so a consumer should run only a release
someone reviewed in a pull request in its own repository, and a SHA is the one pin nobody can move. CodeQL's `extended`
suite reports any other pin as an unpinned tag, even an immutable release's. Dependabot's `github-actions` ecosystem
updates the SHA and the comment together, in the consumer's weekly pull request of action updates, but only to a
release that isn't marked as a pre-release (see [Dependabot and pre-releases](#dependabot-and-pre-releases)).

Releases are immutable from v0.3.1 on, and the "Protect release tags" ruleset forbids moving or deleting a `v*` tag, so
the tag in the comment always names the commit it sits beside.

Each immutable release carries an attestation GitHub signs when it publishes the release. To check the release a pin
names, run `gh release verify v1.4.1 -R NCodeGroup/code-review`, which fetches GitHub's public signing material and
prints `✓ Release v1.4.1 verified!`, then `gh api repos/NCodeGroup/code-review/commits/v1.4.1 --jq .sha`, which prints
the commit the pin must name. Releases from v0.3.1 on carry the attestation; v0.3.0 and earlier, published before
releases were immutable, don't. The releases have no assets: the action is its source at that commit. GitHub's
[Verifying the integrity of a release](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/verify-release-integrity)
explains the attestation.

Each release tag that `tag-release.yml` or `release.yml` makes is also signed with gitsign;
[SECURITY.md](SECURITY.md#verify-a-release) gives the command that checks it.

A release is made by merging. A plan whose change reaches consumers carries a `Release:` line, such as `v1.2.0`, and its last step writes its changelog entries to a file of its own in `changelog.d/`, as [changelog.d/README.md](changelog.d/README.md) says. When its pull request merges, `tag-release.yml` runs CI on the merge commit, then tags it with that version, or the next free one when another pull request took it first, and publishes a GitHub release whose notes are the entry files the merge added, so nobody runs a workflow ([ADR-1006](docs/decisions/1006-a-plan-that-reaches-consumers-releases-when-its-pull-request-merges.md), [ADR-1014](docs/decisions/1014-a-pull-request-that-changes-what-consumers-run-adds-an-entry-file-and-a-release-line.md)). A plan that changes only CI, tests or docs has no `Release:` line and releases nothing. CI's `build-and-test` check makes sure of it: a pull request that changes `action.yml`, `src/`, `prompts/`, `reviewers/`, `guidance/`, `pnpm-workspace.yaml`, or the runtime dependencies or `packageManager` field in `package.json` fails until it adds an entry file in `changelog.d/` that lists its changes and its description has a `Release:` line, or, for a plan written before the entry files, a release section newer than the base branch's, so every such merge releases; Dependabot's updates skip the check and ship with the next release ([ADR-1012](docs/decisions/1012-a-pull-request-that-changes-what-consumers-run-must-add-its-release.md), [ADR-1014](docs/decisions/1014-a-pull-request-that-changes-what-consumers-run-adds-an-entry-file-and-a-release-line.md)). A tag can't be deleted afterwards, so a mistake is fixed by releasing the next version.

When GitHub delays or drops the merge's push event, `tag-release.yml`'s hourly run tags and publishes the release within the hour, unless another pull request has merged since. The Release (manual) workflow, `release.yml`, is the fallback for a release the merge didn't make. Once the version's changes are on `main`, in its dated section of `CHANGELOG.md` or in entry files in `changelog.d/`, run it from `main` with the version, such as `1.2.0`. It checks that the version is `MAJOR.MINOR.PATCH`, newer than the latest tag and not taken, and that it has release notes, which `.template/Publish-Release.ps1 -Notes` writes as `tag-release.yml` would publish them, from the version's section and the entry files added since the previous release ([project-template ADR-0087](docs/decisions/project-template/0087-notes-come-from-publish-release-and-release-none-folds-every-entry-file.md)), runs the file headers check, the typecheck, the lint, the tests and the coverage check on the commit, then tags it, signed with gitsign as `tag-release.yml` signs its tags, and publishes a GitHub release with those notes. Versions below 1.0.0 are marked as pre-releases.

This repository's own reviews follow its releases. Its `github-actions` Dependabot entry runs every weekday and its cooldown excludes `NCodeGroup/code-review`, and `code-review-auto-merge.yml` merges the minor or patch bump once the checks pass; a major release waits for a person. The cooldown's `exclude` applies to the `github-actions` ecosystem, which Dependabot's documentation doesn't say: Dependabot proposed v1.2.0 22 seconds after its release on 2026-11-14 ([#199](https://github.com/NCodeGroup/code-review/pull/199)), and its weekday runs proposed v1.4.2 and v1.5.1 within a day of their releases ([#227](https://github.com/NCodeGroup/code-review/pull/227), [#242](https://github.com/NCodeGroup/code-review/pull/242)), so a release reaches this repository's reviews within a weekday ([ADR-1006](docs/decisions/1006-a-plan-that-reaches-consumers-releases-when-its-pull-request-merges.md)). The smoke eval runs on `main` after a change to the prompts, the reviewers or the guidance, and nothing makes the pin wait for its result, so this repository can run a release before the eval finishes. A failing result is fixed by releasing the next version.

### Dependabot and pre-releases

From v1.0.0 on, releases aren't marked as pre-releases, so Dependabot's `github-actions` updater proposes each one in a
consumer's action updates. project-template gives the bump a Dependabot group of its own and a workflow,
`code-review-auto-merge.yml` ([NCodeGroup/project-template#184](https://github.com/NCodeGroup/project-template/pull/184)),
that auto-merges the bump for a minor or patch release once the required checks pass and no review thread is
unresolved. That is the one exception its ADR-0006 records to the rule that a person merges every pull request. A
major release changes this interface, so a person merges it, and a repository without that workflow merges every bump
by hand.

No consumer got a Dependabot pull request for v0.2.0 to v0.3.1, because each is marked as a pre-release. Since
[dependabot-core#13731](https://github.com/dependabot/dependabot-core/pull/13731) (December 2025), the
`github-actions` updater drops a tag whose GitHub release is marked as a pre-release, and a tag whose name is a
pre-release such as `v1.0.0-rc.1`, unless the pinned version is itself a pre-release
([`allowed_versions`](https://github.com/dependabot/dependabot-core/blob/85379652e4ef784fdd38bf4598b0b347832f805b/common/lib/dependabot/git_commit_checker.rb#L418-L430),
[`tag_is_prerelease?`](https://github.com/dependabot/dependabot-core/blob/85379652e4ef784fdd38bf4598b0b347832f805b/common/lib/dependabot/git_commit_checker.rb#L722-L757)).
A version below 1.0.0, such as `v0.3.1`, isn't a pre-release by its name, so the tag alone wouldn't be skipped; the
release's pre-release flag is what hides it. A SHA pin works the same way: Dependabot takes the current version from the
tag on the pinned commit and looks for a newer allowed tag
([`release_list_for_git_dependency`](https://github.com/dependabot/dependabot-core/blob/85379652e4ef784fdd38bf4598b0b347832f805b/github_actions/lib/dependabot/github_actions/package/package_details_fetcher.rb#L73-L97)),
then rewrites the SHA and its `# vX.Y.Z` comment. This repository is public, so access isn't the cause, and grouping
only puts the bump in the same pull request as the consumer's other action updates.

A consumer that pins a v0 release moves to v1.0.0 by hand, since Dependabot doesn't propose a release when the pinned
one is hidden as a pre-release: in a pull request, change its
`NCodeGroup/code-review@<sha> # v<old>` to the new release's commit, `gh api repos/NCodeGroup/code-review/commits/v<new>
--jq .sha`, and tag. To let Dependabot propose a release instead, clear its flag,
`gh release edit v<new> -R NCodeGroup/code-review --prerelease=false`, which an immutable release allows
([Immutable releases](https://docs.github.com/en/code-security/concepts/supply-chain-security/immutable-releases)),
then run Insights > Dependency graph > Dependabot > Check for updates in a consumer. That second route follows from
the source above but hasn't been tried on a consumer yet.

## Commands

Comment on a pull request, as a top-level comment, not a reply in a review thread. Only people with write access can.
GitHub reports an organization member whose membership is private as a contributor, so their commands are ignored.
To use them, change your membership from Private to Public on the organization's People page, or have an admin add
you to the repository as a collaborator.

| Comment | What happens |
|---|---|
| `/review` | Reviews the pull request's latest commit. Pushes start no review, except Dependabot's to its own pull request, so use this after changes. |
| `/review explain F3 [question]` | Reads the code again and answers about the newest review's F3 in a comment: "Re F3 (link): …", ending with "Still holds because …" or "On reflection this doesn't hold: …". The question is optional and may go on over several lines. |
| `/review explain <link> [question]` | The same for the inline finding comment the link points to, from any review of this pull request. Finding ids restart at F1 in every review, so use a link for an earlier review's finding. |
| `/review teach <rule>` | Opens an issue labelled `review-guidance` in this repository with the rule, to add to its `.github/code-review/guidance.md`, and replies with a link to it. The rule may go on over several lines. |
| `/review teach F3 <rule>` | The same for a rule that comes from the newest review's F3, such as "don't flag X because Y": the issue also quotes the finding with its file, line and link. A finding comment's link works in place of the id. |
| `/review teach org <rule>` | Opens the issue in NCodeGroup/code-review instead, for a rule every NCodeGroup repository's review follows. |

A command is the comment's first line, in any case. `/review` followed by more lines is a review, while `/review please`
isn't a command. For explain and teach, the question or rule may go on over several lines, and everything from a `---`
line on, such as a signature or an agent's footer, is ignored. A writer's comment that starts with `/review` and then a
space or its end, such as `/review please`, but isn't a command gets a 😕 reaction and starts no review; `/reviewer` and
other text that merely begins with those letters get nothing.

`/review explain` finds an id among the bot's inline finding comments of the newest review; a finding that went in a
review's body instead has no comment to point at. An id or link it can't find gets a short comment listing the newest
review's ids, with no model call. Otherwise one Sonnet agent with Read, Grep and Glob, locked down like the reviewers,
reads the pull request's latest commit, within a budget of about $0.50. The `if:` above already lets the command through,
since it checks only that the comment starts with `/review`. The `concurrency` group above puts only a comment whose first
line is exactly `/review` in the pull request's group, so an explain or teach comment, or any other comment that starts
with `/review`, never cancels a review in progress, and a review doesn't cancel an answer.

`/review teach` makes no model call and writes no code. The review step words the issue: the rule quoted as data in a
fenced block, with its mentions defused, who taught it and a link to the comment, and for `teach F3` the finding's file,
line, text and link. The publish step, after everything else, opens it with a second app token that can write only
issues, in only that repository, creating the `review-guidance` label when it's missing, and replies with a short
comment linking it. An empty or overlong rule (over 2,000 characters), or a finding id or link it can't find, gets a
reply instead. A `teach org` issue in the public NCodeGroup/code-review names neither a private repository nor its
pull request. `/run-issues` or a person turns the issue into a pull request; for a `teach org` rule, closing the issue
as completed is enough, because `pnpm run train` copies the rules of closed `review-guidance` issues into
`training/feedback.md`, under "Taught with /review teach", before it generalizes. Closing one as not planned drops it.
This needs the app's Issues: Read and write permission and, for `teach org`, its installation on NCodeGroup/code-review;
without them the reply says the app lacks the permission and quotes the rule to add by hand.

To skip the automatic review on a pull request, label it `skip-review` before it opens or is marked ready.

Each review, all from `ncode-review[bot]`:

- reacts 👀 to a `/review` comment and shows the "Code review" check run in progress within seconds;
- posts the findings as one review of inline threads on the changed lines: severity, problem, consequence and fix, with
  the evidence and confidence collapsed. One problem that synthesis finds in several files, such as one rule broken the
  same way in three of them, is one thread at its first place, whose "Also at" line names the others, so the author
  answers it once; the check run lists them too ([ADR-1008](docs/decisions/1008-one-problem-gets-one-thread.md)). A
  mechanical fix of up to five lines, all of them added by the pull request, also comes as a suggestion you can apply
  with one click, when the pull request's author can write to the repository. On anyone else's pull request the fix is
  in prose only, and the check run says how many suggestions were held back, so a model-written change prompted by an
  outsider's code is never one click from being committed. A finding with no changed line to sit on goes in that
  review's body. A finding already posted on the pull request isn't posted again, so `/review` adds only what's new. Nor
  is one whose thread someone with write access dismissed, by resolving it while it was still on the code it was posted
  on or with a 👎, even at another severity;
- lists a finding apart, under "Already raised", when it repeats one of the bot's earlier threads on the pull request,
  posted or dismissed: the summary comment and the check run name the earlier finding, link its thread and say
  "dismissed" when it was, and leave it out of the finding counts and the annotations; a dismissed one is left out of
  the verdict too;
- lists a finding apart, under "Tracked in open issues", instead of raising it as new, when an open issue someone with
  write access opened already tracks it: synthesis gets those issues' numbers and titles, as data, and the finding gets
  no thread and isn't verified; the summary comment and the check run leave it out of the verdict and the finding
  counts;
- posts a summary comment: who reviewed, with which model, how many findings, and the worst severity. The previous
  review's summary collapses to one line that links to the new one, so the latest summary is at the bottom;
- completes that "Code review" check run, neutral, with the new findings and their annotations, and the ones already
  raised or tracked in open issues listed apart.

### Approvals

With `approve: true`, a review submits an approving review instead of a comment when its verdict is Approve, the pull
request's head is still the reviewed commit, and, for a full review, no should-fix or blocker thread of the bot is still
open. A re-review relies on its verdict, which already counts the earlier findings that wait. A review whose only
findings are nits approves when every reviewer ran in full and verification lowered or refuted nothing. Every other
review stays a comment and dismisses the bot's earlier approval of the pull request, so a later blocker never leaves an
old approval standing. Drafts are approved like any pull request. A pull request from a fork never is, even with
[`review-forks`](#pull-requests-from-forks): its `Approval:` line says a maintainer approves it
([ADR-1013](docs/decisions/1013-a-forks-pull-request-is-reviewed-on-opt-in-once-ready-and-never-approved.md)).
The summary comment has an `Approval:` line that says "Approved" or "Not approved" with the reason. When GitHub refuses
an approval, the run warns, dismisses the earlier approval too, and the summary says the approval couldn't be submitted.

GitHub counts an approval toward a ruleset's required approval only from a reviewer that can write to the repository,
whatever its `author_association`. The NCode Review app can't, so its approval counts for Scorecard's Code-Review check
and meets no required approval. With `approver-private-key`, the NCode Review Approver submits the approval instead: an
app with Contents: write and Pull requests: write, installed only on the repositories that approve, whose token is
minted after the agents exit with Pull requests: write alone, so it can't push. The NCode Review app's own earlier
approvals are dismissed, so the pull request carries one approval from NCode Review.
`tools/Enable-CodeReview.ps1 -ApproverPrivateKeyPath` stores the key in each repository's `code-review` environment,
which only the default branch can deploy to, so a pull request's workflow never reads it.

A push removes the approval when the ruleset dismisses stale reviews and requires approval of the last push, and
`/review` approves again. `/run-feedback` and `/run-issues` comment it after each push; after a hand push, comment
`/review` yourself, because a push starts a review only when Dependabot makes it to its own pull request, so a clean
review approves Dependabot's pull requests by itself. With the approver, require one approval, of the last push, in the
ruleset; without it, require none where one person can write.

The trade-offs: an NCode Review outage or budget stop blocks merges where the approval is required until it is fixed or
the ruleset changes, and a leaked approver key can mint a Contents: write token for the repositories the approver is
installed on. See [ADR-1009](docs/decisions/1009-a-clean-review-approves-the-pull-request.md) and
[ADR-1011](docs/decisions/1011-the-approval-is-submitted-by-an-approver-app-that-can-write.md).

### Outcomes

When a pull request closes, merged or not, the bot records what became of each finding it posted as a thread, by rules
alone: no model call, so the run needs no model key and costs nothing. It reads each thread, its replies and the
reactions on the finding, and compares the commit the finding was posted on with the closing head. The first rule that
holds decides, after the autopilot's replies below:

| Outcome | When |
|---|---|
| fixed | The finding's line was edited or removed, or code was added right next to it, afterwards; or its thread is outdated and resolved. When GitHub's comparison can't show the line (a diff too large for a patch, or more than 300 changed files), an outdated thread counts as a changed line, and the run warns. Or a writer's reply `Autopilot: fixed in <sha>` naming a commit the pull request gained after the finding's review, even when the fix is on other lines, such as a test. |
| dismissed | A 👎 from a writer, a thread resolved without a change, or a writer's reply that declines it, such as "won't fix", "false positive" or "by design". Or a writer's reply `Autopilot: not changed` or `Autopilot: nothing to change`, even when the line changed for another reason. |
| acknowledged | A 👍 or a reply from a writer, without a change. |
| ignored | None of these. |

Writers are people with write access: for a reply, its author's association (owner, member or collaborator) or, when
that doesn't say so, their permission on the repository, with at most 20 repliers looked up; for a reaction, the
reactor's permission on the repository. Of a writer's replies, the latest `Autopilot: fixed in <sha>`,
`Autopilot: not changed` or `Autopilot: nothing to change` decides before the other rules; a `fixed in` reply that names no commit after the review
counts for nothing. The newest summary comment gets a table of finding, reviewer,
severity and outcome, with the pull request's state, and a hidden `<!-- ncode-review:outcomes {...} -->` marker holding,
for each finding, its reviewers, severity and outcome, the commit it was reviewed at, and that review's cost, provider and
model, for the monthly report. The table shows 100 findings at most, and the marker as many as fit in a comment (about
40,000 characters), counting the rest as `omitted`; the run warns when it leaves any out. When there's no summary
comment, a final one is posted. A finding with no changed line to sit on, posted in the review's body rather than as a
thread, gets no outcome. A closed pull request gets no 👀 and no "Code review" check run.
The caller records them in a job of its own, `outcomes` in [Using it](#using-it), and needs `closed` in its
`pull_request_target` types, added in the same change that pins a release after v0.3.1: v0.3.1 and earlier treat a
closed pull request like an opened one and would pay to review it.

### Monthly report

At 06:00 UTC on the 1st of each month, the `Monthly report` workflow (`tools/report.ts`) opens an issue in this
repository, "Review report YYYY-MM", labelled `review-report`, for the month just ended. It reads every pull request
closed that month, merged or not, in each NCodeGroup public repository with `.github/workflows/code-review.yml`, and
counts those the bot reviewed:

- precision per reviewer and per repository: fixed ÷ (fixed + dismissed), with acknowledged and ignored findings shown
  apart. A finding several reviewers raised counts for each of them;
- findings per pull request, among those with outcomes recorded;
- the total cost, split between the Claude API and Amazon Bedrock, and the cost per fixed finding: the cost of the pull
  requests with outcomes recorded ÷ their fixed findings;
- the change in each from the previous month's report, read from the hidden `<!-- ncode-review:report {...} -->` marker
  in its issue.

Findings come from each pull request's outcomes marker and cost from every review's summary comment, including collapsed
ones; a summary posted before summaries recorded their cost gives it from its visible line, or is counted as unknown.
Only the bot's comments and the workflow's own report issues are read, so a marker someone else writes changes nothing.
A pull request whose comments can't be read is left out and named under "Notes". Running it again for the same month
updates that month's issue instead of opening another. The workflow uses only its `GITHUB_TOKEN`, since every reviewed
repository is public, and its manual run takes a `month` (YYYY-MM, the current month included) and a `repositories`
list (owner/name, separated by commas) to read instead of scanning:

```powershell
gh workflow run monthly-report.yml -R NCodeGroup/code-review -f month=2026-10
```

To see a month's report without publishing it, run `node tools/report.ts` with `GITHUB_TOKEN`,
`GITHUB_REPOSITORY=NCodeGroup/code-review`, `REPORT_MONTH` and `REPORT_DRY_RUN=1`; it prints the issue's body.

### Template-owned files

A repository made from [NCodeGroup/project-template](https://github.com/NCodeGroup/project-template) records it in
`.copier-answers.yml`. A template update replaces the template's files and discards any edit, so a defect in one can
only be fixed in the template. The engine leaves those files to the template only in a pull request that adopts or
updates the template, which adds the answers file or changes its `_commit`, and only when its author has write access;
anywhere else a change to one is an edit by hand, reviewed as the project's. A change to the answers file that keeps
`_commit`, such as one to `project_owned_files`, is an edit by hand too. It reads the answers file from the default
branch, or, for the pull request that adopts the template, from its head. When `_src_path` names
NCodeGroup/project-template, the engine reads which files are template-owned from the template itself, at the `_commit`
the head's answers name: every file its `template/` folder renders, except the ones its `copier.yml` writes once
(`_skip_if_exists`, such as `AGENTS.md`, `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `code-review.yml` and
`docs/decisions/README.md`) or merges with the project's (`_merged_files`, such as `.gitignore`, `.gitattributes`, the
settings, `ci.yml`, `copilot-setup-steps.yml` and `dependabot.yml`), and any that `project_owned_files` lists. That
covers everything under `.template/` and `docs/decisions/project-template/`, the template's hooks, its generated
commands, prompt files, skills and agents, `CLAUDE.md` and `.template-version`, and a file a later template version adds
is template-owned in the pull request that updates to that version. Everything else is the project's, including a
command, prompt, skill, agent or hook it adds under a name the template doesn't use, a file the template no longer
renders or the pull request deletes, and the answers file.

Each changed file the template would own must also match NCodeGroup/project-template's own copy at that `_commit`, which
the engine reads through GitHub's API with the run's read-only token. A file that differs, such as one edited by hand in
the same pull request, is the project's and reviewed as usual. A file the template renders from a `.jinja` source
matches only when that source has no blocks or comments and every expression in it is a plain name the head's
`.copier-answers.yml` holds a single value for, and putting those values in gives the file exactly; any other `.jinja`
file, such as one with an `{% if %}` block or a filter, is the project's, since the engine doesn't render Jinja and
can't tell what a block's text should be. The pull request writes those answers, so each value put in must be only
letters, digits, spaces, dots, hyphens and underscores, up to 80 characters, or the file is the project's. The engine
trusts that commit only when the template's default branch or one of its tags reaches it: GitHub serves a commit from
any fork of the template at the template's own address, so a commit made in a fork counts as one it can't read. Past the
default branch, a tag that points straight at the commit counts, and otherwise it compares at most three tags, the one
`_commit` names and the newest, so a commit only an older tag reaches leaves those files reviewed as the project's. When
the template can't be read at that commit, or its `copier.yml` lists a pattern, such as `docs/*.md`, instead of a plain
path or folder, every file is the project's, and the run's log says why.

The reviewers are told which changed files are template-owned, and those files don't choose reviewers or rules. A
finding on one isn't posted as a thread: the summary comment lists it once, with its file and line, under "Belongs
upstream, in NCodeGroup/project-template", up to 20 places with a count of the rest, and the check run has the details.
A blocker stays a thread, since it makes the change unsafe to merge. Findings that move upstream don't raise the
review's verdict, and a [re-review](#re-reviews) moves them the same way. An adoption or template update is still reviewed
for what the project chose: its answers, its merged files and its own files.

After three reviews with no comment from someone with write access in between, counted from the summary comments, an
automatic review stops before any model call and posts once "Paused: comment `/review` to resume". An acknowledged
"Code review" check run is completed as "Review paused", so it never stays in progress. Comments the
autopilot posts as the maintainer's account, which start with `Autopilot:`, don't count as the maintainer's. Neither do a
bot's, Dependabot's included, so a Dependabot pull request pauses after three reviews, such as its opening and two
rebases, until someone with write access comments: a `/review` resumes it, and any other comment of theirs,
such as `@dependabot rebase`, starts the count again
([project-template ADR-0041](https://github.com/NCodeGroup/project-template/blob/main/template/docs/decisions/project-template/0041-ncode-review-reviews-and-approves-dependabots-pull-requests.md)).
A `/review` from someone with write access always reviews, and counts as their comment. A comment counts as from someone
with write access by its author's association or, when that doesn't say so, their permission on the repository; one
whose permission can't be read doesn't count.

### Reverts

A pull request that only reverts a commit of the base branch is reviewed for what undoing that commit risks, not for
the code it brings back, once git verifies the revert
([ADR-1016](docs/decisions/1016-a-revert-verified-from-git-is-approved-unless-a-rollback-hazard-or-its-residue-blocks-it.md)):

- A line of a commit message that starts with `This reverts commit <sha>`, as `git revert` and GitHub's Revert button
  write it, names the reverted commit; the title and the description never do. The revert is verified when the commits
  name one such commit, it is on the base branch at the merge base, reverting it there gives the head without a
  conflict, and whatever else the head changes, the residue, touches no line the revert restores. A partial revert, or
  a revert of several commits, gets a normal review.
- A finding on the code the revert brings back is a note: the summary comment lists it, open, under "This revert brings
  back", and the check run has its details, but it gets no thread, isn't verified and doesn't count toward the verdict
  or the approval. A finding is on that code when each of its places is within three lines of a line the revert
  restores, or in a file it restores as a whole. A finding on the residue is a finding, as in any review, and so is any
  other, such as one on a line neither the revert nor the residue changes.
- A `rollback` reviewer, outside the roster, checks what undoing the commit risks: a migration or schema change undone,
  stored data or wire formats the reverted code may have written, a version, release or tag moved back, and removed
  configuration that others may rely on. A re-review runs it too, on what changed since the last review. Its findings
  stay findings and can block, and a rollback call that fails keeps the approval back.
- So a pure revert with no rollback hazard is approved by its first review, with no round of replies to findings on
  code that passed review before. When the commits name a revert that git can't verify, the summary comment says why in
  a "Not reviewed as a revert" line, and the review is a normal one.

### Re-reviews

A review of a pull request the bot has reviewed before, such as a `/review` after changes, is a re-review, so rounds
of review converge:

- it reviews only what changed since the last review: the hunks of the pull request's diff against its merge base
  that differ from that diff at the last reviewed head, which the summary comment records, and what the author took
  out since. Merging the default branch in or rebasing onto it changes nothing by itself, and nothing from the
  default branch is reviewed;
- `correctness` reviews them, and `security` too when what changed since the last review touches a file
  [`sensitive:`](#repository-settings) names or code the selection floor gives to `security` (a path with `auth`,
  `token`, `crypt` and the like in it). Both run on Sonnet unless [`tiers:`](#repository-settings) or
  `NCODE_REVIEW_TIERS` names another model, except that a change to a `sensitive:` file makes the re-review deep: both
  run on Opus, unless `NCODE_REVIEW_TIERS` names them, and verification, when it's on, checks the findings in sensitive
  files on Opus. A re-review is never light. Each reviewer gets the earlier findings and the replies in their threads
  (from people with write access) and checks each unresolved finding against the code now (fixed, still open, or
  answered); when they disagree, still open counts over answered, and answered over fixed. It doesn't raise again what
  was fixed or answered with a reason, or ask to undo what an earlier finding asked for. A finding a reviewer says
  repeats an earlier one, in whatever words, names it: it is listed under "Already raised" with a link to the earlier
  thread, isn't posted again, and doesn't count toward the re-review's verdict
  ([ADR-1008](docs/decisions/1008-one-problem-gets-one-thread.md));
- it posts a new finding only if it is a blocker or should-fix on a line changed since the last review, never a nit;
- when `correctness` and `security` report the same problem, in the same file within three lines and with the same title
  words, it posts it once, at the higher severity, with both reviewers; the log counts these and the findings of the two
  that sit that close without matching;
- with [verification](#how-a-review-runs) on, those findings go through it as a first review's do: a refuted should-fix
  is dropped and listed in the check run, a refuted blocker stays as a should-fix question, and one it can't settle is
  a question one severity lower, so a should-fix it can't settle becomes a nit and isn't posted. A re-review whose
  findings verification refuted or made nits never approves or says it's done, since the maintainer should look at
  what it dropped;
- its summary lists the earlier findings it checked, and says "No further findings above nits" when nothing at or
  above should-fix is left, new or unresolved, so the author knows they can merge. When the earlier review threads
  can't be read, or what changed is only in generated files or files over the size budget, so no reviewer saw it, it
  says so instead, and its verdict is never Approve;
- it closes the loop on the bot's own threads, never anyone else's: it resolves the thread of an earlier finding it
  found fixed when the thread is outdated or its lines changed since the last review. When it finds one still open
  and the thread's last comment is an `Autopilot:` reply from someone with write access, it replies once to say why it
  stays open, ending with a line that asks the maintainer (`@<them>: needs you.`), and never a second time in that
  thread.

A `/review` of the commit already reviewed, or a last reviewed head that can't be fetched any more (after a force-push),
gets a full review instead, and so does a change since the last review whose hunks are more than one part of a first
review holds (160,000 characters): one re-review call per reviewer can't cover it, while a full review splits it into
parts under the run's cost ceiling and the check run names the files it couldn't fit
([ADR-1007](docs/decisions/1007-a-re-review-larger-than-one-part-is-a-full-review.md)). A review whose reviewers all
failed doesn't count as the last review, nor does a re-review any of whose reviewers failed, which posts no findings:
its summary records the head reviewed before it, so the next re-review still covers what it missed.

## Repository settings

A repository keeps its own review settings in `.github/code-review/`, which the project template never renders, so a
template update never touches it. The engine reads the folder from the `base` checkout of the default branch only,
never from the pull request, so a pull request can't soften its own review: one that edits these files is reviewed
with the copy already on the default branch, and the edit itself is reviewed like any other change.

- `config.yml`, every key optional:
  - `sensitive:` path globs for a [deep review](#how-a-review-runs): a pull request that changes a file they match
    gets `correctness` and `security` on Opus for the parts of the diff with it, and verification on Opus for the
    findings in it. None by default.
  - `skip:` path globs that are never reviewed, such as vendored code. The check run lists each changed file they
    skip as "skipped by config", so nothing is dropped silently. When they skip every changed file, no model runs and
    the summary says nothing was reviewed. A glob that matches nearly every path, such as `**` or `**/*`, is a warning
    in the check run; the files it matches are still skipped.
  - `policies:` files, by their path from the repository root, that every reviewer gets as conventions, after the
    conventions from `AGENTS.md`, with their path and within a budget of 40,000 characters of their own. A path that
    is absolute, contains `..` or a backslash, or resolves outside the checkout through a symlink is left out.
  - `tiers:` each reviewer's model, `haiku`, `sonnet` or `opus`, over the engine's defaults. A project reviewer runs
    on `haiku`, like the engine's `hygiene` and `tests`, unless `tiers:` names it. A name that matches no reviewer on
    the roster, engine or project, is a warning in the check run. `security` runs on `sonnet` at least: a lower tier
    is raised to `sonnet`, with a warning. `NCODE_REVIEW_TIERS`, the calling workflow's override, isn't held to that.
- `guidance.md`: the project's own review rules, in the format of `.github/instructions/*.instructions.md`. They join
  the rules the context stage picks from, for every file unless an `applyTo:` frontmatter narrows them.
- `reviewers/*.md`: the project's own reviewers, in the format of [`reviewers/*.md`](reviewers), named with lowercase
  letters, digits and hyphens. Each joins the roster as `project:<name>`, beside the engine's reviewers, never
  replacing one; selection may add it, and a `paths:` frontmatter, a list of globs or one comma-separated string,
  adds it to every pull request that changes a matching file. `shadow: true` in its frontmatter runs it in shadow, as
  for the engine's charters ([Shadow reviewers and prompts](#shadow-reviewers-and-prompts)). Frontmatter with any
  other key, a bad glob or a `shadow:` that isn't `true` or `false` is a warning, and the reviewer loads without its
  paths. At most 10 are loaded.

`config.yml` is read with the [yaml](https://eemeli.org/yaml/) library, and only a small subset is accepted: top-level
keys whose values are lists or, for `tiers:`, a mapping, in block or `[a, b]` style, with comments and quoted strings;
anchors, aliases, tags, multi-line values and deeper nesting are refused. Quote a glob that starts with `*`, since
YAML reads an unquoted one as an alias. A setting the engine can't use, such as an unknown key, a missing policy or
anything outside the subset, gives a warning in the check run, and the review runs with the defaults for that file; it
never fails the run. Globs work like `applyTo:`: `**` spans folders, `*` and `?` stay within one.

For example, NCodeGroup/Identity marks its JOSE, JWT, JWK and secrets projects sensitive, which about 1 in 6 of its
pull requests touch, and its authentication, client and server projects, which make about 1 in 3 deep, at about $1.80
to $2.80 a review ([Identity#437](https://github.com/NCodeGroup/Identity/pull/437)). `*` stays within one folder name, so
`src/NCode.Identity.Jose*/**` covers `Jose`, `Jose.Abstractions` and `Jose.EdDsa`:

```yaml
# .github/code-review/config.yml
sensitive:
  - "src/NCode.Identity.Jose*/**"
  - "src/NCode.Identity.Jwt*/**"
  - "src/NCode.Identity.Jwk/**"
  - "src/NCode.Identity.Secrets*/**"
  - "src/NCode.Identity.OpenId.Authentication*/**"
  - "src/NCode.Identity.OpenId.Accounts.Authentication/**"
  - "src/NCode.Identity.OpenId.Client*/**"
  - "src/NCode.Identity.Server/**"
  - "src/NCode.Identity.Bff.Server/**"
skip:
  - "src/**/Vendored/**"
policies:
  - docs/api-compatibility.md
tiers:
  api-compat: sonnet
  project:oauth-conformance: sonnet
```

```markdown
<!-- .github/code-review/reviewers/oauth-conformance.md -->
---
paths: ["src/**/OAuth/**", "src/**/Oidc/**", "src/**/Jose/**"]
---
# oauth-conformance

Does this change still conform to the OAuth 2.0, OpenID Connect and JOSE specifications it implements?
```

Every reviewer, `api-compat` among them, then gets `docs/api-compatibility.md` in its conventions, and the trace's
`settings` lists the policies, project reviewers, sensitive globs and tiers the review used.

## Opting a repository in

The default review's two keys are organization secrets, stored once and visible only to the repositories that opted in:
`NCODE_REVIEW_APP_PRIVATE_KEY` (the NCode Review app's private key) and `NCODE_REVIEW_BEDROCK_API_KEY` (the Bedrock API
key). Anthropic's federated login needs no API-key secret; Copilot and optional Anthropic API-key access use the
secrets in [Choose the AI provider](#choose-the-ai-provider). Reading,
setting and changing which repositories can read organization secrets needs gh's `admin:org` scope:
`gh auth refresh -h github.com -s admin:org`.

[docs/setup.md](docs/setup.md) gives every step in order, with what to check and what goes wrong; this section and [Approvals](#approvals) are their reference.

From a clone of this repository:

```powershell
# Opt a repository in: its code-review environment (default branch only), and access to both keys.
.\tools\Enable-CodeReview.ps1 -Repo identity-platform

# Several at once. Through pwsh -File, pass them as one value: -Repo a,b or -Repo 'a, b', never -Repo a, b.
pwsh -File .\tools\Enable-CodeReview.ps1 -Repo identity-platform,Identity

# Opt in without prompting for or setting the Bedrock key; the repositories still get access to the existing one.
.\tools\Enable-CodeReview.ps1 -Repo identity-platform -SkipBedrock

# Store the NCode Review Approver's key in each repository's code-review environment, and add it to the approver's installation.
.\tools\Enable-CodeReview.ps1 -Repo identity-platform -ApproverPrivateKeyPath <path to the NCode Review Approver .pem>

# Set or replace the app key, or the Bedrock key (from NCODE_REVIEW_BEDROCK_API_KEY, or a hidden prompt).
.\tools\Enable-CodeReview.ps1 -AppPrivateKeyPath <path to the NCode Review .pem>
.\tools\Enable-CodeReview.ps1 -UpdateBedrockKey
```

The onboarding script grants access to both Bedrock secrets when present. Rotating a key updates the legacy secret if
it exists and creates or updates the canonical secret; legacy-only installations are not silently migrated because
GitHub does not expose their values.

The `code-review` environment holds no secrets. Anthropic's federation rule trusts only jobs in it, so only
default-branch jobs get an Anthropic token. `-WhatIf` shows what would change.

## Training

`pnpm run train` (`training/run.ts`) teaches the bot rules for every NCodeGroup repository. It reads a repository's accepted decision records, its instruction files and the coding conventions in `AGENTS.md`, its review prompts and `docs/`, the maintainer's review comments, and the bot's own findings that the maintainer answered, with the replies and whether each finding was fixed or declined, plus `training/sources/`. A declined finding with a lasting reason teaches what not to report, and a fixed one teaches the rule it enforced. Only the maintainer's replies count. Opus extracts rules into `training/extracted/` and generalizes them by topic into `guidance/`, following `training/feedback.md`. The rules from an instruction file carry its scope, such as production code or test projects. A rerun reuses unchanged extractions, deletes those of sources the repository no longer has (unless `--only` narrows the sources), and finds the repository's folder ignoring case. It runs on Bedrock with `NCODE_REVIEW_BEDROCK_API_KEY`, and the regenerated guidance is reviewed in a pull request; this repository's own reviews skip `training/extracted/` (`.github/code-review/config.yml`), so the review reads `guidance/` ([ADR-1005](docs/decisions/1005-training-learns-from-the-bots-findings-as-the-maintainer-answered-them.md)).

`--list` counts each repository's sources without a model call:

```powershell
node training/run.ts --repo NCodeGroup/identity --checkout ../identity --list
node training/run.ts --repo NCodeGroup/identity --checkout ../identity --extract-only
node training/run.ts --repo NCodeGroup/identity-platform --checkout ../identity-platform --extract-only
node training/run.ts --repo NCodeGroup/project-template --checkout ../project-template --extract-only
node training/run.ts --generalize-only
```

`--topics security-and-crypto,testing` regenerates only the topics it names and keeps the other guidance files, such as when one topic's call failed. `node training/run.ts --retag` rewrites the tags without a model. Changing `training/prompts/extract.md` makes the next run extract every source again. Extracting every source of the three repositories cost about $9 per million characters of source text on 2026-11-14.

Behind an HTTPS proxy, such as a Claude Code cloud session's, set `NODE_USE_ENV_PROXY=1`: Node's `https` module ignores `HTTPS_PROXY` without it, so the training's local proxy would reach Bedrock directly. In a cloud session whose network proxy holds the Bedrock key for `bedrock-runtime.us-west-2.amazonaws.com`, set `AWS_BEARER_TOKEN_BEDROCK` to a placeholder such as `proxy-injected`, which the network proxy replaces. The training reads pull request comments one page at a time, by number, since such a proxy refuses GitHub's next-page links. Where `gh api` isn't available, save each pull request's review threads as the GitHub MCP server's `get_review_comments` returns them, to `<folder>/<repository>/<number>.json` (a later page to `<number>.p2.json`), and pass `--comments <folder>`; those threads carry no diff hunk.

## Evals

`node evals/run.ts` replays the cases in `evals/cases.json` (real pull requests from NCodeGroup repositories with the findings a maintainer expected and the ones that must not appear) through the whole pipeline on Bedrock, and a Sonnet judge compares what the reviewers posted with what was expected. A concern with a `minSeverity` counts only when a finding raises it at that severity or above, so a case can expect a should-fix, or allow a concern as a nit but not as a should-fix. A full run of the first 16 cases cost about $30 without rule checks and $52 with them. It needs `NCODE_REVIEW_BEDROCK_API_KEY` and, for the checkout of each case, `gh`.

The cases come from review comments the learned guidance has read too, so the evals use **held-out guidance** by default: `guidance-holdout/`, built by `pnpm run train -- --generalize-only --holdout-only`, which leaves out the review comments on the cases' pull requests and the decision records they cite. A catch then shows what the bot learned in general, not the answer to that case. `--guidance full` uses the production `guidance/` instead, which scores about twice as high on these cases for that reason. `guidance-holdout/` is derived, so it is ignored by Git; build it once.

`NCODE_REVIEW_RULE_CHECKS=off` turns off the rule checks ([How a review runs](#how-a-review-runs)) to measure what they add. `NCODE_REVIEW_VERIFICATION=off` turns verification off; the report counts the blockers and should-fixes posted, and the findings verification refuted, to compare with it off. `NCODE_REVIEW_TIERS=synthesis=sonnet` runs synthesis on Sonnet instead of Opus, and `NCODE_REVIEW_SYNTHESIS_EFFORT` (`low`, `medium`, `high`, `xhigh` or `max`) sets its effort, for measuring synthesis's cost against its quality. Run each setup at least twice: a run of the first 16 cases varies by about 2 of their 55 expected findings.

Shadow reviewers ([Shadow reviewers and prompts](#shadow-reviewers-and-prompts)) are scored on their own: `--shadow performance` (or `NCODE_REVIEW_SHADOW`) runs `performance` in shadow, and the report gives its catches, must-not violations and findings apart from the live reviewers', whose scores never include them. Precision counts only posted findings, so never theirs; the review's cost includes their calls.

A case with a `reviewed` head is a [re-review](#re-reviews): it carries the findings earlier reviews posted, with their replies, as `earlier`, and `mergeIntoHead` merges a base branch commit into the head first, as `/ship-plan` does. Besides its must-not-flag concerns, a re-review case counts a violation for each finding it posts below should-fix or off the lines changed since its reviewed head, such as code the merge brought in. `re-review-declined-trigger` ([#29](https://github.com/NCodeGroup/code-review/pull/29)), `re-review-merge-of-main` ([#30](https://github.com/NCodeGroup/code-review/pull/30), with main merged in), `re-review-security-floor` ([#71](https://github.com/NCodeGroup/code-review/pull/71), a change to `src/claims.ts`, which the selection floor gives to `security`) and `re-review-sensitive-path` ([#19](https://github.com/NCodeGroup/code-review/pull/19), a change to `src/fetch-head.ts`, which the case's `sensitive` marks, so the re-review goes deep on Opus) are the four. A case's `sensitive` stands in for `config.yml`'s, for a repository that sets none. `--subset re-review` runs just them, and the output has each one's cost (`costUsd`, `reviewCostUsd`).

Each case's pull request is built as the review step builds it: `author` and `authorAssociation` name its author (polewskm, a member, by default), and a description from an author without write access is left out with the issues it closes. `issueAssociations` records the author association of each issue the description closes, by issue number, such as `{ "22": "CONTRIBUTOR" }`; an issue it doesn't name counts as a member's. An issue whose author isn't an owner, member or collaborator is left out, as the review step leaves it out. The evals never look the authors' permissions up, since the smoke eval's token can't read another repository's.

**Declined findings.** Four must-not cases hold findings the maintainer declined, each of a kind `prompts/specialist.md` tells the reviewers not to report: `declined-test-project-rules` (`null!` in an argument-validation test and private nested test doubles, from [NCodeGroup/Identity#548](https://github.com/NCodeGroup/Identity/pull/548)), `declined-pre-release-compatibility` (a compatibility note and a changelog entry asked of a pre-release repository, [NCodeGroup/Identity#807](https://github.com/NCodeGroup/Identity/pull/807)), `declined-renumber-only-line` (older text on lines a renumber only rewrote, from [NCodeGroup/Identity#452](https://github.com/NCodeGroup/Identity/pull/452)) and `declined-other-repository-changelog` (`[Unreleased]` asked of a plan that writes its own dated section, [NCodeGroup/project-template#224](https://github.com/NCodeGroup/project-template/pull/224)). A finding of any severity that raises one of their concerns is a must-not violation. `--subset declined` runs just them, as the Eval workflow's `declined` choice does; the smoke subset keeps its one must-not case, so its baseline and its cost cap hold.

**Precision.** Every posted blocker and should-fix that matches no expected concern goes to an Opus judge, which reads the case's checkout, locked down like the reviewers, with the finding passed as data, and answers `real`, `not-real` or `unsure`: is it a real defect the maintainer would act on? A finding that raises a must-not-flag concern counts as not real without a call. Precision is (matched + real) ÷ all posted blockers and should-fixes, with `unsure` counted apart. Verdicts are cached by case and finding fingerprint (file, severity and the title's words) in `evals/verdicts.json`, so a rerun judges only findings it hasn't seen; commit it with `cases.json` so every run is judged the same way. Each `evals/out/<label>.json` has the precision counts per case and in `summary.precision`, findings per case (`summary.findingsPerCase`: mean, max) and the review's own cost, without the eval's judges (`reviewCostUsd`, and `summary.reviewCostPerCase`).

**Comparing two setups.** `pnpm run eval:compare -- <a.json> <b.json>` (or bare labels from `evals/out/`) prints recall, precision, findings per pull request and cost for both runs, then each case's differences. A recall difference of 2 or less is marked `(noise)`, within one run's variance; the other differences aren't marked, since their variance hasn't been measured. Outputs from before precision, or from a run with `--precision off`, which skips the precision judge's Opus calls, show `—` for it.

**Capping the cost.** `--max-cost <usd>` stops a run once its cost, judges included, passes that many dollars: the case that crossed it finishes, the rest don't start, the output covers the cases that ran, and the run fails. `--subset <name>` runs a named set of cases from `evals/cases.ts` instead of `--only id,id`; a name that matches no case fails the run.

**Smoke eval.** The [Smoke eval](.github/workflows/smoke-eval.yml) workflow runs on every push to `main` that changes `prompts/`, `reviewers/`, `src/config.ts` or `guidance/`, and by hand (`gh workflow run smoke-eval.yml`). It runs in the `code-review` environment with the organization's Bedrock key, so it never runs on a pull request. It runs the `smoke` subset, 4 cases with the must-not case and one large diff, with the production guidance, `--precision off` and `--max-cost 8`. `node evals/smoke.ts check` then compares the run with `evals/baseline-smoke.json`, posts the comparison to the job summary, and fails when caught drops by more than 2, when the must-not case is flagged, or when the two cover different cases. `evals/out` is scanned for secrets before it's uploaded as the `smoke-eval` artifact, since artifacts on a public repository are public. Until `evals/baseline-smoke.json` is first committed, the run passes with a notice, failing only on a flagged must-not case. Once it has been, a run without it fails and names the commit that deleted it, so deleting the file can't turn the gate off; the workflow checks out the full history so the check can tell, and the check fails on a shallow checkout. To adopt a run as the baseline, the first time or after an intended change in what the smoke cases catch or a change to the subset, take `proposed-baseline-smoke.json` from that run's artifact, which is the run without its agent calls and raw findings, and commit it in a pull request:

```powershell
gh run download <run id> -n smoke-eval -D evals/out/smoke
Copy-Item evals/out/smoke/proposed-baseline-smoke.json evals/baseline-smoke.json
```

**Eval workflow.** The [Eval](.github/workflows/eval.yml) workflow runs a named subset by hand from `main` (`gh workflow run eval.yml -f subset=re-review -f verification=on`), in the `code-review` environment with the organization's Bedrock key, so no local key is needed. Its inputs are `subset` (`smoke`, `re-review` or `declined`), `verification` (`on` by default), `tiers` (`NCODE_REVIEW_TIERS`), `synthesis-effort`, `runs` (1 or 2) and `max-cost` per run ($5, $10 or $25). It always uses the production guidance and `--precision off`. Each run's summary goes to the job summary, and `evals/out` is uploaded as `eval-<run id>` after the same secret scan as the smoke eval. Compare runs with `pnpm run eval:compare` after `gh run download <run id> -n eval-<run id> -D evals/out/<name>`.

**Results, 2026-11-01.** On the smoke subset with the production guidance and `--precision off`, two runs each, verification off ([41278266855](https://github.com/NCodeGroup/code-review/actions/runs/41278266855), [41280733222](https://github.com/NCodeGroup/code-review/actions/runs/41280733222)) caught 2 of 3 and 2 of 3 expected findings, with 0 must-not flags, 7 and 8 blockers and should-fixes, and $4.14 and $4.04; with it on ([41278712152](https://github.com/NCodeGroup/code-review/actions/runs/41278712152), [41280198652](https://github.com/NCodeGroup/code-review/actions/runs/41280198652)) it caught 2 of 3 and 2 of 3, with 0 must-not flags, 5 and 5 blockers and should-fixes, and $4.21 and $4.16, of which the verification calls were $0.14, about 3%, so verification is on by default ([#41](https://github.com/NCodeGroup/code-review/issues/41)); this departs from that issue's held-out full-set protocol for cost, since the smoke subset is the gate the repository runs on every prompt change. Synthesis on Sonnet ([41279253481](https://github.com/NCodeGroup/code-review/actions/runs/41279253481)) caught the same 2 of 3 with 0 must-not flags at half synthesis's cost ($0.42 against $0.89 for the 4 cases) and 45% less time (68 s against 122 s), but posted 12 blockers and should-fixes against Opus's 7 and 8, which the autopilot would act on; `NCODE_REVIEW_SYNTHESIS_EFFORT=medium` ([41279660175](https://github.com/NCodeGroup/code-review/actions/runs/41279660175)) saved nothing ($0.95, 134 s, 8 blockers and should-fixes), so synthesis stays on Opus at the SDK's default effort ([#135](https://github.com/NCodeGroup/code-review/issues/135)). The re-review subset (4 cases) cost $0.45 with verification off ([41278561619](https://github.com/NCodeGroup/code-review/actions/runs/41278561619)): $0.02 for `re-review-declined-trigger`, $0.07 for `re-review-merge-of-main`, $0.10 for `re-review-security-floor` and $0.26 for `re-review-sensitive-path`, the deep one on Opus; and $0.12 with it on ([41278639968](https://github.com/NCodeGroup/code-review/actions/runs/41278639968)), with the prompt cache warm: $0.006, $0.005, $0.022 and $0.090. Neither run posted a finding, so nothing was verified; both had 0 must-not flags and both missed `re-review-sensitive-path`'s expected concern ([#123](https://github.com/NCodeGroup/code-review/issues/123)). The log counted 0 merged and 0 `near` findings, so `mergeOverlapping` doesn't merge `near` ones and stays as it is. The runs cost $24.83 in all.

**Results, 2026-11-26.** The declined subset ran once from `main` at 0203938 in the Eval workflow, with the production guidance, `--precision off`, verification on and a `max-cost` of $10 ([45907907288](https://github.com/NCodeGroup/code-review/actions/runs/45907907288)). It had 0 must-not violations: none of its 13 findings raised a declined concern, at any severity. The review cost $4.91 in all, $4.95 with the judges: `declined-test-project-rules` had 0 violations at $1.84, with 10 findings (1 should-fix and 9 nits); `declined-pre-release-compatibility` 0 at $2.17, with 2 nits; `declined-renumber-only-line` 0 at $0.31, with no finding; and `declined-other-repository-changelog` 0 at $0.58, with 1 should-fix. Verification refuted neither of the 2 should-fixes. A later change to `prompts/specialist.md` compares its declined run with this one ([#247](https://github.com/NCodeGroup/code-review/issues/247)).

**Growing the set from verdicts.** `pnpm run eval:confirm` lists the `real` and `not-real` verdicts nobody has confirmed yet (`--verdict real`, `--verdict unsure` or `--sample 5` of each narrow it), each with the command that confirms it. `pnpm run eval:confirm -- --case <id> --fingerprint <fp>` adds a `real` finding to its case in `cases.json` as an expected concern, and a `not-real` one as a must-not-flag concern, and marks the verdict confirmed. `--as expect` or `--as must-not` overrides the judge, and is needed for an `unsure` one. Review the new concern's wording in `cases.json` before committing it. In PowerShell, quote the separator: `pnpm run eval:confirm '--' --case <id> --fingerprint <fp>`.

## Timings

Each model call's record in the trace has `startedAt` and `firstResponseMs`, and the trace's `timings` has the engine's stage times. `node tools/timings.ts <folders>` summarizes downloaded `code-review-trace` artifacts (`gh run download <run id> -n code-review-trace -D traces/<run id>`): each review's phases, then each role's median and p90. In October 2026 a full review's job took a median of 99 s (engine 79 s, of which reviewer calls 40 s and synthesis 24 s), a re-review's 32 s, and a closed pull request's 16 s.

The traces of v1.0.0's review of [#144](https://github.com/NCodeGroup/code-review/pull/144) ([run 41286048709](https://github.com/NCodeGroup/code-review/actions/runs/41286048709)) and 24 reviews in the 2026-11-01 eval outputs showed how the prompt cache is used: reviewer followers read their leader's cache (30.0M tokens read against 3.5M written, over 395 of 396 reviewer calls), but the context, selection and synthesis calls make one request each, so their 3.6M tokens written were read back under 3%. These three calls therefore don't cache their prompts. The reviewer phase took 45–62 s on the large smoke cases and 18–29 s on the small one; production's reviewer phase is still to be read from a week of v1 traces with `node tools/timings.ts`.

The engine's install, `pnpm install --frozen-lockfile --prod --ignore-scripts`, runs in each review, and the action doesn't cache it. In December 2026 it took a median of 3.5 s and a p90 of 4.4 s (2.7–8.0 s) over 25 reviews of this repository on v1.8.0 and v1.9.0, read from the `Install the engine` step's time in each job's log. The review's triggers, `pull_request_target` and `issue_comment`, get read-only access to the default branch's cache, so the review can't save one; a cache would need a workflow on a trusted trigger (`push`, `schedule` or `workflow_dispatch`) in each consumer to save it, and any such run there, including its CI's own dependencies, could then save the entry first. A cache is restored as-is, and its archive can hold files outside the cached folder, into the job that holds the model credentials, and pnpm's integrity check covers only the packages pnpm reads. So a cache would let any trusted-trigger run in any opted-in repository reach those credentials, to save a few seconds. For the same reason the action turns off setup-node's automatic cache (`package-manager-cache: false`). See GitHub's rule, [cache access for low-trust workflow triggers](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#cache-access-for-low-trust-workflow-triggers).

`pnpm run bench:review` runs a review on a fake agent whose calls take each role's production median (1 s = 10 ms) and prints the median of 7 runs. Use it to compare the engine's scheduling before and after a change; `--max-ms` fails the run above a limit.

`pnpm run bench:tests` times each test file on its own, slowest first. `--file` runs one file, and `--max-ms` fails above a limit.

## Checks

Comment `/wif-test` on any issue in this repository. The WIF smoke test workflow checks that a job in the
`code-review` environment gets an Anthropic token, that a job outside it is refused, and that the organization's
Bedrock key works.

## Project

- [CONTRIBUTING.md](CONTRIBUTING.md): how to set up, build, test and propose a change; the dev container, [.devcontainer/devcontainer.json](.devcontainer/devcontainer.json), sets up a GitHub Codespace or VS Code's Dev Containers with the tools it needs.
- [SECURITY.md](SECURITY.md): how to report a vulnerability privately.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), [GOVERNANCE.md](GOVERNANCE.md) and [ROADMAP.md](ROADMAP.md): how we work together, who decides, and where the project is going.
- [docs/architecture.md](docs/architecture.md) and [docs/assurance-case.md](docs/assurance-case.md): how the project is built, and why it meets its security requirements.
- [docs/decisions/](docs/decisions/README.md): the decisions behind the design, the project's and the template's.
- [docs/replies.md](docs/replies.md): the replies the maintainers post to people outside the project.
- [CHANGELOG.md](CHANGELOG.md): what changed in each release, in the Keep a Changelog format.

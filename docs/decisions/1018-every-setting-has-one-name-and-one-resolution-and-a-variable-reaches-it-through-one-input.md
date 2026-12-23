# 1018. Every setting has one name and one resolution, and a variable reaches it through one input

- **Status:** Accepted
- **Date:** 2026-12-22
- **Deciders:** Marcin Polewski
- **Amends:** 1017

## Context

The action's settings reached the engine by three unrelated routes: sixteen as `with:` inputs, eight (the provider, the
cost ceiling, the verification, tier, effort, rule-check and shadow settings) only as environment variables on the
calling job, and none from a repository or organization variable. A variable or secret set once for the organization
therefore did nothing until each consumer's workflow passed it by hand, and nothing said so: the provider selection set
as an organization variable left every review on Bedrock.

GitHub decides what a composite action can read. Probed on 2026-12-22 (Actions runs 51221219904 and 51229297812 in this
repository): the `vars` and `secrets` contexts are not available in a composite action, and loading one that uses them
fails with `Unrecognized named-value`. Inputs are, and so are the `env` of the calling job and of the calling step, which
reach the action's shell steps as environment variables; a composite step's own `env:` overrides the caller's, and an
input a caller passes as an empty string overrides the input's default. A caller can pass `${{ vars.X }}` or
`${{ toJSON(vars) }}` through `with:`.

## Decision

Every setting has one canonical name, `NCODE_REVIEW_<NAME>`, and one action input of the same name in kebab case. Its
value is the first nonempty one of its input, its environment variable in the calling job or step (the older
`CODE_REVIEW_<NAME>` name too), the repository or organization variable of that name, and its default. An empty value is
never a value, because a workflow expression can't tell it from an absent one.

The variables arrive through one input, `variables`, which a caller sets once to `${{ toJSON(vars) }}`. The action's first
step, `src/options.ts`, resolves every setting from a registry that holds each one's default, writes the results as step
outputs and logs where each non-default value came from; every later step reads a setting from those outputs, never from
its input. Every setting input defaults to an empty string in `action.yml`, and the defaults live in the registry.

Credentials are not settings. They come from their input or, for the model credentials (`bedrock-api-key`,
`anthropic-api-key`, `copilot-token`), their environment variable; `app-private-key`, `approver-private-key` and
`github-token` come from their input alone, since a job's environment reaches every step, the review step included, and
that step must never hold the app's keys. A credential is never read from a variable: GitHub keeps a variable in plain
text, so one named as a credential is ignored with a warning that doesn't print its value. A caller passes each
credential once, from the secret of the same name, and an empty secret is an empty input.

A test holds the registry, `action.yml`, the engine and the README to the same list: it fails on an input the registry
lacks, a setting input read outside the resolver, an environment name the engine reads and the registry lacks, and a
setting or input the README doesn't document.

## Options considered

1. Read `vars` in the action. GitHub doesn't allow it in a composite action.
2. Pass each setting as its own `${{ vars.NAME }}` input in every caller. It works, but each new setting needs an edit in
   every consumer, and a consumer that misses one silently ignores the organization's choice.
3. Replace the action with a reusable workflow, which can read `vars` and inherit secrets. It changes the job's claims
   that Anthropic's federation rule trusts, runs the review in a job the caller doesn't own, and gives every caller secret
   the workflow, so the model credentials and the review's isolation would be redesigned for a convenience.
4. One `variables` input, resolved by a registry (chosen). A caller edits its workflow once; a later setting, default or
   organization-wide choice needs no consumer edit.

## Consequences

- A setting set as an organization or repository variable takes effect in every consumer whose workflow passes
  `variables`, and the log says which level supplied it, such as
  `Setting provider is copilot, from the NCODE_REVIEW_PROVIDER variable.`
- An organization variable applies to every repository it is visible to, so selecting `copilot` there makes each reviewing
  repository need `copilot-token`, because an explicit provider doesn't fall back (ADR-1017). A repository variable of the
  same name overrides the organization's.
- A caller still passes the credentials it uses, since GitHub allows nothing else. Passing all of them, from secrets that
  may not exist, makes a later credential change an organization-level change alone.
- The `NCODE_REVIEW_INPUT_*` hand-off in `action.yml` repeats each setting once; the test keeps it complete.
- A setting resolved in the first step reaches the review step as its `NCODE_REVIEW_<NAME>` environment variable, so a
  job-level value set under the older `CODE_REVIEW_` name keeps working and is overridden by an input.

## References

- [ADR-1017](1017-a-caller-may-select-the-review-provider.md): A caller may select a provider explicitly, while the default retains Bedrock-first selection
- `src/options.ts`, `action.yml`, `test/options.test.ts`, `test/settings-contract.test.ts`

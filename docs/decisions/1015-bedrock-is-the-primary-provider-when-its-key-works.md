# 1015. Bedrock is the primary provider when its key works, and a run that starts on Bedrock stays there

- **Status:** Accepted (amended by 1017)
- **Date:** 2026-12-12
- **Deciders:** Marcin Polewski

## Context

A review pays for its model calls in one of two ways: through Amazon Bedrock, with the API key a caller passes as
`bedrock-api-key`, or through the Claude API, with the Anthropic organization's API credits, after a federated login
into the workspace `workspace-id` names. `chooseProvider` in `src/provider.ts` picks one before the first model call,
with a one-token call to each provider it tries, and `runAgent` in `src/agent.ts` moves a run from the Claude API to
Bedrock partway when the credits run out.

When the Claude API is tried first, the provider depends on whether the organization holds API credits, not on the
action's configuration: credits bought for unrelated work move every review onto the Claude API and bill the review
workspace ([#294](https://github.com/NCodeGroup/code-review/issues/294)). What pays for a review is something a
consumer observes, on its bill and in the check run's cost line.

## Decision

A run with a Bedrock key that Bedrock accepts reviews on Bedrock. The Claude API pays only when the run has no Bedrock
key, or when Bedrock refuses the key, throttles it or is over its quota. A run that starts on Bedrock stays there.

- `chooseProvider` calls Bedrock first with the key. When Bedrock doesn't refuse it, as `bedrockRefusal` reads the
  answer, the run is on Bedrock, and the Anthropic login isn't used: no Anthropic token is requested and the Claude
  API isn't called.
- When Bedrock refuses the key (HTTP 401 or 403), throttles it or is over its quota (HTTP 429, `ThrottlingException`
  or `ServiceQuotaExceededException`), or the run has no key, the Anthropic login and a one-token call to the Claude
  API decide. When that call fails too, there is no provider, and `NoProviderError` names both reasons, Bedrock's
  first, so the check run reads "Review budget used up".
- The `Provider:` log line and the trace's `providerReason` say why, such as `Bedrock, because the run has a Bedrock
  key that Bedrock accepts` or `the Claude API, because Bedrock refused the key: HTTP 403`.
- A call that Bedrock refuses or throttles partway through a run that started on Bedrock fails as any failed call
  does; the run never moves to the Claude API. A run that starts on the Claude API because Bedrock throttled its key
  or was over its quota moves to Bedrock when the credits run out partway, since that refusal can pass: the choice
  `chooseProvider` returns carries it as `bedrockThrottled`, and `bedrockFallbackFor` sets up the move only then. A run
  whose key Bedrock refused (HTTP 401 or 403), or that has no key, stays on the Claude API: a rerun on a refused key
  fails too.
- The order is not a setting.

## Options considered

1. Keep the Claude API first, with a spend limit on the workspace to force the move to Bedrock. What pays then depends
   on the organization's credits and a Console setting, not on the action's configuration.
2. Add a setting that chooses the order. One rule, Bedrock first whenever its key works, is all a caller needs, and a
   setting is one more input to get wrong.
3. Bedrock first, and a run that starts on Bedrock moves to the Claude API when Bedrock refuses or throttles a call
   partway. It finishes more reviews while Bedrock is throttling, but it bills the Claude API workspace in the middle of
   a review without the caller choosing it, which is what the order exists to prevent. Claude Code already retries a
   rate-limited request before a call fails, and the next run checks Bedrock again and takes the Claude API when
   Bedrock still refuses. It also adds a second switch to `runAgent`, with its own tests.
4. Bedrock first, and a run that starts on Bedrock stays there.

The fourth wins: it keeps what pays for a review a matter of the action's configuration, with the fewest moving parts.

## Consequences

- Reviews pay through Bedrock whenever its key works, whatever API credits the organization holds, so the workspace
  needs no spend limit to keep them there.
- A run whose Bedrock key Bedrock refuses or throttles when it starts pays through the Claude API when the login
  works, and its `Provider:` line names Bedrock's answer.
- When the credits run out partway, a run that started on the Claude API because Bedrock throttled its key reruns the
  refused call on Bedrock; one whose key Bedrock refused fails the call, as a run without a Bedrock key does.
- A run with a working key makes one call to Bedrock before it reviews and none to Anthropic; a run that falls back
  makes one to each.
- Bedrock throttling partway through a review fails the calls it refuses, as on a run without the Anthropic login; the
  next review checks Bedrock again.

## References

- `src/provider.ts`, `src/agent.ts`
- `test/acknowledge.test.ts`, `test/fallback.test.ts`
- [#294](https://github.com/NCodeGroup/code-review/issues/294)

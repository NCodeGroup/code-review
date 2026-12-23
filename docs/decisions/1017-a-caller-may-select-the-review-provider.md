# 1017. A caller may select the review provider

- **Status:** Accepted (amended by 1018)
- **Date:** 2026-12-22
- **Deciders:** Marcin Polewski
- **Amends:** 1015

## Context

The bespoke review pipeline uses Claude through Bedrock or Anthropic. A caller may instead want to pay through a
personal Copilot entitlement, or use an Anthropic API key, while retaining a straightforward rollback to Bedrock.
The billing and credential boundaries differ between providers.

## Decision

`NCODE_REVIEW_PROVIDER` selects `auto`, `bedrock`, `anthropic` or `copilot`. `auto` remains the default and keeps
ADR-1015's Bedrock-first behavior. An explicit provider does not switch to a different provider when it fails.
Credentials come from action inputs or their corresponding environment variables.

Copilot runs the existing review pipeline through an isolated Copilot runtime with an explicit token and only the
checkout read, search and list tools. Its usage is reported in premium requests when available, not as dollars.
The dollar-based review and per-call ceilings do not apply to Copilot.

## Options considered

1. Replace Bedrock outright. This removes a proven fallback and changes every caller's billing.
2. Keep the existing default and make other providers opt-in. This permits an isolated pilot and a configuration-only
   rollback, without changing existing callers.

The second option preserves existing behavior while letting callers choose how reviews are billed.

## Consequences

- Existing callers retain the Bedrock-first selection and its existing dollar limits.
- A caller that selects Copilot must provision a token with Copilot Requests permission and manage premium usage
  separately; the Copilot runtime holds the token rather than receiving a proxy placeholder.
- A selected provider's authentication or runtime failure does not silently bill another provider.

## References

- [ADR-1015](1015-bedrock-is-the-primary-provider-when-its-key-works.md): Bedrock is the primary provider when its key works, and a run that starts on Bedrock stays there
- `src/provider.ts`, `src/copilot.ts`, `action.yml`

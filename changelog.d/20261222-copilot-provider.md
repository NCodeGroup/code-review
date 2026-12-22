### Added

- Opt in to GitHub Copilot or an Anthropic API key with `NCODE_REVIEW_PROVIDER`, while retaining the existing Bedrock-first default.
- Configure credentials with the `copilot-token` and `anthropic-api-key` inputs, or with `NCODE_REVIEW_COPILOT_TOKEN`, `NCODE_REVIEW_ANTHROPIC_API_KEY` and `NCODE_REVIEW_BEDROCK_API_KEY`.
- Use `NCODE_REVIEW_` settings alongside the existing `CODE_REVIEW_` aliases. The onboarding script provisions the canonical Bedrock secret while preserving existing legacy grants and rotations.
- Report Copilot premium requests when available; existing dollar spending ceilings do not limit Copilot usage.

### Added

- Every setting has one canonical name, `NCODE_REVIEW_<NAME>`, and an input of the same name, so the provider, cost ceiling, verification, tiers, synthesis effort, rule checks and shadow settings that were environment-only are inputs too ([ADR-1018](docs/decisions/1018-every-setting-has-one-name-and-one-resolution-and-a-variable-reaches-it-through-one-input.md)).
- A repository or organization variable named `NCODE_REVIEW_<NAME>` sets the setting of that name for every consumer whose workflow passes `variables: ${{ toJSON(vars) }}`. A setting's value is the first nonempty one of its input, its environment variable, that variable and its default, and the action's first step logs which one supplied each non-default value.

### Changed

- Every setting input defaults to empty in `action.yml`, with the defaults held in `src/options.ts`, so an input a caller passes empty falls through to the next level. The effective defaults are unchanged.
- A job-level `NCODE_REVIEW_<NAME>` environment variable now applies to every setting whose input is empty, including `NCODE_REVIEW_PR_PATH`, `NCODE_REVIEW_BASE_PATH`, `NCODE_REVIEW_REVIEW_FORKS`, `NCODE_REVIEW_APPROVE` and the client and Anthropic IDs, which a release before this one took only from their inputs; a nonempty input still wins.
- A credential found among the variables is ignored with a warning that doesn't print its value; credentials still come only from their input or, for the Bedrock, Anthropic and Copilot credentials, their environment variable.

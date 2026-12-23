### Fixed

- The action loads again. v1.12.0's `action.yml` held a workflow expression in the `variables` input's description, which GitHub evaluates and can't resolve there, so every job that used v1.12.0 failed in "Set up job" with `Unrecognized named-value: 'vars'`. A test now fails on any expression that names `vars` or `secrets` anywhere in the manifest, wrapped across lines or not ([#322](https://github.com/NCodeGroup/code-review/issues/322)).

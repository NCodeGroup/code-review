# 0203. A pnpm project commits its lock file, and a package manager change moves the default commands

- **Status:** Accepted
- **Date:** 2026-12-06
- **Amends:** 0202

## Context

[ADR-0202](0202-nodejs-packages-are-installed-with-pnpm.md) makes pnpm the Node.js package manager and commits
`pnpm-lock.yaml`, and an existing project moves to pnpm by setting its `package_manager` answer with
`.template/Update-Project.ps1 -Data @{ package_manager = 'pnpm' }`. The `build_command` and `test_command` answers
default to `<package_manager> run build` and `<package_manager> run test`, but an update keeps every recorded answer,
so they keep naming the manager the project leaves, and so do the files the template renders from them. Once
`package.json` names pnpm in its `packageManager` field, pnpm writes `pnpm-lock.yaml` on the first `pnpm install` or
`pnpm run`, to record pnpm itself, also in a project with no dependency. CI installs only when that file exists, so
its build writes the file, and its check that the build and the tests change no file fails on it.

## Decision

1. A pnpm project commits `pnpm-lock.yaml` once `package.json` names pnpm, also while `package.json` lists no
   dependency.
2. When an update's `-Data` changes `package_manager`, each of `build_command` and `test_command` that holds the
   default of the manager the project leaves, `<manager> run build` or `<manager> run test`, takes the default of the
   manager `-Data` names, unless `-Data` sets it too, and the update says so. A project whose answers lack
   `package_manager` had npm.
3. After such an update, the update names each of the two answers that still runs the manager the project left, and,
   for pnpm, the `pnpm-lock.yaml` to commit when the project has none.

This amends ADR-0202, whose second decision commits the lock file without saying from when, and whose sixth leaves a
move to pnpm to an issue of its own.

## Options considered

- The update runs `pnpm install` to write the lock file. Rejected: the update would need pnpm, the network and the
  project's dependencies, and would write a file the project owns.
- The update leaves the commands as they are and only names them. Rejected: a default the project never chose keeps
  naming a manager the project left.
- The update moves the defaults and names the rest (chosen): a command the project wrote stays its own, and the note
  names it.

## Consequences

- A project that moves to pnpm keeps its default build and test commands working without passing them in `-Data`.
- A pnpm project's CI never writes a lock file its commit lacks.
- A command the project wrote itself that runs the manager it left is named, not changed.

## References

- [ADR-0202](0202-nodejs-packages-are-installed-with-pnpm.md): Node.js packages are installed with pnpm
- `copier.yml`: the `build_command` and `test_command` defaults
- `.template/Update-Project.ps1`

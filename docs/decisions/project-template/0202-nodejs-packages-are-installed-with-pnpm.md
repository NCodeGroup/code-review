# 0202. Node.js packages are installed with pnpm

- **Status:** Accepted (amended by 0203)
- **Date:** 2026-12-06

## Context

A Node.js project can install its packages with npm, pnpm, Yarn or Bun, and without a standard each project chooses and
argues the choice again. A package manager decides what a dependency can reach and run:
[ADR-0008](0008-external-inputs-are-pinned-and-kept-current.md) pins external inputs and
[ADR-0009](0009-new-dependency-versions-wait-a-cooldown.md) holds a new version back three days, and Dependabot enforces
that only for the updates it proposes, not for a version a person adds. Current Node.js releases (25 and later) no
longer bundle Corepack.

## Decision

1. Every project that installs Node.js packages uses pnpm: a `stack: node` project, whose `package_manager` answer
   defaults to `pnpm`, and a project of another stack that adds Node.js packages of its own (`uses_node`), such as a web
   page built with Vite beside a .NET project.
2. `package.json` pins pnpm's version in its `packageManager` field, which `pnpm init` writes. `pnpm-lock.yaml` is
   committed, and no other package manager's lock file is.
3. [`pnpm-workspace.yaml`](https://pnpm.io/settings), beside `package.json`, sets `minimumReleaseAge: 4320`, ADR-0009's
   three days in minutes, and never less: pnpm's own default, 1440, is shorter than Dependabot's cooldown. The template
   writes this file, project-owned, for a `stack: node` project; a project of another stack writes the same file beside
   its `package.json`.
4. pnpm runs no dependency's build (install) script unless `allowBuilds` in `pnpm-workspace.yaml` allows that package,
   and `strictDepBuilds: true`, which the file sets rather than leaving it to the default of the pnpm version a project
   pins, fails the install on one not reviewed. Each `allowBuilds` entry has a comment saying why the package needs its
   script.
5. CI and the Copilot setup install pnpm with [`pnpm/action-setup`](https://github.com/pnpm/action-setup), pinned to a
   full commit SHA (ADR-0008), which installs the version `packageManager` names, once `package.json` exists. The dev
   container stands in for it with `npm install --global` of that version, as
   [ADR-0062](0062-a-projects-dev-container-is-set-up-as-copilots-runner-is.md) has it stand in for each action. Each
   machine installs pnpm once, with `npm install --global pnpm`, which then runs the version a project's
   `packageManager` names.
6. An existing project keeps its `package_manager` answer: an update keeps every answer, and `Update-Project.ps1` gives a
   Node.js project whose answers lack it, from before the question, `npm`, the manager it had. Moving an existing
   project to pnpm is an issue of its own.

## Options considered

- npm. Rejected: a flat `node_modules` lets code import a dependency it didn't declare, and it runs
  every dependency's install scripts unless told not to.
- Yarn. Rejected: its strict Plug'n'Play mode breaks tools that expect `node_modules`, and it needs Corepack, which
  Node.js no longer bundles.
- Bun. Rejected: its installer comes with a second JavaScript runtime beside the Node.js that `.node-version` and nvs
  select ([ADR-0200](0200-nodejs-comes-from-nvs-and-a-node-version-file.md)).
- pnpm (chosen): strict `node_modules`, build scripts off unless allowed, `minimumReleaseAge` enforcing ADR-0009 in the
  tool, and workspaces for a repository of several packages.

## Consequences

- CI needs `packageManager` in `package.json`, or the pnpm setup step fails.
- Each machine installs pnpm once.
- A package with a build script fails the install until its `allowBuilds` entry is written.
- A version newer than three days fails to install until an explicit, commented `minimumReleaseAgeExclude` entry, the
  exception ADR-0009 item 3 allows.
- Existing projects on npm, Yarn or Bun keep working unchanged.

## References

- `pnpm-workspace.yaml`
- [pnpm settings](https://pnpm.io/settings)
- [pnpm/action-setup](https://github.com/pnpm/action-setup)
- [ADR-0008](0008-external-inputs-are-pinned-and-kept-current.md): External inputs are pinned exactly and kept current
- [ADR-0009](0009-new-dependency-versions-wait-a-cooldown.md): A new dependency version waits three days before it is adopted
- [ADR-0062](0062-a-projects-dev-container-is-set-up-as-copilots-runner-is.md): A project's dev container is set up as Copilot's runner is
- [ADR-0200](0200-nodejs-comes-from-nvs-and-a-node-version-file.md): Node.js comes from nvs and a `.node-version` file

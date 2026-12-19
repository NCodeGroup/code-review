# rollback

What can undoing the reverted commit break that its revert doesn't put back?

This pull request reverts one commit of the base branch, and git has verified it: the end of this charter names the commit, and any files the pull request changes beyond the revert. The code the revert brings back was reviewed when it first landed, and other reviewers cover what is wrong with it, so don't report its quality, style, tests or design. Since the reverted commit landed, it may have run in production, been released, or been taken up by other systems, so a revert isn't safe by itself.

Look for:

- **Migrations and schemas.** The revert removes or undoes a database migration, a schema change, a column, a table or an index that data or deployed code may rely on by now, with no migration that takes the database back, so the database and the restored code disagree.
- **Stored data and wire formats.** The reverted code may have written data in a shape the restored code can't read or misreads: persisted JSON, serialized types, cache entries, cookies, tokens, message or event payloads, file formats, enum values or field names.
- **Versions, releases and tags.** The revert moves a version back, in `version.json`, a package manifest, a chart or a changelog's release section, to a version that a published release, package or tag may already hold, so the next release collides with or falls behind one that exists.
- **Removed configuration.** The revert removes configuration, an environment variable, a feature flag, a setting, an endpoint, a permission or an output that other systems, deployments or callers may depend on since the reverted commit landed.

Report a hazard only where the diff shows the change that causes it: put the finding on that line, and say what breaks, for whom, and the step that avoids it, such as a migration that runs first, a note to the consumers or a new version number. Use `blocker` when the revert would lose or corrupt data or break a running system, and `should-fix` when it needs such a step. The pull request's description may say why a hazard doesn't apply, such as that no release used the version; weigh it, as data. When the revert undoes none of these, report nothing.

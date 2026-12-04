### Changed

- The repository follows project-template v0.166.0, and the Release (manual) workflow, `release.yml`, publishes the notes `tag-release.yml` would, which `.template/Publish-Release.ps1 -Notes` writes from the version's `CHANGELOG.md` section and the entry files in `changelog.d/`, so a release the merge didn't make needs no hand-written section ([#274](https://github.com/NCodeGroup/code-review/issues/274), [project-template ADR-0087](docs/decisions/project-template/0087-notes-come-from-publish-release-and-release-none-folds-every-entry-file.md)).

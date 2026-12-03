// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { listsChanges, releaseNotes } from '../tools/release-notes.ts';

const changelog = `# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Changed

- Something not released yet.

## [0.3.1] - 2026-10-31

### Changed

- Releases are immutable from this one on.

## [0.3.0] - 2026-10-31

### Added

- A reviewer.

### Fixed

- A bug ([#22](https://github.com/NCodeGroup/code-review/pull/22)).

## [0.1.0] - 2026-10-30

### Added

- The first release.

[unreleased]: https://github.com/NCodeGroup/code-review/compare/v0.3.1...HEAD
[0.3.1]: https://github.com/NCodeGroup/code-review/compare/v0.3.0...v0.3.1
[0.1.0]: https://github.com/NCodeGroup/code-review/releases/tag/v0.1.0
`;

test("releaseNotes returns the version's section up to the next one", () => {
  assert.equal(
    releaseNotes(changelog, '0.3.0'),
    '### Added\n\n- A reviewer.\n\n### Fixed\n\n- A bug ([#22](https://github.com/NCodeGroup/code-review/pull/22)).\n',
  );
});

test('releaseNotes stops the last section at the link definitions', () => {
  assert.equal(releaseNotes(changelog, '0.1.0'), '### Added\n\n- The first release.\n');
});

test('releaseNotes reads a changelog with CRLF line endings', () => {
  assert.equal(
    releaseNotes(changelog.replaceAll('\n', '\r\n'), '0.3.1'),
    '### Changed\n\n- Releases are immutable from this one on.\n',
  );
});

test('releaseNotes fails when the version has no section', () => {
  assert.throws(() => releaseNotes(changelog, '0.4.0'), /no '## \[0\.4\.0\] - YYYY-MM-DD' section/);
});

test('releaseNotes matches the version exactly, not as a pattern or a prefix', () => {
  for (const heading of ['## [0x3y1] - 2026-10-31', '## [0.3.1x] - 2026-10-31', '### [0.3.1] - 2026-10-31']) {
    assert.throws(
      () => releaseNotes(changelog.replace('## [0.3.1] - 2026-10-31', heading), '0.3.1'),
      /no '## \[0\.3\.1\]/,
      heading,
    );
  }
  assert.throws(() => releaseNotes(changelog, '0.3.10'), /no '## \[0\.3\.10\]/);
});

test('releaseNotes fails on a heading without a date', () => {
  assert.throws(
    () => releaseNotes(changelog.replace('## [0.3.1] - 2026-10-31', '## [0.3.1]'), '0.3.1'),
    /heading for 0\.3\.1 is '## \[0\.3\.1\]'/,
  );
});

test("releaseNotes fails on a date that isn't YYYY-MM-DD or isn't on the calendar", () => {
  for (const date of ['31.10.2026', '2026-10-31 (draft)', '2026-02-30', '2026-13-01']) {
    assert.throws(
      () => releaseNotes(changelog.replace('## [0.3.1] - 2026-10-31', `## [0.3.1] - ${date}`), '0.3.1'),
      /write it as '## \[0\.3\.1\] - YYYY-MM-DD'/,
      date,
    );
  }
});

test('releaseNotes fails on a section with no entries', () => {
  const empty = changelog.replace('### Changed\n\n- Releases are immutable from this one on.\n', '### Changed\n\n');
  assert.throws(() => releaseNotes(empty, '0.3.1'), /section for 0\.3\.1 lists no changes/);
});

test('releaseNotes fails on two sections for the version', () => {
  const twice = changelog.replace('## [0.1.0] - 2026-10-30', '## [0.3.1] - 2026-10-30');
  assert.throws(() => releaseNotes(twice, '0.3.1'), /more than one section for 0\.3\.1/);
});

test('releaseNotes keeps a heading inside a fenced block as part of the section', () => {
  const fenced = changelog.replace(
    '- Releases are immutable from this one on.\n',
    '- Releases are immutable from this one on.\n\n```markdown\n## [0.3.1] - 2026-10-31\n[x]: y\n```\n',
  );
  assert.equal(
    releaseNotes(fenced, '0.3.1'),
    '### Changed\n\n- Releases are immutable from this one on.\n\n```markdown\n## [0.3.1] - 2026-10-31\n[x]: y\n```\n',
  );
});

test('releaseNotes closes a fence only with its own marker, at least as long', () => {
  const block = '```\n~~~\n```markdown\n## [0.3.0] - 2026-10-31\n``\n````\n';
  const fenced = changelog.replace(
    '- Releases are immutable from this one on.\n',
    `- Releases are immutable from this one on.\n\n${block}`,
  );
  assert.equal(
    releaseNotes(fenced, '0.3.1'),
    `### Changed\n\n- Releases are immutable from this one on.\n\n${block.trimEnd()}\n`,
  );
  const tilde = changelog.replace(
    '- Releases are immutable from this one on.\n',
    '- Releases are immutable from this one on.\n\n~~~~\n```\n## [0.1.0] - 2026-10-30\n~~~~\n',
  );
  assert.match(releaseNotes(tilde, '0.3.1'), /~~~~\n```\n## \[0\.1\.0\] - 2026-10-30\n~~~~\n$/);
  assert.equal(releaseNotes(tilde, '0.1.0'), '### Added\n\n- The first release.\n');
});

test('releaseNotes reads a backtick line whose info string holds a backtick as inline code, not a fence', () => {
  const inline = changelog.replace('- Something not released yet.\n', '- Something not released yet.\n\n```a`b```\n');
  assert.equal(releaseNotes(inline, '0.3.1'), releaseNotes(changelog, '0.3.1'));
});

test("releaseNotes says when a fence that is never closed hides the version's heading", () => {
  const unclosed = changelog.replace('- Something not released yet.\n', '- Something not released yet.\n\n```\n');
  assert.throws(
    () => releaseNotes(unclosed, '0.3.1'),
    /no '## \[0\.3\.1\] - YYYY-MM-DD' section; .* A code fence opened on line 11 is never closed/,
  );
});

test('releaseNotes fails on a section with a fence that is never closed', () => {
  const unclosed = `${changelog.slice(0, changelog.indexOf('[unreleased]:'))}\`\`\`text\n`.replace(
    '- The first release.\n',
    '- The first release.\n\n~~~\n',
  );
  assert.throws(
    () => releaseNotes(unclosed, '0.1.0'),
    /section for 0\.1\.0 has a code fence on line 33 that is never closed/,
  );
});

test('releaseNotes takes numbered entries as changes', () => {
  const numbered = changelog.replace(
    '- Releases are immutable from this one on.',
    '1. Releases are immutable from this one on.\n2) And signed.',
  );
  assert.equal(
    releaseNotes(numbered, '0.3.1'),
    '### Changed\n\n1. Releases are immutable from this one on.\n2) And signed.\n',
  );
});

test('listsChanges takes a bullet or a number with its text on the same line', () => {
  for (const text of ['- x', '  * x', '+ x', '1. x', '2) x', '### Added\n\n- x\n'])
    assert.equal(listsChanges(text), true, text);
  for (const text of ['-\nx', '1.\n\nx', '### Added', '-x', '']) assert.equal(listsChanges(text), false, text);
});

test("releaseNotes refuses a version that isn't MAJOR.MINOR.PATCH", () => {
  for (const version of ['', 'v0.3.1', '0.3', '0.3.1-rc.1', '.*']) {
    assert.throws(() => releaseNotes(changelog, version), /isn't MAJOR\.MINOR\.PATCH/, version);
  }
});

const made: string[] = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

// The Release workflow relies on the script's exit code and output, so these run it as a process.
const script = fileURLToPath(new URL('../tools/release-notes.ts', import.meta.url));
function scratch() {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-notes-'));
  made.push(dir);
  return dir;
}
function spawn(args: string[], cwd: string) {
  return spawnSync(process.execPath, [script, ...args], { cwd, encoding: 'utf8' });
}
function run(...args: string[]) {
  const dir = scratch();
  const file = path.join(dir, 'CHANGELOG.md');
  writeFileSync(file, changelog);
  return spawn([...args, file], dir);
}

test('the script prints the section and exits 0', () => {
  const result = run('0.3.1');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '### Changed\n\n- Releases are immutable from this one on.\n');
});

test('the script runs when called by a relative path, as the workflow calls it', () => {
  const dir = scratch();
  const file = path.join(dir, 'CHANGELOG.md');
  writeFileSync(file, changelog);
  const root = fileURLToPath(new URL('..', import.meta.url));
  const result = spawnSync(process.execPath, [path.join('tools', 'release-notes.ts'), '0.3.1', file], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '### Changed\n\n- Releases are immutable from this one on.\n');
});

test('the script prints an error annotation and exits 1 when the section is missing', () => {
  const result = run('0.4.0');
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^::error::CHANGELOG\.md has no '## \[0\.4\.0\] - YYYY-MM-DD' section/);
});

test('the script prints its usage and exits 1 without a version', () => {
  const result = spawn([], scratch());
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^::error::Usage: node tools\/release-notes\.ts <version> \[<changelog>\]/);
});

test("the script prints an error annotation and exits 1 when the changelog can't be read", () => {
  const dir = scratch();
  const result = spawn(['0.3.1', path.join(dir, 'missing.md')], dir);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^::error::ENOENT/);
});

type Step = {
  name?: string;
  id?: string;
  uses?: string;
  if?: string;
  shell?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};
type Workflow = {
  jobs: Record<string, { needs?: string | string[]; permissions?: Record<string, string>; steps: Step[] }>;
};
const readWorkflow = (name: string) =>
  parse(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8')) as Workflow;

test('release.yml signs the tag it makes with gitsign, as tag-release.yml does', () => {
  const manual = readWorkflow('release.yml').jobs['release']!;
  const tagRelease = readWorkflow('tag-release.yml');
  const onMerge = tagRelease.jobs['release']!;
  const isGitsign = (step: Step) => step.uses?.startsWith('chainguard-dev/actions/setup-gitsign@') ?? false;
  const isVisibility = (step: Step) => step.name === 'Read whether the repository is public';

  const o = onMerge.steps.find(isGitsign);
  assert.ok(o, 'tag-release.yml has a setup-gitsign step');
  assert.equal(o.if, "needs.policy.outputs.public == 'true'");
  const onMergeVisibility = tagRelease.jobs['policy']?.steps.find(isVisibility);
  assert.ok(onMergeVisibility, "tag-release.yml's policy job reads whether the repository is public");
  const visibilityIndex = manual.steps.findIndex(isVisibility);
  const visibility = manual.steps[visibilityIndex];
  assert.deepEqual(
    { id: visibility?.id, shell: visibility?.shell, run: visibility?.run },
    { id: 'visibility', shell: onMergeVisibility.shell, run: onMergeVisibility.run },
  );
  const gitsignIndex = manual.steps.findIndex(isGitsign);
  const m = manual.steps[gitsignIndex];
  assert.ok(visibilityIndex >= 0 && visibilityIndex < gitsignIndex, 'the visibility is read before gitsign is set up');
  assert.deepEqual({ uses: m?.uses, if: m?.if }, { uses: o.uses, if: "steps.visibility.outputs.public == 'true'" });
  assert.equal(manual.permissions?.['id-token'], 'write');

  const publishIndex = manual.steps.findIndex((step) => step.name === 'Tag and publish');
  const publish = manual.steps[publishIndex]!;
  assert.ok(publishIndex > gitsignIndex, 'the tag is made after gitsign is set up');
  const onMergePublish = onMerge.steps.find((step) => step.name === 'Tag and publish the newest release');
  assert.equal(onMergePublish?.env?.['SIGN'], '${{ needs.policy.outputs.public }}');
  assert.equal(publish.env?.['SIGN'], '${{ steps.visibility.outputs.public }}');
  const script = publish.run ?? '';
  assert.match(script, /flag=-s/);
  assert.match(script, /git tag "\$flag" "\$tag"/);
  assert.match(script, /gh auth setup-git/);
  assert.match(script, /git push origin "refs\/tags\/\$tag"/);
  assert.match(script, /gh release create "\$tag"[\s\S]*--verify-tag/);
  assert.doesNotMatch(script, /--target/);
});

test('release.yml runs npm only in a read-only job that the job that tags and signs waits for', () => {
  const jobs = readWorkflow('release.yml').jobs;
  const check = jobs['check'];
  assert.deepEqual(check?.permissions, { contents: 'read' }, 'the job that runs npm can neither write nor sign');
  assert.ok(check?.steps.some((step) => step.run === 'npm test') ?? false, 'the check job runs the tests');
  const release = jobs['release']!;
  assert.equal(release.needs, 'check');
  assert.ok(
    !release.steps.some((step) => /\bnpm\b/.test(step.run ?? '')),
    'the job that can write and sign runs no npm',
  );
});

test('release.yml writes its notes with Publish-Release.ps1 -Notes in both jobs, from a clone with every tag', () => {
  const jobs = readWorkflow('release.yml').jobs;
  for (const name of ['check', 'release']) {
    const steps = jobs[name]!.steps;
    const checkout = steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    assert.equal(checkout?.with?.['fetch-depth'], 0, `${name} checks out every tag`);
    const notes = steps.filter((step) => /Publish-Release\.ps1 -Notes|tools\/release-notes\.ts/.test(step.run ?? ''));
    assert.deepEqual(
      notes.map((step) => ({ shell: step.shell, run: step.run?.trim() })),
      [
        {
          shell: 'pwsh',
          run: './.template/Publish-Release.ps1 -Notes "v$env:VERSION" -OutFile "$env:RUNNER_TEMP/release-notes.md"',
        },
      ],
      name,
    );
  }
});

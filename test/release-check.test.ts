// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isEntryFile,
  newestRelease,
  releaseLine,
  releaseProblem,
  shippedChanges,
  workflowCommandText,
} from '../tools/release-check.ts';

const changelog = (...versions: string[]) =>
  [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    ...versions.flatMap((v) => [`## [${v}] - 2026-11-27`, '', '### Added', '', `- Something in ${v}.`, '']),
  ].join('\n');

test('shippedChanges keeps the files a consumer runs and leaves out tests, docs, CI and training', () => {
  assert.deepEqual(
    shippedChanges([
      'action.yml',
      'src/agent.ts',
      'prompts/synthesis.md',
      'reviewers/tests.md',
      'guidance/testing.md',
      'test/agent.test.ts',
      'docs/setup.md',
      '.github/workflows/ci.yml',
      'training/run.ts',
      'CHANGELOG.md',
      'srcs/x.ts',
      'docs/action.yml',
      'action.yml.bak',
    ]),
    ['action.yml', 'src/agent.ts', 'prompts/synthesis.md', 'reviewers/tests.md', 'guidance/testing.md'],
  );
});

test('shippedChanges counts package.json only when its runtime dependencies change', () => {
  const pkg = (dependencies: object, scripts: object = {}) => JSON.stringify({ dependencies, scripts });
  assert.deepEqual(shippedChanges(['package.json'], pkg({ a: '1' }), pkg({ a: '1' }, { test: 'x' })), []);
  assert.deepEqual(shippedChanges(['package.json'], pkg({ a: '1' }), pkg({ a: '2' })), ['package.json dependencies']);
  assert.deepEqual(shippedChanges(['package.json'], undefined, pkg({ a: '1' })), ['package.json dependencies']);
});

test('newestRelease reads the first release heading outside a code fence', () => {
  assert.equal(newestRelease(changelog('1.6.0', '1.5.1')), '1.6.0');
  assert.equal(
    newestRelease('## [Unreleased]\n\n```\n## [9.9.9] - 2026-01-01\n```\n\n## [1.0.0] - 2026-01-01\n'),
    '1.0.0',
  );
  assert.equal(newestRelease('## [Unreleased]\n'), undefined);
});

test('releaseProblem passes a change nobody runs, and one that adds a newer release section', () => {
  assert.equal(releaseProblem([], changelog('1.5.1'), changelog('1.5.1')), undefined);
  assert.equal(releaseProblem(['src/a.ts'], changelog('1.5.1'), changelog('1.6.0', '1.5.1')), undefined);
  assert.equal(releaseProblem(['src/a.ts'], changelog('1.5.1'), changelog('1.10.0', '1.5.1')), undefined);
  assert.equal(releaseProblem(['src/a.ts'], '', changelog('0.1.0')), undefined);
});

test('releaseProblem refuses a shipped change without a newer release section', () => {
  assert.match(
    releaseProblem(['src/a.ts', 'guidance/testing.md'], changelog('1.5.1'), changelog('1.5.1')) ?? '',
    /changes what the action's consumers run \(src\/a\.ts, guidance\/testing\.md\).*newer than 1\.5\.1/,
  );
  assert.match(releaseProblem(['src/a.ts'], changelog('1.5.1'), changelog('1.5.0')) ?? '', /newer than 1\.5\.1/);
  assert.match(releaseProblem(['src/a.ts'], '', '## [Unreleased]\n') ?? '', /newer than the last release/);
});

test('releaseProblem refuses a newer release section that is undated or lists nothing', () => {
  assert.match(
    releaseProblem(['src/a.ts'], changelog('1.5.1'), '## [1.6.0]\n\n- x\n\n## [1.5.1] - 2026-11-22\n\n- y\n') ?? '',
    /write it as '## \[1\.6\.0\] - YYYY-MM-DD'/,
  );
  assert.match(
    releaseProblem(['src/a.ts'], changelog('1.5.1'), '## [1.6.0] - 2026-11-27\n\n## [1.5.1] - 2026-11-22\n\n- y\n') ??
      '',
    /lists no changes/,
  );
});

test('releaseProblem names the first five shipped files and counts the rest', () => {
  const files = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts', 'src/g.ts'];
  assert.match(
    releaseProblem(files, changelog('1.5.1'), changelog('1.5.1')) ?? '',
    /\(src\/a\.ts, src\/b\.ts, src\/c\.ts, src\/d\.ts, src\/e\.ts and 2 more\)/,
  );
});

test('workflowCommandText escapes %, CR and LF so a message stays one annotation', () => {
  assert.equal(workflowCommandText('100% of a\r\nb\n::warning::x'), '100%25 of a%0D%0Ab%0A::warning::x');
});

test('releaseLine reads a Release: line alone on its line, as Publish-Release.ps1 does', () => {
  assert.equal(releaseLine('Adds a reviewer.\n\nRelease: v1.8.0\n\nCloses #1\n'), 'v1.8.0');
  assert.equal(releaseLine('Release: 1.8.0\r\nCloses #1'), '1.8.0');
  assert.equal(releaseLine('Release: v1.8.0-rc.1'), undefined);
  assert.equal(releaseLine('The Release: v1.8.0 line'), undefined);
  assert.equal(releaseLine(''), undefined);
});

test('isEntryFile takes a Markdown file directly in changelog.d/ other than its README', () => {
  assert.equal(isEntryFile('changelog.d/20261203-issue-42.md'), true);
  assert.equal(isEntryFile('changelog.d/README.md'), false);
  assert.equal(isEntryFile('changelog.d/old/20261203-issue-42.md'), false);
  assert.equal(isEntryFile('changelog.d/notes.txt'), false);
  assert.equal(isEntryFile('docs/changelog.d/x.md'), false);
});

const entry = (text = '### Added\n\n- A reviewer.\n') => [{ name: 'changelog.d/20261203-issue-42.md', text }];

test('releaseProblem passes a shipped change with an entry file and a Release: line', () => {
  assert.equal(
    releaseProblem(['src/a.ts'], changelog('1.7.0'), changelog('1.7.0'), {
      files: entry(),
      description: 'Release: v1.8.0\n',
    }),
    undefined,
  );
});

test('releaseProblem names what an entry-file release is missing', () => {
  const problem = (files: ReturnType<typeof entry>, description: string) =>
    releaseProblem(['src/a.ts'], changelog('1.7.0'), changelog('1.7.0'), { files, description }) ?? '';
  assert.match(problem(entry(), ''), /add a 'Release: v<x\.y\.z>' line in its description, and tag-release/);
  assert.match(problem([], 'Release: v1.8.0'), /add an entry file in changelog\.d\/ that lists its changes, as/);
  assert.match(problem([], ''), /lists its changes, as changelog\.d\/README\.md says, and a 'Release: v<x\.y\.z>'/);
  assert.match(problem(entry('### Added\n'), 'Release: v1.8.0'), /add an entry file in changelog\.d\//);
  assert.match(problem([], ''), /\(src\/a\.ts\).*ADR-1014/);
});

test('releaseProblem passes a newer release section where the repository has entry files', () => {
  assert.equal(
    releaseProblem(['src/a.ts'], changelog('1.7.0'), changelog('1.8.0', '1.7.0'), { files: [], description: '' }),
    undefined,
  );
});

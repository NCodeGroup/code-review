// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { approvalFor } from '../src/approval.ts';
import type { PullRequest } from '../src/gather.ts';
import { checkSummary, checkText, summaryComment, type Results } from '../src/results.ts';
import { buildResults } from '../src/review-results.ts';
import { outcomeNames, type Review, type ReviewedFinding } from '../src/review.ts';
import {
  checkRevert,
  diffSections,
  onResidue,
  onRestored,
  revertCandidates,
  revertNote,
  rollbackCharter,
  rollbackName,
  settleRestored,
  sideLines,
  type RevertCheck,
} from '../src/revert.ts';
import { gatherChecked } from '../src/template-check.ts';

const made: string[] = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

// Real git repositories, because what matters is what git's revert and diff give. They are local folders: nothing
// reaches the network.
const home = temp('revert-home-');
function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-C',
      cwd,
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.autocrlf=false',
      ...args,
    ],
    {
      encoding: 'utf8',
      env: {
        PATH: process.env['PATH'] ?? '',
        ...(process.env['SystemRoot'] ? { SystemRoot: process.env['SystemRoot'] } : {}),
        HOME: home,
        USERPROFILE: home,
        XDG_CONFIG_HOME: home,
        GIT_CONFIG_NOSYSTEM: '1',
      },
    },
  ).trim();
}

const lines = (count: number, label: string) => Array.from({ length: count }, (_, i) => `${label} ${i + 1}`);

function commit(repo: string, files: Record<string, string[]>, message: string): string {
  for (const [file, text] of Object.entries(files)) writeFileSync(path.join(repo, file), `${text.join('\n')}\n`);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

// main has a.ts and b.ts, then a commit that changes line 5 of a.ts and adds a line after its line 30, which the topic
// branch reverts with git revert. Returns the repository on the topic branch, the reverted commit and the merge base.
function revertRepo(): { repo: string; reverted: string; mergeBase: string } {
  const repo = temp('revert-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, { 'a.ts': lines(40, 'a'), 'b.ts': lines(20, 'b') }, 'main');
  const changed = lines(40, 'a');
  changed[4] = 'changed 5';
  changed.splice(30, 0, 'added after 30');
  const reverted = commit(repo, { 'a.ts': changed }, 'the change');
  git(repo, 'checkout', '-q', '-b', 'topic');
  git(repo, 'revert', '--no-edit', 'HEAD');
  return { repo, reverted, mergeBase: reverted };
}

test('revertCandidates reads each full SHA a "This reverts commit" line names, once, and nothing else', () => {
  const a = 'a'.repeat(40);
  const b = 'b'.repeat(40);
  const messages = [
    'Revert "x"',
    '',
    `This reverts commit ${a}.`,
    `This reverts commit ${b}, reversing`,
    `changes made to ${'c'.repeat(40)}.`,
    `This reverts commit ${a}.`,
    `  This reverts commit ${'d'.repeat(40)}.`,
    'This reverts commit abc1234.',
    `this reverts commit ${'e'.repeat(40)}.`,
  ].join('\n');
  assert.deepEqual(revertCandidates(messages), [a, b]);
  assert.deepEqual(revertCandidates('Revert "x"'), []);
});

test('diffSections reads each side of a diff with no context, and sideLines keys each side by its own path', () => {
  const diff = [
    'diff --git a/x.ts b/x.ts',
    '--- a/x.ts',
    '+++ b/x.ts',
    '@@ -3 +3,2 @@',
    '-old',
    '+new',
    '+new',
    '@@ -9,2 +10,0 @@',
    '-gone',
    '-gone',
    'diff --git a/gone.ts b/gone.ts',
    'deleted file mode 100644',
    '--- a/gone.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-x',
    'diff --git a/old.ts b/new.ts',
    'similarity index 100%',
    'rename from old.ts',
    'rename to new.ts',
    'diff --git a/img.png b/img.png',
    'Binary files a/img.png and b/img.png differ',
    '',
  ].join('\n');
  const sections = diffSections(diff)!;
  assert.deepEqual(
    [...sideLines(sections, 'new')],
    [
      ['x.ts', [3, 4, 10, 11]],
      ['gone.ts', []],
      ['new.ts', []],
      ['img.png', []],
    ],
  );
  assert.deepEqual(
    [...sideLines(sections, 'old')],
    [
      ['x.ts', [3, 9, 10]],
      ['gone.ts', [1]],
      ['old.ts', []],
      ['img.png', []],
    ],
  );
  assert.equal(diffSections('diff --git "a/q\\tz" "b/q\\tz"\nBinary files differ\n'), undefined);
  assert.deepEqual(diffSections(''), []);
});

test('diffSections reads the path of a file with a space as it is, without the tab git ends it with', () => {
  const diff = ['diff --git a/a b.ts b/a b.ts', '--- a/a b.ts\t', '+++ b/a b.ts\t', '@@ -3,0 +4 @@', '+four', ''].join(
    '\n',
  );
  assert.deepEqual(diffSections(diff), [{ oldPath: 'a b.ts', newPath: 'a b.ts', hunks: true, old: [3, 4], new: [4] }]);
});

test('checkRevert names a residue file with a space in its path as it is, without the tab git ends it with', () => {
  const { repo, reverted, mergeBase } = revertRepo();
  commit(repo, { 'my file.ts': lines(3, 'm') }, 'extra');
  const check = checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD'));
  assert.deepEqual(check, {
    verified: true,
    commit: reverted,
    residue: new Map([['my file.ts', [1, 2, 3]]]),
    restores: new Map([['a.ts', [5, 30, 31]]]),
  });
});

test('checkRevert leaves a file the residue changes as a whole out of the lines the revert restores', () => {
  // A binary file the head adds has no hunks, so it is changed as a whole both in the residue and in the head's changes
  // from the merge base, and no line of it is one the revert restores.
  const { repo, reverted, mergeBase } = revertRepo();
  writeFileSync(path.join(repo, 'img.bin'), Buffer.from([0, 1, 2, 3]));
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'add a binary file');
  assert.deepEqual(checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD')), {
    verified: true,
    commit: reverted,
    residue: new Map([['img.bin', []]]),
    restores: new Map([['a.ts', [5, 30, 31]]]),
  });
});

test('checkRevert verifies a pure revert: the head is the base with the named commit reverted, and has no residue', () => {
  const { repo, reverted, mergeBase } = revertRepo();
  const check = checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD'));
  assert.deepEqual(check, {
    verified: true,
    commit: reverted,
    residue: new Map(),
    restores: new Map([['a.ts', [5, 30, 31]]]),
  });
});

test('checkRevert verifies a revert with an extra commit and a merge of the base, and keeps only the extra lines as residue', () => {
  const { repo, reverted } = revertRepo();
  const head = lines(20, 'b');
  head[14] = 'extra 15';
  commit(repo, { 'b.ts': head }, 'extra');
  git(repo, 'checkout', '-q', 'main');
  commit(repo, { 'c.ts': lines(3, 'c') }, 'main moves');
  git(repo, 'checkout', '-q', 'topic');
  git(repo, 'merge', '-q', '--no-edit', 'main');
  const mergeBase = git(repo, 'merge-base', 'main', 'HEAD');
  const check = checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD'));
  assert.deepEqual(check, {
    verified: true,
    commit: reverted,
    residue: new Map([['b.ts', [15]]]),
    restores: new Map([['a.ts', [5, 30, 31]]]),
  });
});

// main has a.ts and b.ts; a feature branch changes line 5 of a.ts, main changes line 15 of b.ts, and main merges the
// feature branch with a merge commit. The topic branch reverts that merge with git revert -m against the parent given.
// Returns the repository on the topic branch and the merge commit, which is also the merge base.
function mergeRevertRepo(parent: 1 | 2): { repo: string; merge: string } {
  const repo = temp('revert-merge-');
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, { 'a.ts': lines(40, 'a'), 'b.ts': lines(20, 'b') }, 'main');
  git(repo, 'checkout', '-q', '-b', 'feature');
  const feature = lines(40, 'a');
  feature[4] = 'feature 5';
  commit(repo, { 'a.ts': feature }, 'the feature');
  git(repo, 'checkout', '-q', 'main');
  const moved = lines(20, 'b');
  moved[14] = 'main 15';
  commit(repo, { 'b.ts': moved }, 'main moves');
  git(repo, 'merge', '-q', '--no-ff', '--no-edit', 'feature');
  const merge = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'topic');
  git(repo, 'revert', '--no-edit', '-m', String(parent), merge);
  return { repo, merge };
}

test('checkRevert verifies the revert of a merge commit against its first parent, as git revert -m 1 makes it', () => {
  const { repo, merge } = mergeRevertRepo(1);
  const check = checkRevert(repo, merge, git(repo, 'rev-parse', 'HEAD'));
  assert.deepEqual(check, { verified: true, commit: merge, residue: new Map(), restores: new Map([['a.ts', [5]]]) });
});

test('checkRevert leaves the revert of a merge commit against its second parent unverified, as a partial revert', () => {
  const { repo, merge } = mergeRevertRepo(2);
  assert.deepEqual(checkRevert(repo, merge, git(repo, 'rev-parse', 'HEAD')), {
    verified: false,
    commit: merge,
    reason: `the head changes lines that reverting ${merge.slice(0, 7)} restores, as a partial revert does`,
  });
});

test('checkRevert is undefined when no commit message names a reverted commit, whatever the title says', () => {
  const { repo, mergeBase } = revertRepo();
  git(repo, 'commit', '-q', '--amend', '-m', 'Revert "the change"');
  assert.equal(checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD')), undefined);
});

test('checkRevert leaves a partial revert unverified: the head keeps or changes lines the revert restores', () => {
  const { repo, reverted, mergeBase } = revertRepo();
  const kept = lines(40, 'a');
  kept.splice(30, 0, 'added after 30');
  commit(repo, { 'a.ts': kept }, 'keep the added line');
  const check = checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD'));
  assert.deepEqual(check, {
    verified: false,
    commit: reverted,
    reason: `the head changes lines that reverting ${reverted.slice(0, 7)} restores, as a partial revert does`,
  });
});

test('checkRevert leaves a partial revert unverified when the head renames a file the revert adds back', () => {
  // Reverting the commit that deletes c.ts adds it back, each of its lines restored, and the head's pure rename of it
  // changes it as a whole, with no line listed, which overlaps them.
  const repo = temp('revert-whole-');
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, { 'a.ts': lines(3, 'a'), 'c.ts': lines(3, 'c') }, 'main');
  git(repo, 'rm', '-q', 'c.ts');
  git(repo, 'commit', '-q', '-m', 'drop c.ts');
  const reverted = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'topic');
  git(repo, 'revert', '--no-edit', 'HEAD');
  git(repo, 'mv', 'c.ts', 'd.ts');
  git(repo, 'commit', '-q', '-m', 'rename c.ts');
  assert.deepEqual(checkRevert(repo, reverted, git(repo, 'rev-parse', 'HEAD')), {
    verified: false,
    commit: reverted,
    reason: `the head changes lines that reverting ${reverted.slice(0, 7)} restores, as a partial revert does`,
  });
});

test('checkRevert leaves a partial revert unverified when the head edits a file the revert renames back', () => {
  // Reverting the commit that renames c.ts to d.ts renames it back, which changes c.ts as a whole, with no line listed,
  // so the head's edit of a line of it overlaps what the revert restores.
  const repo = temp('revert-whole-');
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, { 'a.ts': lines(3, 'a'), 'c.ts': lines(3, 'c') }, 'main');
  git(repo, 'mv', 'c.ts', 'd.ts');
  git(repo, 'commit', '-q', '-m', 'rename c.ts');
  const reverted = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'topic');
  git(repo, 'revert', '--no-edit', 'HEAD');
  const edited = lines(3, 'c');
  edited[1] = 'edited 2';
  commit(repo, { 'c.ts': edited }, 'edit c.ts');
  assert.deepEqual(checkRevert(repo, reverted, git(repo, 'rev-parse', 'HEAD')), {
    verified: false,
    commit: reverted,
    reason: `the head changes lines that reverting ${reverted.slice(0, 7)} restores, as a partial revert does`,
  });
});

test("checkRevert leaves a revert unverified when the named commit isn't on the base, can't be read, or there are two", () => {
  const { repo, mergeBase } = revertRepo();
  git(repo, 'checkout', '-q', '-b', 'side', 'main~1');
  const side = commit(repo, { 'b.ts': lines(21, 'b') }, 'side');
  git(repo, 'checkout', '-q', 'topic');
  git(repo, 'commit', '-q', '--allow-empty', '-m', `Revert "side"\n\nThis reverts commit ${side}.`);
  assert.deepEqual(checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD')), {
    verified: false,
    reason: 'its commits name 2 reverted commits, and only the revert of one commit is verified',
  });
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
  git(repo, 'commit', '-q', '--amend', '-m', `Revert "side"\n\nThis reverts commit ${side}.`);
  assert.deepEqual(checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD')), {
    verified: false,
    commit: side,
    reason: `${side.slice(0, 7)} isn't on the base branch at the merge base`,
  });
  const unknown = 'f'.repeat(40);
  git(repo, 'commit', '-q', '--amend', '-m', `Revert "gone"\n\nThis reverts commit ${unknown}.`);
  assert.deepEqual(checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD')), {
    verified: false,
    commit: unknown,
    reason: "fffffff can't be read in the checkout",
  });
});

test('checkRevert leaves a revert that conflicts at the merge base unverified', () => {
  const { repo, reverted } = revertRepo();
  git(repo, 'checkout', '-q', 'main');
  const again = lines(40, 'a');
  again[4] = 'changed 5 again';
  again.splice(30, 0, 'added after 30');
  commit(repo, { 'a.ts': again }, 'main changes line 5 again');
  git(repo, 'checkout', '-q', '-B', 'topic', 'main');
  commit(repo, { 'a.ts': lines(40, 'a') }, `Revert "the change"\n\nThis reverts commit ${reverted}.`);
  const mergeBase = git(repo, 'merge-base', 'main', 'HEAD');
  assert.deepEqual(checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD')), {
    verified: false,
    commit: reverted,
    reason: `reverting ${reverted.slice(0, 7)} at the merge base conflicts`,
  });
});

test('checkRevert leaves a revert of the first commit, or one that changes nothing, unverified', () => {
  const { repo, mergeBase } = revertRepo();
  const root = git(repo, 'rev-list', '--max-parents=0', 'HEAD');
  git(repo, 'commit', '-q', '--amend', '-m', `Revert "main"\n\nThis reverts commit ${root}.`);
  assert.match(
    (checkRevert(repo, mergeBase, git(repo, 'rev-parse', 'HEAD')) as { reason: string }).reason,
    /has no parent to revert to$/,
  );
  const empty = git(repo, 'commit-tree', '-p', mergeBase, '-m', 'empty', `${mergeBase}^{tree}`);
  git(repo, 'update-ref', 'refs/heads/main', empty);
  git(repo, 'reset', '-q', '--hard', empty);
  git(repo, 'commit', '-q', '--allow-empty', '-m', `Revert "empty"\n\nThis reverts commit ${empty}.`);
  assert.match(
    (checkRevert(repo, empty, git(repo, 'rev-parse', 'HEAD')) as { reason: string }).reason,
    /changes nothing$/,
  );
});

test("checkRevert leaves a revert unverified when the pull request's commit messages can't be read", () => {
  const { repo } = revertRepo();
  // A merge base no repository has makes git log fail.
  assert.deepEqual(checkRevert(repo, 'f'.repeat(40), git(repo, 'rev-parse', 'HEAD')), {
    verified: false,
    reason: "the pull request's commit messages can't be read",
  });
});

test("checkRevert leaves a revert unverified when a path it changes can't be read, such as one git quotes", () => {
  const repo = temp('revert-quoted-');
  git(repo, 'init', '-q', '-b', 'main');
  const base = commit(repo, { 'a.ts': lines(3, 'a') }, 'main');
  // Git quotes a path with a double quote even with core.quotePath off, as the engine runs git. Windows can't hold such
  // a file, so the commit that adds it is built from git's objects, with core.protectNTFS off so the index takes it.
  const blob = git(repo, 'rev-parse', 'HEAD:a.ts');
  git(repo, '-c', 'core.protectNTFS=false', 'update-index', '--add', '--cacheinfo', `100644,${blob},q"z.ts`);
  const quoted = git(repo, 'commit-tree', '-p', base, '-m', 'quoted', git(repo, 'write-tree'));
  const message = `Revert "quoted"\n\nThis reverts commit ${quoted}.`;
  const head = git(repo, 'commit-tree', '-p', quoted, '-m', message, `${base}^{tree}`);
  assert.deepEqual(checkRevert(repo, quoted, head), {
    verified: false,
    commit: quoted,
    reason: `a path that reverting ${quoted.slice(0, 7)} changes can't be read`,
  });
});

const finding = (
  file: string,
  line: number,
  reviewers = ['correctness'],
  severity: ReviewedFinding['severity'] = 'should-fix',
): ReviewedFinding => ({
  id: 'F0',
  severity,
  file,
  line,
  title: `${file}:${line}`,
  problem: 'p',
  consequence: 'c',
  fix: 'f',
  evidence: 'e',
  confidence: 0.9,
  reviewers,
});

const verified: RevertCheck = {
  verified: true,
  commit: 'a'.repeat(40),
  residue: new Map([
    ['b.ts', [15]],
    ['bin.png', []],
  ]),
  restores: new Map([
    ['a.ts', [5, 30, 31]],
    ['img.png', []],
  ]),
};

test('onResidue counts a place within snapDistance of a residue line, in a whole residue file, or an "also at" place', () => {
  const residue = (verified as { residue: Map<string, number[]> }).residue;
  assert.equal(onResidue(finding('b.ts', 18), residue), true);
  assert.equal(onResidue(finding('b.ts', 19), residue), false);
  assert.equal(onResidue(finding('bin.png', 1), residue), true);
  assert.equal(onResidue(finding('a.ts', 5), residue), false);
  assert.equal(onResidue({ ...finding('a.ts', 5), places: [{ file: 'b.ts', line: 14 }] }, residue), true);
});

test('onRestored needs every place within snapDistance of a restored line or in a file restored as a whole', () => {
  const restores = (verified as { restores: Map<string, number[]> }).restores;
  assert.equal(onRestored(finding('a.ts', 8), restores), true);
  assert.equal(onRestored(finding('a.ts', 9), restores), false);
  assert.equal(onRestored(finding('img.png', 1), restores), true);
  assert.equal(onRestored(finding('b.ts', 5), restores), false);
  assert.equal(onRestored({ ...finding('a.ts', 5), places: [{ file: 'img.png', line: 3 }] }, restores), true);
  assert.equal(onRestored({ ...finding('a.ts', 5), places: [{ file: 'b.ts', line: 5 }] }, restores), false);
});

test('settleRestored makes findings on restored code notes, keeps the residue, the rollback check and findings off restored lines, and eases the verdict', () => {
  const out = settleRestored(
    [
      finding('a.ts', 5),
      finding('b.ts', 15),
      finding('a.ts', 31, [rollbackName], 'blocker'),
      finding('a.ts', 8, ['tests'], 'blocker'),
      finding('a.ts', 20),
    ],
    'request-changes',
    'S.',
    verified,
  );
  assert.deepEqual(
    out.findings.map((f) => [f.id, f.title]),
    [
      ['F1', 'b.ts:15'],
      ['F2', 'a.ts:31'],
      ['F3', 'a.ts:20'],
    ],
  );
  assert.deepEqual(
    out.restored.map((f) => [f.id, f.title]),
    [
      ['B1', 'a.ts:5'],
      ['B2', 'a.ts:8'],
    ],
  );
  assert.equal(out.verdict, 'request-changes');
  assert.equal(out.summary, 'S.');
});

test('settleRestored approves a pure revert whose findings are all on restored code, and says so in the summary', () => {
  const pure: RevertCheck = {
    verified: true,
    commit: 'a'.repeat(40),
    residue: new Map(),
    restores: new Map([['a.ts', [5]]]),
  };
  const out = settleRestored([finding('a.ts', 5)], 'comment', 'S.', pure);
  assert.deepEqual(out.findings, []);
  assert.deepEqual(
    out.restored.map((f) => f.id),
    ['B1'],
  );
  assert.equal(out.verdict, 'approve');
  assert.equal(
    out.summary,
    'No finding blocks this revert of aaaaaaa; 1 finding on the code it brings back is listed as notes.',
  );
});

test('settleRestored changes nothing without a verified revert', () => {
  const findings = [finding('a.ts', 5)];
  for (const revert of [undefined, { verified: false, reason: 'r' } as const]) {
    const out = settleRestored(findings, 'comment', 'S.', revert);
    assert.equal(out.findings, findings);
    assert.deepEqual(out.restored, []);
    assert.equal(out.verdict, 'comment');
  }
});

test('outcomeNames gives the rollback check an outcome only when a rollback job is planned', () => {
  const planned = [{ name: 'conventions' }, { name: rollbackName }];
  assert.deepEqual(outcomeNames(['conventions'], planned), ['conventions', rollbackName]);
  assert.deepEqual(outcomeNames(['conventions'], [{ name: 'conventions' }]), ['conventions']);
});

test('revertNote keeps the residue files, and rollbackCharter names the commit and quotes the residue files', () => {
  assert.deepEqual(revertNote(verified), { verified: true, commit: 'a'.repeat(40), residueFiles: ['b.ts', 'bin.png'] });
  assert.deepEqual(revertNote({ verified: false, reason: 'r' }), { verified: false, reason: 'r' });
  const charter = rollbackCharter('# rollback\n', verified as Extract<RevertCheck, { verified: true }>);
  assert.equal(
    charter,
    `# rollback\n\nThis pull request reverts commit ${'a'.repeat(40)}, verified from git: its head is the base at the merge base with that commit reverted, apart from changes beyond the revert in 2 file(s): "b.ts", "bin.png".`,
  );
  assert.match(
    rollbackCharter('p', { verified: true, commit: 'a'.repeat(40), residue: new Map(), restores: new Map() }),
    /reverted, and nothing more\.$/,
  );
});

test('rollbackCharter names the first 20 residue files and counts the rest', () => {
  const charter = (count: number) =>
    rollbackCharter('p', {
      verified: true,
      commit: 'a'.repeat(40),
      residue: new Map(Array.from({ length: count }, (_, i) => [`f${i}.ts`, [1]] as [string, number[]])),
      restores: new Map(),
    });
  // Exactly 20 files are all named, with none counted; from 21 on, f19.ts, the 20th, is the last one named.
  assert.match(charter(20), /in 20 file\(s\): "f0\.ts", .*, "f19\.ts"\.$/);
  assert.match(charter(21), /in 21 file\(s\): "f0\.ts", .*, "f19\.ts" and 1 more\.$/);
  assert.match(charter(22), /in 22 file\(s\): "f0\.ts", .*, "f19\.ts" and 2 more\.$/);
});

const noReads = async (): Promise<unknown> => {
  throw new Error('No API read expected.');
};

test('gatherChecked records what git says of a revert its commit messages name, and logs it', async () => {
  const { repo, reverted } = revertRepo();
  const pullRequest = (): PullRequest => ({
    repository: 'o/r',
    number: 7,
    title: 'Revert',
    author: 'a',
    authorAssociation: 'MEMBER',
    authorCanWrite: true,
    draft: false,
    baseRef: 'main',
    baseSha: git(repo, 'rev-parse', 'main'),
    headSha: git(repo, 'rev-parse', 'HEAD'),
  });
  const logs: string[] = [];
  const gathered = await gatherChecked(pullRequest(), repo, repo, undefined, noReads, (line) => logs.push(line));
  assert.deepEqual(gathered.revert, {
    verified: true,
    commit: reverted,
    residue: new Map(),
    restores: new Map([['a.ts', [5, 30, 31]]]),
  });
  git(repo, 'commit', '-q', '--amend', '-m', `Revert "gone"\n\nThis reverts commit ${'f'.repeat(40)}.`);
  const unread = await gatherChecked(pullRequest(), repo, repo, undefined, noReads, (line) => logs.push(line));
  assert.equal(unread.revert?.verified, false);
  git(repo, 'commit', '-q', '--amend', '-m', 'Revert "the change"');
  const plain = await gatherChecked(pullRequest(), repo, repo, undefined, noReads, (line) => logs.push(line));
  assert.equal(plain.revert, undefined);
  assert.deepEqual(logs, [
    `Revert of ${reverted.slice(0, 7)}, verified from git, with 0 file(s) beyond the revert`,
    "Not reviewed as a revert: fffffff can't be read in the checkout",
  ]);
});

const resultsWith = (extra: Partial<Results>): Results =>
  ({
    findings: [finding('b.ts', 15)],
    reviewers: [],
    skipped: [],
    synthesisModel: 'opus',
    provider: 'bedrock',
    costUsd: 0,
    durationMs: 0,
    headSha: 'h'.repeat(40),
    summary: 'S.',
    verdict: 'comment',
    calls: [],
    dropped: [],
    notShown: [],
    ...extra,
  }) as unknown as Results;

test('the summary comment and the check run say what git said of a revert, and list its notes apart', () => {
  const commit = 'a'.repeat(40);
  const withResidue = resultsWith({
    restored: [{ ...finding('a.ts', 5), id: 'B1' }],
    revert: { verified: true, commit, residueFiles: ['b.ts'] },
  });
  const summary = summaryComment(withResidue, 'https://check', 'https://help');
  assert.match(
    summary,
    /\*\*Revert of aaaaaaa, verified from git\*\* — 1 file differs from the base with aaaaaaa reverted, and those changes are reviewed as usual\. A finding on the code the revert brings back is a note, not a thread; a rollback hazard or a finding elsewhere, such as on those changes, can block it\./,
  );
  assert.match(summary, /<details open><summary>This revert brings back \(1\)<\/summary>/);
  assert.match(summary, /- 🟠 \*\*B1\*\* `a\.ts:5`: a\.ts:5/);
  assert.match(checkSummary(withResidue), /1 finding sits on code this revert brings back: it's listed as a note/);
  assert.match(
    checkText(withResidue),
    /### This revert brings back\n\n- \*\*B1 Should fix\*\* `a\.ts:5`: \*\*a\.ts:5\*\* p \*Fix:\* f/,
  );
  const pure = resultsWith({
    findings: [],
    restored: [
      { ...finding('a.ts', 5), id: 'B1' },
      { ...finding('a.ts', 9), id: 'B2' },
    ],
    revert: { verified: true, commit, residueFiles: [] },
  });
  assert.match(
    summaryComment(pure, 'https://check', 'https://help'),
    /the head is the base with aaaaaaa reverted\. A finding on the code it brings back is a note, not a thread; a rollback hazard or a finding elsewhere can block it\./,
  );
  assert.match(checkSummary(pure), /2 findings sit on code this revert brings back: they're listed as notes/);
  const unverified = resultsWith({ revert: { verified: false, commit, reason: 'r <x>' } });
  const fallback = summaryComment(unverified, 'https://check', 'https://help');
  assert.match(fallback, /\*\*Not reviewed as a revert\*\* — r &lt;x>, so this is a normal review\./);
  assert.doesNotMatch(fallback, /This revert brings back/);
  assert.match(checkSummary(unverified), /\*\*Not reviewed as a revert\*\*/);
  assert.doesNotMatch(summaryComment(resultsWith({}), 'https://check', 'https://help'), /Revert of|as a revert/);
});

test('buildResults keeps the revert check and the notes, and a revert whose only findings are notes is approved', () => {
  const outcome = {
    reviewers: [],
    shadow: [],
    shadowSkipped: [],
    shadowPrompts: [],
    summary: 'S.',
    verdict: 'approve',
    findings: [],
    upstream: [],
    upstreamOmitted: 0,
    dropped: [],
    refuted: [],
    verification: [],
    calls: [],
    skipped: [],
    warnings: [],
    depth: 'standard',
    sensitiveFiles: [],
    restored: [{ ...finding('a.ts', 5), id: 'B1' }],
  } as Review;
  const context = {
    repository: 'o/r',
    pullRequest: 7,
    headSha: 'h'.repeat(40),
    provider: 'bedrock' as const,
    providerReason: 'r',
    durationMs: 1,
    notShown: [],
    diff: '',
  };
  const revert = { verified: true as const, commit: 'a'.repeat(40), residueFiles: [] };
  const results = buildResults(outcome, { ...context, revert });
  assert.deepEqual(
    results.restored?.map((f) => f.id),
    ['B1'],
  );
  assert.deepEqual(results.revert, revert);
  assert.equal(approvalFor(results, { threads: [], dismissed: new Set() }).approve, true);
  const plain = buildResults({ ...outcome, restored: [] }, context);
  assert.equal(plain.restored, undefined);
  assert.equal(plain.revert, undefined);
});

// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// A revert, end to end: a real git repository, the gather the review step makes, a review whose model calls a stub
// answers, the results it builds and the approval the publish step would submit (ADR-1016).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { AgentRequest, AgentResult, AgentRun } from '../src/agent.ts';
import { approvalFor } from '../src/approval.ts';
import type { Gathered, PullRequest } from '../src/gather.ts';
import { reReview } from '../src/rereview.ts';
import { checkSummary, checkText, summaryComment } from '../src/results.ts';
import { loadCharters, review, type Finding } from '../src/review.ts';
import { buildResults } from '../src/review-results.ts';
import { revertNote, rollbackName } from '../src/revert.ts';
import { gatherChecked } from '../src/template-check.ts';

process.env['CODE_REVIEW_VERIFICATION'] = 'off';

const made: string[] = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function temp(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

const home = temp('revert-review-home-');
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
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), `${text.join('\n')}\n`);
  }
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

// main has src/a.ts and src/b.ts, then a commit that changes line 5 of src/a.ts and adds a migration, which the topic
// branch reverts with git revert, so the revert restores line 5 and removes the migration.
function revertRepo(): { repo: string; reverted: string } {
  const repo = temp('revert-review-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  commit(repo, { 'src/a.ts': lines(40, 'a'), 'src/b.ts': lines(20, 'b') }, 'main');
  const changed = lines(40, 'a');
  changed[4] = 'changed 5';
  const reverted = commit(
    repo,
    { 'src/a.ts': changed, 'db/0002_add_column.sql': ['alter table t add c int;'] },
    'the change',
  );
  git(repo, 'checkout', '-q', '-b', 'topic');
  git(repo, 'revert', '--no-edit', 'HEAD');
  return { repo, reverted };
}

function pullRequest(repo: string, title: string): PullRequest {
  return {
    repository: 'o/r',
    number: 7,
    title,
    author: 'a',
    authorAssociation: 'MEMBER',
    authorCanWrite: true,
    draft: false,
    baseRef: 'main',
    baseSha: git(repo, 'rev-parse', 'main'),
    headSha: git(repo, 'rev-parse', 'HEAD'),
  };
}

const finding = (file: string, line: number, title: string, severity: Finding['severity'] = 'should-fix'): Finding => ({
  severity,
  file,
  line,
  title,
  problem: 'p',
  consequence: 'c',
  fix: 'f',
  evidence: 'e',
  confidence: 0.9,
});

// Answers each model call: the reviewers named in `found` report those findings, synthesis keeps every finding as it
// came, and every other call finds nothing. The call whose role is `failing` fails.
function stub(found: Record<string, Finding[]>, roles: string[], failing = '') {
  return async <T>(run: AgentRun, request: AgentRequest): Promise<AgentResult<T>> => {
    roles.push(request.role);
    if (request.role === failing) return { output: undefined, records: [], error: 'The call failed.' };
    const prompt = Array.isArray(request.prompt) ? request.prompt.join('\n') : request.prompt;
    const raw = /<findings>\n([\s\S]*)\n<\/findings>/.exec(prompt)?.[1];
    const output =
      request.role === 'selection'
        ? { add: [] }
        : request.role === 'synthesis'
          ? {
              summary: 'S.',
              verdict: 'request-changes',
              findings: (JSON.parse(raw ?? '[]') as (Finding & { id: string })[]).map(({ id, ...f }) => ({
                ...f,
                sources: [id],
              })),
            }
          : { findings: found[request.role.replace(/^reviewer:/, '')] ?? [] };
    const record = {
      role: request.role,
      provider: run.provider,
      model: request.tier,
      costUsd: 0.01,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      turns: 1,
      durationMs: 0,
      outcome: 'success',
    };
    return { output: output as T, records: [record] };
  };
}

const root = path.resolve(import.meta.dirname, '..');
const noReads = async (): Promise<unknown> => {
  throw new Error('No API read expected.');
};

async function reviewed(repo: string, title: string, found: Record<string, Finding[]>, failing = '') {
  const gathered: Gathered = await gatherChecked(pullRequest(repo, title), repo, repo, undefined, noReads);
  const roles: string[] = [];
  const outcome = await review({
    run: { provider: 'bedrock', proxyUrl: 'http://127.0.0.1:1', checkout: repo },
    gathered,
    charters: loadCharters(root),
    log: () => {},
    agent: stub(found, roles, failing),
  });
  const results = buildResults(outcome, {
    repository: 'o/r',
    pullRequest: 7,
    headSha: gathered.pullRequest.headSha,
    authorCanWrite: true,
    provider: 'bedrock',
    providerReason: 'r',
    durationMs: 1,
    notShown: [],
    diff: gathered.diff,
    ...(gathered.revert ? { revert: revertNote(gathered.revert) } : {}),
  });
  const approval = approvalFor(results, { threads: [], dismissed: new Set() });
  return { gathered, roles, results, approval };
}

test('a pure revert is approved with its finding on restored code as a note, after the rollback check ran', async () => {
  const { repo, reverted } = revertRepo();
  const { roles, results, approval } = await reviewed(repo, `Revert "the change"`, {
    correctness: [finding('src/a.ts', 5, 'Swapped arguments')],
  });
  assert.ok(roles.includes(`reviewer:${rollbackName}`));
  assert.deepEqual(results.findings, []);
  assert.deepEqual(
    results.restored?.map((f) => [f.id, f.title]),
    [['B1', 'Swapped arguments']],
  );
  assert.equal(results.verdict, 'approve');
  assert.equal(approval.approve, true);
  assert.deepEqual(results.revert, { verified: true, commit: reverted, residueFiles: [] });
  const summary = summaryComment(results, 'https://check', 'https://help');
  assert.match(summary, new RegExp(`\\*\\*Revert of ${reverted.slice(0, 7)}, verified from git\\*\\*`));
  assert.match(summary, /<details open><summary>This revert brings back \(1\)<\/summary>/);
  assert.match(summary, /\*\*B1\*\* `src\/a\.ts:5`: Swapped arguments/);
  assert.match(checkSummary(results), /1 finding sits on code this revert brings back/);
  assert.match(checkText(results), /### This revert brings back\n\n- \*\*B1 Should fix\*\* `src\/a\.ts:5`/);
});

test('a verified revert whose rollback call fails is not approved, and its reviewer row says why', async () => {
  const { repo } = revertRepo();
  const { results, approval } = await reviewed(repo, `Revert "the change"`, {}, `reviewer:${rollbackName}`);
  assert.equal(results.revert?.verified, true);
  assert.equal(results.reviewers.find((r) => r.name === rollbackName)?.error, 'The call failed.');
  assert.equal(approval.approve, false);
});

test('a revert with an extra commit gets blocking findings on that commit lines only', async () => {
  const { repo } = revertRepo();
  const b = lines(20, 'b');
  b[14] = 'extra 15';
  commit(repo, { 'src/b.ts': b }, 'extra');
  const { results, approval } = await reviewed(repo, `Revert "the change"`, {
    correctness: [finding('src/a.ts', 5, 'Restored'), finding('src/b.ts', 15, 'Extra')],
  });
  assert.deepEqual(
    results.findings.map((f) => [f.id, f.title]),
    [['F1', 'Extra']],
  );
  assert.deepEqual(
    results.restored?.map((f) => [f.id, f.title]),
    [['B1', 'Restored']],
  );
  assert.equal(approval.approve, false);
  assert.deepEqual(results.revert && 'residueFiles' in results.revert ? results.revert.residueFiles : [], ['src/b.ts']);
  assert.match(summaryComment(results, 'https://check', 'https://help'), /1 file differs from the base with/);
});

test('a verified revert with residue keeps a finding on a line neither the revert nor the residue changes', async () => {
  const { repo } = revertRepo();
  const b = lines(20, 'b');
  b[14] = 'extra 15';
  commit(repo, { 'src/b.ts': b }, 'extra');
  const { results, approval } = await reviewed(repo, `Revert "the change"`, {
    correctness: [finding('src/a.ts', 5, 'Restored'), finding('src/a.ts', 20, 'Unchanged')],
  });
  assert.equal(results.revert?.verified, true);
  assert.deepEqual(
    results.findings.map((f) => [f.id, f.title]),
    [['F1', 'Unchanged']],
  );
  assert.deepEqual(
    results.restored?.map((f) => [f.id, f.title]),
    [['B1', 'Restored']],
  );
  assert.equal(approval.approve, false);
});

test('a pull request titled as a revert whose diff is no revert of a commit on the base gets a normal review', async () => {
  const { repo, reverted } = revertRepo();
  git(repo, 'commit', '-q', '--amend', '-m', 'Revert "the change"');
  const titled = await reviewed(repo, `Revert "the change"`, { correctness: [finding('src/a.ts', 5, 'Restored')] });
  assert.equal(titled.results.revert, undefined);
  assert.equal(titled.results.restored, undefined);
  assert.equal(titled.approval.approve, false);
  assert.ok(!titled.roles.includes(`reviewer:${rollbackName}`));
  const kept = lines(40, 'a');
  kept[4] = 'changed 5';
  kept[9] = 'something else 10';
  commit(repo, { 'src/a.ts': kept }, `Revert "the change"\n\nThis reverts commit ${reverted}.`);
  const partial = await reviewed(repo, `Revert "the change"`, { correctness: [finding('src/a.ts', 10, 'Else')] });
  assert.equal(partial.results.revert?.verified, false);
  assert.deepEqual(
    partial.results.findings.map((f) => f.title),
    ['Else'],
  );
  assert.equal(partial.approval.approve, false);
  assert.match(
    summaryComment(partial.results, 'https://check', 'https://help'),
    /\*\*Not reviewed as a revert\*\* — the head changes lines that reverting [0-9a-f]{7} restores, as a partial revert does, so this is a normal review\./,
  );
});

test('a verified revert that undoes a migration gets a blocking rollback hazard', async () => {
  const { repo } = revertRepo();
  const { results, approval } = await reviewed(repo, `Revert "the change"`, {
    correctness: [finding('src/a.ts', 5, 'Restored')],
    [rollbackName]: [finding('db/0002_add_column.sql', 1, 'Drops a column the data now has', 'blocker')],
  });
  assert.deepEqual(
    results.findings.map((f) => [f.id, f.title, f.reviewers]),
    [['F1', 'Drops a column the data now has', [rollbackName]]],
  );
  assert.deepEqual(
    results.restored?.map((f) => f.title),
    ['Restored'],
  );
  assert.equal(results.verdict, 'request-changes');
  assert.equal(approval.approve, false);
});

// A re-review of the revert in `repo` whose only change since the last review is line 5 of src/a.ts, its model calls
// answered as stub answers them, each reviewer reporting no earlier finding, and the approval the publish step would
// submit.
async function reReviewed(repo: string, found: Record<string, Finding[]>, failing = '') {
  const gathered = await gatherChecked(pullRequest(repo, 'Revert'), repo, repo, undefined, noReads);
  const plan = {
    lastHead: 'f'.repeat(40),
    changed: { lines: { 'src/a.ts': [5] }, hunks: 1, removed: {} },
    diff: gathered.diff,
    takenBack: '',
    earlier: [],
    earlierUnread: false,
  };
  const roles: string[] = [];
  const outcome = await reReview(
    { provider: 'bedrock', proxyUrl: 'http://127.0.0.1:1', checkout: repo },
    gathered,
    loadCharters(root),
    plan,
    () => {},
    (async (run: AgentRun, request: AgentRequest) => {
      const result = await stub(found, roles, failing)(run, request);
      return result.error ? result : { ...result, output: { ...(result.output as object), earlier: [] } };
    }) as never,
    { enabled: false },
  );
  const results = buildResults(outcome, {
    repository: 'o/r',
    pullRequest: 7,
    headSha: gathered.pullRequest.headSha,
    authorCanWrite: true,
    provider: 'bedrock',
    providerReason: 'r',
    durationMs: 1,
    notShown: [],
    diff: gathered.diff,
    ...(gathered.revert ? { revert: revertNote(gathered.revert) } : {}),
    reReview: {
      changedLines: plan.changed.lines,
      earlier: [],
      ...(outcome.verdictFloor ? { verdictFloor: outcome.verdictFloor } : {}),
    },
  });
  const approval = approvalFor(results, { threads: [], dismissed: new Set() });
  return { roles, outcome, approval };
}

test('a re-review of a verified revert lists a finding on restored code as a note, not one to post', async () => {
  const { repo } = revertRepo();
  const { outcome, approval } = await reReviewed(repo, { correctness: [finding('src/a.ts', 5, 'Restored')] });
  assert.deepEqual(outcome.findings, []);
  assert.deepEqual(
    outcome.restored?.map((f) => [f.id, f.title]),
    [['B1', 'Restored']],
  );
  assert.equal(outcome.verdict, 'approve');
  assert.equal(approval.approve, true);
});

test('a re-review of a verified revert runs the rollback check, whose finding on restored code stays a finding', async () => {
  const { repo } = revertRepo();
  const { roles, outcome, approval } = await reReviewed(repo, {
    correctness: [finding('src/a.ts', 5, 'Restored')],
    [rollbackName]: [finding('src/a.ts', 5, 'Reads a format the stored data no longer has', 'blocker')],
  });
  assert.ok(roles.includes(`reviewer:${rollbackName}`));
  assert.deepEqual(
    outcome.findings.map((f) => [f.id, f.title, f.reviewers]),
    [['F1', 'Reads a format the stored data no longer has', [rollbackName]]],
  );
  assert.deepEqual(
    outcome.restored?.map((f) => [f.id, f.title]),
    [['B1', 'Restored']],
  );
  assert.equal(outcome.verdict, 'request-changes');
  assert.equal(approval.approve, false);
});

test('a re-review of a verified revert whose rollback call fails is not approved, and its reviewer row says why', async () => {
  const { repo } = revertRepo();
  const { outcome, approval } = await reReviewed(repo, {}, `reviewer:${rollbackName}`);
  assert.equal(outcome.reviewers.find((r) => r.name === rollbackName)?.error, 'The call failed.');
  assert.equal(approval.approve, false);
});

// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// Replays the eval cases through the review pipeline and scores them: each expected concern must be raised, and no
// must-not-flag concern may be. A re-review case, one with a last reviewed head, also may post nothing below should-fix
// or off the lines changed since that head. Runs locally on Bedrock with NCODE_REVIEW_BEDROCK_API_KEY.
//
//   node evals/run.ts [--only id,id | --subset smoke] [--tiers "conventions=haiku"] [--shadow performance] [--label name]
//                     [--guidance full] [--precision off] [--max-cost 8]
//
// Writes evals/out/<label>.json with every finding, the judge's verdicts, precision, findings per case and the cost.
// Unmatched blockers and should-fixes are judged for precision (evals/precision.ts); verdicts are cached in
// evals/verdicts.json. --precision off skips that judge and its Opus calls. pnpm run eval:compare compares two outputs;
// pnpm run eval:confirm adds verdicts to the cases. --subset names a set of cases in evals/cases.ts.
// Shadow reviewers (a charter marked shadow: true, or --shadow, which sets CODE_REVIEW_SHADOW) are scored on their own:
// their catches and must-not violations are reported apart from the live reviewers', which never include them. Their
// findings are never posted, so precision never counts them.
//
// --max-cost stops the run once its cost, judges included, passes that many dollars: the case that crossed it finishes,
// the rest don't start, the output covers the cases that ran, and the run fails.
//
// A concern with a minSeverity counts as raised only by a finding at that severity or above: an expected should-fix
// raised as a nit is missed, and a must-not concern at should-fix may still be raised as a nit.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAgent, totalCost, type AgentRun, type CallRecord } from '../src/agent.ts';
import { writerAssociations } from '../src/command.ts';
import { verificationOn } from '../src/config.ts';
import { envValue } from '../src/env.ts';
import { closedIssues, readPullRequest, splitDiff, type PullRequest } from '../src/gather.ts';
import { githubReader } from '../src/github.ts';
import { startProxy } from '../src/proxy.ts';
import { planReReview, postable, reReview, type ReReview } from '../src/rereview.ts';
import { changedLines, loadCharters, review, severityRank, type Finding } from '../src/review.ts';
import { gatherChecked } from '../src/template-check.ts';
import { readWritersIssues, type ClosedIssue } from '../src/writers.ts';
import { subsets, type Concern, type EvalCase } from './cases.ts';
import type { EvalOutput } from './output.ts';
import {
  judgePosted,
  loadVerdicts,
  percent,
  realityJudge,
  saveVerdicts,
  spread,
  totalPrecision,
  type CasePrecision,
} from './precision.ts';

interface Verdict {
  concern: string;
  caught: boolean;
  caughtRaw: boolean;
  by: string[];
  caughtShadow?: boolean;
  byShadow?: string[];
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const work = path.join(root, 'evals', '.work');

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

// A blobless clone per repository, with every pull request's head fetched so reviewed commits are reachable.
function clone(repository: string): string {
  const dir = path.join(work, repository.replace('/', '-'));
  if (!existsSync(dir)) {
    mkdirSync(work, { recursive: true });
    execFileSync(
      'git',
      ['clone', '-q', '--filter=blob:none', '--no-checkout', `https://github.com/${repository}.git`, dir],
      { stdio: 'inherit' },
    );
    git(dir, 'fetch', '-q', 'origin', '+refs/pull/*/head:refs/remotes/origin/pr/*');
  }
  return dir;
}

function ensureCommit(repo: string, sha: string): void {
  try {
    git(repo, 'cat-file', '-e', `${sha}^{commit}`);
  } catch {
    git(repo, 'fetch', '-q', 'origin', sha);
  }
}

function worktree(repo: string, name: string, sha: string): string {
  const dir = path.join(work, 'trees', name);
  if (!existsSync(dir)) {
    ensureCommit(repo, sha);
    git(repo, 'worktree', 'add', '-q', '--detach', dir, sha);
  }
  return dir;
}

// The merge of a base branch commit into a head, made without a worktree and with a fixed author and date, so every
// run reviews the same commit. A merge that conflicts throws.
function mergeCommit(repo: string, head: string, base: string): string {
  ensureCommit(repo, head);
  ensureCommit(repo, base);
  const tree = git(repo, 'merge-tree', '--write-tree', head, base).split('\n')[0]!.trim();
  const who = {
    GIT_AUTHOR_NAME: 'eval',
    GIT_AUTHOR_EMAIL: 'eval@example.com',
    GIT_COMMITTER_NAME: 'eval',
    GIT_COMMITTER_EMAIL: 'eval@example.com',
    GIT_AUTHOR_DATE: '2026-01-01T00:00:00Z',
    GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z',
  };
  return execFileSync(
    'git',
    [
      '-C',
      repo,
      'commit-tree',
      tree,
      '-p',
      head,
      '-p',
      base,
      '-m',
      `Merge ${base.slice(0, 7)} into ${head.slice(0, 7)}`,
    ],
    { encoding: 'utf8', env: { ...process.env, ...who } },
  ).trim();
}

const sameFile = (a: string, b: string) =>
  a.replace(/\\/g, '/').endsWith(b.replace(/\\/g, '/')) || b.replace(/\\/g, '/').endsWith(a.replace(/\\/g, '/'));

// Whether the judge should compare a finding with a concern: it is in the concern's file and at its severity or above.
export function candidate(concern: Concern, finding: Pick<Finding, 'file' | 'severity'>): boolean {
  return (
    (!concern.file || sameFile(finding.file, concern.file)) &&
    (!concern.minSeverity || severityRank[finding.severity] <= severityRank[concern.minSeverity])
  );
}

const judgeSchema = {
  type: 'object',
  properties: { same: { type: 'boolean' }, reason: { type: 'string' } },
  required: ['same', 'reason'],
  additionalProperties: false,
};

async function judge(run: AgentRun, concern: Concern, finding: Finding, calls: CallRecord[]): Promise<boolean> {
  const result = await runAgent<{ same: boolean; reason: string }>(run, {
    role: 'judge',
    tier: 'sonnet',
    systemPrompt:
      'You grade a code reviewer. Decide whether a reported finding raises the same concern as a reference concern: the same underlying problem in the same code, even if worded differently or proposing a different fix. A finding about a different problem in the same file is not the same.',
    prompt: `Reference concern (${concern.file ?? 'any file'}${concern.line ? `:${concern.line}` : ''}):\n${concern.concern}\n\nReported finding (${finding.file}:${finding.line}, ${finding.severity}):\n${finding.title}\n${finding.problem}\nFix: ${finding.fix}`,
    schema: judgeSchema,
    maxTurns: 2,
    budgetUsd: 0.1,
    cache: false,
  });
  calls.push(...result.records);
  return result.output?.same ?? false;
}

// The findings that raise the concern, the same objects it was given, so precision can tell them apart by identity.
async function raised<F extends Finding>(
  run: AgentRun,
  concern: Concern,
  findings: F[],
  calls: CallRecord[],
): Promise<F[]> {
  const by: F[] = [];
  for (const finding of findings.filter((f) => candidate(concern, f))) {
    if (await judge(run, concern, finding, calls)) by.push(finding);
  }
  return by;
}

// The --max-cost value in dollars, or undefined when the flag is absent. A flag without a positive number fails before
// anything is spent, instead of running uncapped.
export function parseMaxCost(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (!/^\d+(\.\d+)?$/.test(text) || Number(text) <= 0)
    throw new Error(
      `--max-cost takes a positive number of dollars, such as 8, not ${JSON.stringify(value.slice(0, 40))}.`,
    );
  return Number(text);
}

// The --max-cost value in argv. A --max-cost with no value reaches parseMaxCost as '' and fails, instead of running
// uncapped.
export function maxCostFrom(argv: readonly string[]): number | undefined {
  const index = argv.indexOf('--max-cost');
  const value = index >= 0 ? (argv[index + 1] ?? '') : undefined;
  return parseMaxCost(value);
}

// What a capped run's summary records about the cap, and the error that fails the run once the cap was passed. A run
// without --max-cost records nothing.
export function capOutcome(
  maxCostUsd: number | undefined,
  capped: { costUsd: number; ran: number; exceeded: boolean },
  casesSelected: number,
  label: string,
): { record?: { maxCostUsd: number; casesRun: number; casesSelected: number }; error?: string } {
  if (maxCostUsd === undefined) return {};
  const record = { maxCostUsd, casesRun: capped.ran, casesSelected };
  if (!capped.exceeded) return { record };
  return {
    record,
    error: `Stopped over --max-cost: the run cost $${capped.costUsd.toFixed(2)}, more than $${maxCostUsd.toFixed(2)}, after ${capped.ran} of ${casesSelected} cases. evals/out/${label}.json has the cases that ran.`,
  };
}

// Whether the precision judge runs: --precision on, the default, or off.
export function parsePrecision(value: string | undefined): boolean {
  const setting = value ?? 'on';
  if (setting !== 'on' && setting !== 'off')
    throw new Error(`--precision takes on or off, not ${JSON.stringify(setting.slice(0, 40))}.`);
  return setting === 'on';
}

// One case's precision, or undefined with --precision off, when the judge isn't asked about any finding.
export function casePrecision(
  precisionOn: boolean,
  input: Parameters<typeof judgePosted>[0],
): Promise<CasePrecision | undefined> {
  return precisionOn ? judgePosted(input) : Promise.resolve(undefined);
}

// The cases --only or --subset names, in cases.json's order. A name that matches no case fails, and so does an --only
// that names none, so a typo, a renamed case or an unset shell variable can't quietly shrink the run.
export function selectCases(all: EvalCase[], only: string | undefined, subset: string | undefined): EvalCase[] {
  if (only !== undefined && subset !== undefined) throw new Error('Use --only or --subset, not both.');
  let ids: readonly string[] | undefined = only
    ?.split(',')
    .map((id) => id.trim())
    .filter(Boolean);
  if (ids?.length === 0) throw new Error('--only names no case; give it case ids separated by commas.');
  if (subset !== undefined) {
    ids = Object.hasOwn(subsets, subset) ? subsets[subset] : undefined;
    if (!ids)
      throw new Error(
        `No subset named ${JSON.stringify(subset)}; evals/cases.ts has ${Object.keys(subsets).join(', ')}.`,
      );
  }
  if (!ids) return all;
  const missing = ids.filter((id) => !all.some((c) => c.id === id));
  if (missing.length) throw new Error(`No eval case named ${missing.join(', ')}; evals/cases.json lists the case ids.`);
  return all.filter((c) => ids.includes(c.id));
}

// Runs the cases in order, each returning what it cost, and stops once the total passes maxCostUsd: the case that
// crossed it finishes, since a review stopped partway has nothing to score, and the rest don't start.
export async function runCapped<T>(
  items: readonly T[],
  runOne: (item: T) => Promise<number>,
  maxCostUsd?: number,
): Promise<{ costUsd: number; ran: number; exceeded: boolean }> {
  let costUsd = 0,
    ran = 0;
  for (const item of items) {
    costUsd += await runOne(item);
    ran++;
    if (maxCostUsd !== undefined && costUsd > maxCostUsd) return { costUsd, ran, exceeded: true };
  }
  return { costUsd, ran, exceeded: false };
}

// The issues a case's description closes, as the review step reads them: pull requests are left out, and an issue that
// can't be read is left out with a warning that says why. Each issue's author counts as a writer by the case's
// issueAssociations (a member by default), never by the API or a permission lookup, since the smoke eval's token can't
// read other repositories' permissions.
export function caseIssues(
  c: Pick<EvalCase, 'repository' | 'issueAssociations'>,
  body: string | undefined,
  readIssue: (number: number) => unknown,
  log: (line: string) => void,
): Promise<ClosedIssue[]> {
  return readWritersIssues(
    closedIssues(body),
    async (number) => ({
      ...(readIssue(number) as object),
      author_association: c.issueAssociations?.[String(number)] ?? 'MEMBER',
    }),
    async (_login, association) => writerAssociations.has(association ?? ''),
    (number, reason) =>
      log(`::warning::Couldn't read issue #${number} of ${c.repository} (${reason}); the case runs without it.`),
  );
}

// The pull request a case reviews, built as the review step builds it: the description, and so the issues it closes,
// only from an author with write access, which the case's association decides.
export async function casePullRequest(
  c: EvalCase,
  headSha: string,
  readIssue: (number: number) => unknown,
  log: (line: string) => void,
): Promise<PullRequest> {
  const association = c.authorAssociation ?? 'MEMBER';
  const event = {
    pull_request: {
      number: c.pullRequest ?? 0,
      title: c.title,
      body: c.body,
      user: { login: c.author ?? 'polewskm' },
      author_association: association,
      draft: false,
      base: { ref: 'main', sha: c.base },
      head: { sha: headSha },
    },
  };
  const pullRequest = readPullRequest(event, c.repository, writerAssociations.has(association));
  pullRequest.issues = await caseIssues(c, pullRequest.body, readIssue, log);
  return pullRequest;
}

// The tallies the run's summary is built from, one entry per case.
export interface CaseTally {
  precisions: CasePrecision[];
  findingsPerCase: number[];
  reviewCosts: number[];
}

// Adds one case to the run's tallies and returns its costs. The review cost is only the review's own calls
// (outcome.calls), while the case cost counts every call in `calls`, the concern judge's and precision judge's included,
// so eval:compare never reports the judges' Opus spend as review cost.
export function tallyCase(
  tally: CaseTally,
  outcome: { findings: readonly unknown[]; calls: readonly CallRecord[] },
  calls: CallRecord[],
  precision: CasePrecision | undefined,
): { reviewCost: number; caseCost: number } {
  if (precision) tally.precisions.push(precision);
  tally.findingsPerCase.push(outcome.findings.length);
  const reviewCost = outcome.calls.reduce((sum, call) => sum + (call.costUsd ?? 0), 0);
  tally.reviewCosts.push(reviewCost);
  return { reviewCost, caseCost: totalCost(calls) };
}

// How the output names a finding that raised a concern.
const raisedLabel = (finding: Finding & { reviewers?: string[] }) =>
  `${finding.file}:${finding.line} (${(finding.reviewers ?? []).join(', ')})`;

// Writes the run's output to <dir>/<label>.json, then fails a run that passed --max-cost, so the smoke eval still checks
// and uploads the cases that ran.
export function writeRunOutput(dir: string, label: string, output: EvalOutput, capError: string | undefined): string {
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${label}.json`);
  writeFileSync(file, JSON.stringify(output, null, 2));
  if (capError) throw new Error(capError);
  return file;
}

async function main(): Promise<void> {
  const maxCost = maxCostFrom(process.argv);
  const precisionOn = parsePrecision(arg('precision'));
  const key = envValue('CODE_REVIEW_BEDROCK_KEY') ?? process.env['AWS_BEARER_TOKEN_BEDROCK'];
  if (!key) throw new Error('Set NCODE_REVIEW_BEDROCK_API_KEY to run the evals on Bedrock.');
  if (arg('tiers')) process.env['NCODE_REVIEW_TIERS'] = arg('tiers');
  if (arg('shadow')) process.env['NCODE_REVIEW_SHADOW'] = arg('shadow');
  const cases = selectCases(
    JSON.parse(readFileSync(path.join(root, 'evals', 'cases.json'), 'utf8')) as EvalCase[],
    arg('only'),
    arg('subset'),
  );
  const label = arg('label') ?? new Date().toISOString().replace(/[:.]/g, '-');
  const charters = loadCharters(root);
  // The held-out guidance was trained without the eval cases' own pull requests and decision records, so a catch
  // measures what the bot learned in general. --guidance full uses the production guidance instead.
  const guidance = path.join(root, arg('guidance') === 'full' ? 'guidance' : 'guidance-holdout');
  if (!existsSync(guidance))
    throw new Error(`${path.basename(guidance)}/ is missing; run pnpm run train -- --generalize-only first.`);
  console.log(`Guidance: ${path.basename(guidance)}/`);
  const proxy = await startProxy({ bedrockKey: key });
  const run: AgentRun = { provider: 'bedrock', proxyUrl: proxy.url };
  const report: EvalOutput['cases'] = [];
  let expected = 0,
    caught = 0,
    caughtRaw = 0,
    violations = 0,
    findingCount = 0,
    seriousCount = 0,
    refutedCount = 0,
    cost = 0;
  let caughtShadow = 0,
    shadowViolations = 0,
    shadowFindingCount = 0;
  const shadowNames = new Set<string>();
  const verdictFile = path.join(root, 'evals', 'verdicts.json');
  const verdictCache = loadVerdicts(verdictFile);
  const tally: CaseTally = { precisions: [], findingsPerCase: [], reviewCosts: [] };

  let capped: Awaited<ReturnType<typeof runCapped>>;
  try {
    capped = await runCapped(
      cases,
      async (c) => {
        const repo = clone(c.repository);
        const headSha = c.mergeIntoHead ? mergeCommit(repo, c.head, c.mergeIntoHead) : c.head;
        const head = worktree(repo, `${c.id}-head`, headSha);
        const base = worktree(repo, `${c.id}-base`, c.base);
        const pullRequest = await casePullRequest(
          c,
          headSha,
          (number) =>
            JSON.parse(execFileSync('gh', ['api', `repos/${c.repository}/issues/${number}`], { encoding: 'utf8' })),
          (line) => console.log(`  ${line}`),
        );
        const log = (line: string) => console.log(`  ${line}`);
        // As the review step does: a template file counts as the template's only when it is the template's own copy.
        const gathered = await gatherChecked(
          pullRequest,
          head,
          base,
          guidance,
          githubReader(process.env['GITHUB_TOKEN']),
          log,
        );
        let reReviewed: ReReview | undefined;
        let offChanged: string[] = [];
        // A case's sensitive: stands in for the one gather read from the base branch.
        if (c.sensitive) gathered.sensitive = c.sensitive;
        if (c.reviewed) {
          const plan = await planReReview({
            gathered,
            checkout: head,
            lastHead: c.reviewed,
            fetchCommit: (sha) => {
              ensureCommit(repo, sha);
              return true;
            },
            readEarlier: async () => c.earlier ?? [],
            log,
          });
          if (!plan) throw new Error(`${c.id}: no re-review plan since ${c.reviewed.slice(0, 7)}; see the log above.`);
          const { changed } = plan;
          reReviewed = await reReview({ ...run, checkout: head }, gathered, charters, plan, log);
          // A re-review posts nothing below should-fix, and nothing away from what the author changed since the last
          // review. That is worked out here apart from the engine: the lines the diff from the reviewed head adds, less
          // the ones a merge of the base branch brought in, which also must not count as changed.
          const fromBase = c.mergeIntoHead
            ? changedLines(git(head, 'diff', '--unified=0', '--no-color', '--no-ext-diff', c.head, headSha))
            : new Map<string, Set<number>>();
          const byAuthor = Object.fromEntries(
            [...changedLines(git(head, 'diff', '--unified=0', '--no-color', '--no-ext-diff', c.reviewed, headSha))].map(
              ([file, lines]) => [file, [...lines].filter((l) => !fromBase.get(file)?.has(l))],
            ),
          );
          const { kept } = postable(reReviewed.findings, byAuthor);
          offChanged = [
            ...reReviewed.findings
              .filter((f) => !kept.includes(f))
              .map((f) => `posted ${f.file}:${f.line} (${f.severity})`),
            ...Object.entries(changed.lines).flatMap(([file, lines]) =>
              lines.filter((l) => fromBase.get(file)?.has(l)).map((l) => `reviewed ${file}:${l} from the base branch`),
            ),
          ];
        }
        const outcome = reReviewed ?? (await review({ run: { ...run, checkout: head }, gathered, charters, log }));
        const raw = outcome.reviewers.flatMap((o) => o.findings.map((f) => ({ ...f, reviewers: [o.name] })));
        const shadow = outcome.shadow.flatMap((o) => o.findings.map((f) => ({ ...f, reviewers: [o.name] })));
        for (const o of outcome.shadow) shadowNames.add(o.name);
        const calls = [...outcome.calls];
        const verdicts: Verdict[] = [];
        // The posted findings that raised an expected concern, and those that raised a must-not-flag one.
        const matched = new Set<Finding>();
        const mustNot = new Set<Finding>();
        for (const concern of c.expect) {
          const by = await raised(run, concern, outcome.findings, calls);
          for (const finding of by) matched.add(finding);
          const byRaw: (Finding & { reviewers?: string[] })[] = by.length ? by : await raised(run, concern, raw, calls);
          const byShadow = shadow.length ? await raised(run, concern, shadow, calls) : [];
          verdicts.push({
            concern: concern.concern,
            caught: by.length > 0,
            caughtRaw: byRaw.length > 0,
            by: byRaw.map(raisedLabel),
            ...(outcome.shadow.length
              ? { caughtShadow: byShadow.length > 0, byShadow: byShadow.map(raisedLabel) }
              : {}),
          });
        }
        const forbidden = [];
        for (const concern of c.mustNotFlag) {
          const by = await raised(run, concern, outcome.findings, calls);
          for (const finding of by) mustNot.add(finding);
          forbidden.push({
            concern: concern.concern,
            raisedBy: by.map(raisedLabel),
            ...(shadow.length ? { raisedByShadow: (await raised(run, concern, shadow, calls)).map(raisedLabel) } : {}),
          });
        }

        const diffs = splitDiff(gathered.diff);
        const precision = await casePrecision(precisionOn, {
          caseId: c.id,
          findings: outcome.findings,
          matched,
          mustNot,
          cache: verdictCache,
          judge: realityJudge(
            { ...run, checkout: head },
            { title: c.title, diffFor: (file) => diffs.get(file) },
            calls,
          ),
        });
        if (precision) saveVerdicts(verdictFile, verdictCache);
        const { reviewCost, caseCost } = tallyCase(tally, outcome, calls, precision);
        expected += verdicts.length;
        caught += verdicts.filter((v) => v.caught).length;
        caughtRaw += verdicts.filter((v) => v.caughtRaw).length;
        violations += forbidden.filter((f) => f.raisedBy.length).length + offChanged.length;
        findingCount += outcome.findings.length;
        seriousCount += outcome.findings.filter((f) => f.severity !== 'nit').length;
        refutedCount += outcome.refuted.length;
        caughtShadow += verdicts.filter((v) => v.caughtShadow).length;
        shadowViolations += forbidden.filter((f) => f.raisedByShadow?.length).length;
        shadowFindingCount += shadow.length;
        cost += caseCost;
        const status = [
          ...verdicts.map((v) => (v.caught ? 'caught' : v.caughtRaw ? 'dropped by synthesis' : 'missed')),
          ...forbidden.map((f) => (f.raisedBy.length ? 'FLAGGED (must not)' : 'stayed quiet')),
          ...(reReviewed
            ? [offChanged.length ? `OFF THE CHANGED LINES: ${offChanged.join(', ')}` : 'stayed on the changed lines']
            : []),
        ].join(', ');
        const precisionText = precision
          ? `, precision ${percent(precision.precision)} (${precision.unsure} unsure)`
          : '';
        const shadowStatus = outcome.shadow.length
          ? `; shadow (${outcome.shadow.map((o) => o.name).join(', ')}): ${verdicts.filter((v) => v.caughtShadow).length} caught, ${forbidden.filter((f) => f.raisedByShadow?.length).length} must-not, ${shadow.length} findings`
          : '';
        console.log(
          `${c.id}: ${status}; ${outcome.findings.length} findings${precisionText}${shadowStatus}, $${caseCost.toFixed(2)}`,
        );
        const reReviewReport = reReviewed
          ? {
              reReview: {
                summary: reReviewed.summary,
                offChanged,
                earlier: reReviewed.earlier.map(({ finding, status, note }) => ({
                  id: finding.id,
                  url: finding.url,
                  status,
                  note,
                })),
              },
            }
          : {};
        report.push({
          id: c.id,
          verdicts,
          forbidden,
          precision,
          findings: outcome.findings,
          upstream: outcome.upstream,
          refuted: outcome.refuted,
          raw,
          shadow,
          shadowPrompts: outcome.shadowPrompts,
          calls,
          reviewCostUsd: reviewCost,
          costUsd: caseCost,
          ...reReviewReport,
        });
        return caseCost;
      },
      maxCost,
    );
  } finally {
    await proxy.close();
  }

  const precision = precisionOn ? totalPrecision(tally.precisions) : undefined;
  const cap = capOutcome(maxCost, capped, cases.length, label);
  const summary = {
    label,
    tiers: envValue('CODE_REVIEW_TIERS') ?? '',
    verification: verificationOn() ? 'on' : 'off',
    expected,
    caught,
    caughtRaw,
    violations,
    findings: findingCount,
    blockersAndShouldFixes: seriousCount,
    refuted: refutedCount,
    precision,
    findingsPerCase: spread(tally.findingsPerCase),
    reviewCostUsd: tally.reviewCosts.reduce((a, b) => a + b, 0),
    reviewCostPerCase: spread(tally.reviewCosts),
    costUsd: cost,
    shadow: {
      reviewers: [...shadowNames],
      caught: caughtShadow,
      violations: shadowViolations,
      findings: shadowFindingCount,
    },
    ...cap.record,
  };
  console.log(
    `\nCaught ${caught}/${expected} (reviewers found ${caughtRaw}/${expected}); must-not violations ${violations}; ${findingCount} findings in all, ${seriousCount} blockers and should-fixes, ${refutedCount} refuted by verification; $${cost.toFixed(2)}`,
  );
  if (precision)
    console.log(
      `Precision ${percent(precision.precision)}: ${precision.matched} matched + ${precision.real} real of ${precision.posted} blockers and should-fixes; ${precision.unsure} unsure, ${precision.notReal} not real, ${precision.mustNot} must-not`,
    );
  console.log(
    `Findings per case: mean ${summary.findingsPerCase.mean.toFixed(1)}, max ${summary.findingsPerCase.max}; review cost per case: mean $${summary.reviewCostPerCase.mean.toFixed(2)}, max $${summary.reviewCostPerCase.max.toFixed(2)}`,
  );
  if (shadowNames.size)
    console.log(
      `Shadow reviewers (${[...shadowNames].join(', ')}), not posted: caught ${caughtShadow}/${expected}; must-not violations ${shadowViolations}; ${shadowFindingCount} findings`,
    );
  writeRunOutput(path.join(root, 'evals', 'out'), label, { summary, cases: report }, cap.error);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}

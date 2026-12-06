// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// The shape of evals/cases.json, shared by the eval runner and pnpm run eval:confirm.

import type { EarlierFinding } from '../src/rereview.ts';
import type { Severity } from '../src/review.ts';

export interface Concern {
  file?: string;
  line?: number;
  minSeverity?: Severity;
  concern: string;
}

export interface EvalCase {
  id: string;
  repository: string;
  pullRequest?: number;
  title: string;
  body: string;
  base: string;
  head: string;
  // A re-review case: the head the last review read, and the findings earlier reviews posted, with their replies.
  reviewed?: string;
  earlier?: EarlierFinding[];
  // config.yml's sensitive: globs for the case, in place of the base branch's, for a repository that sets none.
  sensitive?: string[];
  // A commit of the base branch merged into the head before the review, as /ship-plan merges the default branch in.
  mergeIntoHead?: string;
  // The pull request's author and their association, when they differ from the default, polewskm as a MEMBER. The
  // description and the issues it closes count only from an author with write access, as in the review step.
  author?: string;
  authorAssociation?: string;
  // The author association of each issue the description closes, by issue number, when it isn't a member's. An issue
  // whose association isn't a writer's (OWNER, MEMBER, COLLABORATOR) is left out, as the review step leaves out a
  // non-writer's issue. It is recorded here because the smoke eval's token can't read other repositories' permissions.
  issueAssociations?: Record<string, string>;
  expect: Concern[];
  mustNotFlag: Concern[];
  source: string;
}

// Named subsets of evals/cases.json, for node evals/run.ts --subset <name>.
// smoke: what .github/workflows/smoke-eval.yml runs on main when a prompt, a charter, a model or the guidance changes,
// under --max-cost 8: the must-not case (an accepted decision the reviewers must not flag again), one large diff (43
// files, about 2,600 changed lines), and two small ones in C# and TypeScript. Changing it needs a new
// evals/baseline-smoke.json.
// re-review: every case with a reviewed head, to compare re-reviews and read each one's cost (costUsd, reviewCostUsd in
// the output).
// declined: one must-not case for each kind of finding prompts/specialist.md tells the reviewers not to report, each
// built from findings the maintainer declined (issue #191, ADR-1005), for the Eval workflow's declined choice.
export const subsets: Record<string, readonly string[]> = {
  smoke: [
    'accepted-no-backfill',
    'heap-allocation-key-export',
    'secret-buffer-length',
    'test-gap-newest-summary-selection',
  ],
  're-review': [
    're-review-declined-trigger',
    're-review-merge-of-main',
    're-review-security-floor',
    're-review-sensitive-path',
  ],
  declined: [
    'declined-test-project-rules',
    'declined-pre-release-compatibility',
    'declined-renumber-only-line',
    'declined-other-repository-changelog',
  ],
};

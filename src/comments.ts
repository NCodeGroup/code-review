// Copyright © NCode Group
// SPDX-License-Identifier: Apache-2.0

// The GitHub calls behind the summary comment and the review threads: reading a pull request's comments page by page,
// posting the new threads and a new summary, and collapsing the earlier summaries.

import { envValue } from './env.ts';
import { type Api, githubFetch } from './github.ts';
import { writeLog } from './log.ts';
import { assertNoSecrets } from './outputs.ts';
import { botLogin, keptMarkerLines, summaryComments, supersededComment, type Results } from './results.ts';
import { parsePosted, placeFindings, reviewBody, reviewComment, type PostedThread } from './threads.ts';

// GitHub's largest page of comments, and how many pages a run reads at most (10,000 comments), to bound calls. Issue
// comments and review comments share both.
export const commentPageSize = 100;
export const maxCommentPages = 100;

// Error text for a warning line: on one line, so a newline followed by "::" can't start a workflow command, and short.
const maxErrorChars = 200;
export function errorText(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').slice(0, maxErrorChars);
}

// Reads a comment endpoint, such as a pull request's issue comments or review comments, oldest first, until a short
// page; undefined when a page can't be read, or when every page up to maxCommentPages is full, since the newest
// comments, which hold the newest summary and the newest threads, would be missing. readPage gets each page's URL.
export async function readCommentPages<T>(
  endpoint: string,
  readPage: (url: string) => Promise<T[] | undefined>,
): Promise<T[] | undefined> {
  const all: T[] = [];
  for (let page = 1; page <= maxCommentPages; page++) {
    const comments = await readPage(`${endpoint}?per_page=${commentPageSize}&page=${page}`);
    if (!comments) return undefined;
    all.push(...comments);
    if (comments.length < commentPageSize) return all;
  }
  return undefined;
}

// A comment as GitHub lists it, and the API path of a pull request's issue comments. The publish and review steps read
// them through different transports: the app's token, which throws, and an optional token, which gives up.
export type ListedComment = {
  id: number;
  body?: string;
  user?: { login?: string; type?: string };
  author_association?: string;
  created_at?: string;
};
function issueComments(repository: string, number: number): string {
  return `/repos/${repository}/issues/${number}/comments`;
}

// The bot's earlier inline threads on a pull request, from its review comments, or undefined when the pull request
// has more review comments than readCommentPages reads. A page that can't be read throws, as api does.
export async function readPostedThreads(
  api: Api,
  repository: string,
  number: number,
): Promise<PostedThread[] | undefined> {
  type ReviewComment = Parameters<typeof parsePosted>[0][number] & { user?: { login?: string } };
  const listed = await readCommentPages(
    `/repos/${repository}/pulls/${number}/comments`,
    async (url) => (await api('GET', url)) as ReviewComment[],
  );
  return listed && parsePosted(listed.filter((comment) => comment.user?.login === botLogin));
}

// Posts the findings as one review of inline threads, leaving out ones the bot already posted on this pull request, and
// ones like a thread the maintainer dismissed, at any severity. The findings an open issue tracks, in results.tracked,
// get no thread either: the review's body names their issues.
// GitHub rejects the whole review when any comment's line isn't in the diff, so on a rejection it posts them all in
// the review's body instead. When the pull request has more review comments than it reads, it posts none, since it
// can't tell which findings are already posted; the check run still has them all. A page that can't be read throws.
// `posted`, when given, is the bot's earlier threads the caller already read, so they aren't read twice.
export async function postThreads(
  api: Api,
  results: Pick<
    Results,
    'repository' | 'pullRequest' | 'headSha' | 'findings' | 'changedLines' | 'tracked' | 'alreadyRaised'
  >,
  secrets: Iterable<string>,
  log: (line: string) => void = writeLog,
  dismissed: PostedThread[] = [],
  posted?: PostedThread[],
): Promise<void> {
  const earlier = posted ?? (await readPostedThreads(api, results.repository, results.pullRequest));
  if (!earlier) {
    log(
      `::warning::Couldn't list the earlier review comments (more than ${commentPageSize * maxCommentPages}), so no threads are posted; the check run has the findings.`,
    );
    return;
  }
  const placement = placeFindings(
    [...results.findings, ...(results.alreadyRaised ?? []), ...(results.tracked ?? [])],
    results.changedLines,
    earlier,
    dismissed,
  );
  if (!placement.inline.length && !placement.inBody.length) {
    const left = [
      placement.alreadyPosted.length ? `${placement.alreadyPosted.length} already posted` : '',
      placement.tracked.length ? `${placement.tracked.length} tracked in open issues` : '',
    ]
      .filter(Boolean)
      .join(', ');
    log(`No new findings to post${left ? ` (${left})` : ''}.`);
    return;
  }
  const reviews = `/repos/${results.repository}/pulls/${results.pullRequest}/reviews`;
  const review = {
    commit_id: results.headSha,
    event: 'COMMENT',
    body: reviewBody(placement, results.headSha),
    comments: placement.inline.map(reviewComment),
  };
  assertNoSecrets(JSON.stringify(review), secrets, 'The review');
  try {
    await api('POST', reviews, review);
    log(`Posted a review with ${placement.inline.length} threads and ${placement.inBody.length} findings in its body.`);
  } catch (error) {
    log(`::warning::GitHub refused the inline threads (${errorText(error)}); posting them in the review's body.`);
    const fallback = {
      inline: [],
      inBody: [...placement.inline.map((p) => p.finding), ...placement.inBody],
      alreadyPosted: placement.alreadyPosted,
      tracked: placement.tracked,
    };
    await api('POST', reviews, {
      commit_id: results.headSha,
      event: 'COMMENT',
      body: reviewBody(fallback, results.headSha),
    });
  }
}

// Submits an approving review at the reviewed head, unless the pull request's head moved, can't be read, or is in
// another repository. A refusal only warns; true when the approval was submitted.
export async function submitApproval(
  api: Api,
  results: Pick<Results, 'repository' | 'pullRequest' | 'headSha'>,
  secrets: Iterable<string>,
  log: (line: string) => void = writeLog,
): Promise<boolean> {
  const pull = `/repos/${results.repository}/pulls/${results.pullRequest}`;
  try {
    const current = (await api('GET', pull)) as { head?: { sha?: string; repo?: { full_name?: string } | null } };
    const sha = current?.head?.sha;
    if (sha !== results.headSha) {
      log(
        `::warning::The pull request's head moved to ${String(sha).slice(0, 7)} since the review of ${results.headSha.slice(0, 7)}, so it isn't approved.`,
      );
      return false;
    }
    if (current?.head?.repo?.full_name !== results.repository) {
      log("::warning::The pull request's head is in another repository, so it isn't approved.");
      return false;
    }
  } catch (error) {
    log(`::warning::Couldn't read the pull request's head (${errorText(error)}), so it isn't approved.`);
    return false;
  }
  const review = {
    commit_id: results.headSha,
    event: 'APPROVE',
    body: `Approved at ${results.headSha.slice(0, 7)}: no blocker or should-fix finding remains.`,
  };
  assertNoSecrets(JSON.stringify(review), secrets, 'The approval');
  try {
    await api('POST', `${pull}/reviews`, review);
    log('Approved the pull request.');
    return true;
  } catch (error) {
    log(`::warning::Couldn't approve the pull request (${errorText(error)}).`);
    return false;
  }
}

// Dismisses the approving reviews of the pull request that `login` (the NCode Review app by default) submitted, so an
// approval of an earlier head doesn't stand after a review that doesn't approve. A failure only warns.
export async function dismissApprovals(
  api: Api,
  results: Pick<Results, 'repository' | 'pullRequest' | 'headSha'>,
  log: (line: string) => void = writeLog,
  login: string = botLogin,
): Promise<void> {
  const reviews = `/repos/${results.repository}/pulls/${results.pullRequest}/reviews`;
  type ListedReview = { id: number; state?: string; user?: { login?: string } };
  let listed: ListedReview[] | undefined;
  try {
    listed = await readCommentPages(reviews, async (url) => (await api('GET', url)) as ListedReview[]);
  } catch (error) {
    log(`::warning::Couldn't list the earlier reviews (${errorText(error)}), so an earlier approval stays.`);
    return;
  }
  if (!listed) {
    log(
      `::warning::Couldn't list the earlier reviews (more than ${commentPageSize * maxCommentPages}), so an earlier approval stays.`,
    );
    return;
  }
  for (const review of listed) {
    if (review.user?.login !== login || review.state !== 'APPROVED') continue;
    try {
      await api('PUT', `${reviews}/${review.id}/dismissals`, {
        message: `Dismissed: the review at ${results.headSha.slice(0, 7)} doesn't approve.`,
      });
      log(`Dismissed the earlier approval ${review.id}.`);
    } catch (error) {
      log(`::warning::Couldn't dismiss the earlier approval ${review.id} (${errorText(error)}).`);
    }
  }
}

// The approver app's API client and its login, which approves and dismisses its own approvals in place of the NCode
// Review app.
export interface Approver {
  api: Api;
  login: string;
}

// The approver the publish step's env names: its API and login when the token step minted a token, so the approval
// meets a required approval, and the token, a secret wherever the app's is. `missing` says the caller gave the
// approver's key (CODE_REVIEW_APPROVER is 'true') but no approver came, so NCode Review approves as its own app.
export function approverFromEnv(
  env: NodeJS.ProcessEnv,
  makeApi: (token: string) => Api,
): { approver?: Approver; token?: string; missing: boolean } {
  const token = envValue('CODE_REVIEW_APPROVER_TOKEN', env) || undefined;
  const login = envValue('CODE_REVIEW_APPROVER_LOGIN', env) || undefined;
  const approver = token && login ? { api: makeApi(token), login } : undefined;
  return {
    ...(approver ? { approver } : {}),
    ...(token ? { token } : {}),
    missing: envValue('CODE_REVIEW_APPROVER', env) === 'true' && !approver,
  };
}

// The warning for a run whose caller gave the approver's key but got no approver.
export const approverMissingWarning =
  "::warning::The approver's token couldn't be minted, so NCode Review approves with its own app, whose approval meets no required approval.";

// Approves when the review qualifies; otherwise, and when the approval is refused, dismisses the bot's earlier approval,
// so a review that doesn't approve never leaves an old approval standing. With an approver, it submits and dismisses
// the approver's approvals, and dismisses the NCode Review app's own too, so one approval from NCode Review stands.
export async function applyApproval(
  api: Api,
  results: Pick<Results, 'repository' | 'pullRequest' | 'headSha'>,
  approve: boolean,
  secrets: Iterable<string>,
  log: (line: string) => void = writeLog,
  approver?: Approver,
): Promise<'approved' | 'not-approved' | 'refused'> {
  const dismissAll = async () => {
    await dismissApprovals(api, results, log);
    if (approver) await dismissApprovals(approver.api, results, log, approver.login);
  };
  if (!approve) {
    await dismissAll();
    return 'not-approved';
  }
  if (await submitApproval(approver?.api ?? api, results, secrets, log)) {
    if (approver) await dismissApprovals(api, results, log);
    return 'approved';
  }
  await dismissAll();
  return 'refused';
}

// Posts a new summary comment, then collapses the bot's earlier ones to a line that links to it. They are listed before
// posting, so the new one is never collapsed, and collapsed after it, so a failed post leaves the old one intact.
// A failed collapse only warns, and so does a failed listing, which still posts the new summary.
export async function postSummary(
  api: Api,
  results: Pick<Results, 'repository' | 'pullRequest' | 'headSha'>,
  body: string,
  log: (line: string) => void = writeLog,
): Promise<string> {
  const comments = issueComments(results.repository, results.pullRequest);
  let listError = `more than ${commentPageSize * maxCommentPages} comments`;
  const listed = await readCommentPages(comments, async (url) => {
    try {
      return (await api('GET', url)) as ListedComment[];
    } catch (error) {
      listError = errorText(error);
      return undefined;
    }
  });
  if (!listed) log(`::warning::Couldn't list the earlier summary comments (${listError}), so they stay expanded.`);
  const older = summaryComments(listed ?? []);
  const comment = (await api('POST', comments, { body })) as { html_url: string };
  log(`Posted ${comment.html_url}`);
  for (const { id, body: olderBody } of older) {
    try {
      const superseded = supersededComment(results.headSha, comment.html_url, keptMarkerLines(olderBody ?? ''));
      await api('PATCH', `/repos/${results.repository}/issues/comments/${id}`, { body: superseded });
      log(`Collapsed the earlier summary comment ${id}`);
    } catch (error) {
      log(`::warning::Couldn't collapse the earlier summary comment ${id} (${errorText(error)}).`);
    }
  }
  return comment.html_url;
}

// A pull request's issue comments, oldest first, read with the review step's optional token; undefined when they can't
// all be read, as for readComments, and `log` gets a warning that says why. `newestReviewedHead` of them is the commit
// the bot last reviewed.
export function readIssueComments(
  repository: string,
  number: number,
  token: string | undefined,
  fetchPage: typeof fetch = fetch,
  log: (line: string) => void = () => {},
): Promise<ListedComment[] | undefined> {
  return readComments(issueComments(repository, number), token, fetchPage, log);
}

// A comment endpoint read with an optional token, which gives up: undefined on a refused request, a fetch that rejects,
// or a body that isn't JSON, and when there are more comments than readCommentPages reads. `log` gets a warning that
// says why.
export async function readComments(
  endpoint: string,
  token: string | undefined,
  fetchPage: typeof fetch = fetch,
  log: (line: string) => void = () => {},
): Promise<ListedComment[] | undefined> {
  let reason = `more than ${commentPageSize * maxCommentPages} comments`;
  const listed = await readCommentPages(endpoint, async (url) => {
    try {
      const response = await githubFetch({ token, fetch: fetchPage }, 'GET', url);
      if (response.ok) return (await response.json()) as ListedComment[];
      reason = `HTTP ${response.status}`;
    } catch (error) {
      reason = errorText(error);
    }
    return undefined;
  });
  if (!listed) log(`::warning::Couldn't read ${endpoint} (${reason}); the run goes on without those comments.`);
  return listed;
}
